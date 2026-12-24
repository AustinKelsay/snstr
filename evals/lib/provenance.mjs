import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EVALS_DIR = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(EVALS_DIR, "..");

function sha256Files(relPaths) {
  const hash = crypto.createHash("sha256");
  for (const rel of [...relPaths].sort()) {
    const abs = path.join(REPO_ROOT, rel);
    hash.update(`FILE:${rel}\n`);
    hash.update(fs.readFileSync(abs));
    hash.update("\n");
  }
  return hash.digest("hex");
}

function walkRelFiles(baseDir, currentDir = baseDir, out = []) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkRelFiles(baseDir, full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).split(path.sep).join("/"));
    }
  }
  return out;
}

function newestMtimeNs(dir, baseDir = REPO_ROOT) {
  let newest = { mtimeNs: 0n, rel: null };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = newestMtimeNs(full, baseDir);
      if (child.mtimeNs > newest.mtimeNs) newest = child;
    } else if (entry.isFile()) {
      const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
      if (mtimeNs > newest.mtimeNs) {
        newest = {
          mtimeNs,
          rel: path.relative(baseDir, full).split(path.sep).join("/"),
        };
      }
    }
  }
  return newest;
}

function oldestMtimeNs(dir) {
  let oldest = null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = oldestMtimeNs(full);
      if (child !== null && (oldest === null || child < oldest)) {
        oldest = child;
      }
    } else if (entry.isFile()) {
      const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
      if (oldest === null || mtimeNs < oldest) {
        oldest = mtimeNs;
      }
    }
  }
  return oldest;
}

function hashFileChunked(hash, filePath) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(65536);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
}

function parsePorcelainPaths(statusZ) {
  const tokens = statusZ.split("\0");
  const paths = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const p1 = entry.slice(3);
    if (p1) paths.add(p1);
    if ((xy.includes("R") || xy.includes("C")) && i + 1 < tokens.length) {
      const p2 = tokens[++i];
      if (p2) paths.add(p2);
    }
  }
  return [...paths].sort();
}

function computeGitWorkingTreeDigest(repoDir) {
  const gitOpts = {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  };
  const status = execFileSync(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    gitOpts,
  );
  if (status.length === 0) return "clean";

  const hash = crypto.createHash("sha256");
  hash.update("STATUS:\n");
  hash.update(status);
  // Use --raw --no-abbrev (blob SHAs + modes only, never multi-MB binary diffs in RAM)
  hash.update("\nDIFF_RAW_HEAD:\n");
  hash.update(
    execFileSync("git", ["diff", "--raw", "--no-abbrev", "-z", "HEAD"], gitOpts),
  );
  hash.update("\nDIFF_RAW_CACHED:\n");
  hash.update(
    execFileSync("git", ["diff", "--cached", "--raw", "--no-abbrev", "-z"], gitOpts),
  );

  // Stream-hash actual working-tree bytes for every modified/untracked path (O(1) RAM for large binaries)
  const gitTopLevel = execFileSync(
    "git",
    ["rev-parse", "--show-toplevel"],
    gitOpts,
  ).replace(/\r?\n$/, "");
  const changedPaths = parsePorcelainPaths(status);
  for (const rel of changedPaths) {
    const parts = rel.split("/");
    if (parts.includes(".git") || parts.includes("node_modules")) continue;
    const abs = path.join(gitTopLevel, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        hash.update(`\nDELETED:${rel}\n`);
        continue;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      hash.update(`\nLINK:${rel}\n`);
      hash.update(fs.readlinkSync(abs));
    } else if (st.isFile()) {
      hash.update(`\nFILE:${rel}:${st.size}\n`);
      hashFileChunked(hash, abs);
    }
  }
  return hash.digest("hex");
}

export function getDefaultConsumerRepoPath() {
  return (
    process.env.SNSTR_NAI_REPO ||
    path.join(os.homedir(), "Desktop", "Projects", "nostr", "nostr-agent-interface")
  );
}

export function getConsumerRevision(consumerDir = getDefaultConsumerRepoPath()) {
  const resolved = path.resolve(consumerDir);
  if (!fs.existsSync(resolved)) return null;
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: resolved,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const treeDigest = computeGitWorkingTreeDigest(resolved);
    if (treeDigest === "clean") return commit;
    return `${commit}-dirty-${treeDigest.slice(0, 12)}`;
  } catch {
    return null;
  }
}

export function getWorkingTreeDigest() {
  try {
    return computeGitWorkingTreeDigest(REPO_ROOT);
  } catch {
    return null;
  }
}

export function computeDistDigest() {
  const distDir = path.join(REPO_ROOT, "dist");
  try {
    if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
      return null;
    }
    const files = walkRelFiles(distDir).sort();
    if (files.length === 0) return null;
    const hash = crypto.createHash("sha256");
    for (const rel of files) {
      hash.update(`FILE:${rel}\n`);
      hash.update(fs.readFileSync(path.join(distDir, rel)));
      hash.update("\n");
    }
    return hash.digest("hex");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

export function computeDistStatStamp() {
  const distDir = path.join(REPO_ROOT, "dist");
  try {
    if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
      return null;
    }
    const files = walkRelFiles(distDir).sort();
    if (files.length === 0) return null;
    const hash = crypto.createHash("sha256");
    for (const rel of files) {
      const st = fs.lstatSync(path.join(distDir, rel), { bigint: true });
      hash.update(
        `STAT:${rel}:${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}\n`,
      );
    }
    return hash.digest("hex");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

const BUILD_CONFIG_PATTERNS = [
  /^package\.json$/,
  /^tsconfig(?:\.[^.]+)*\.json$/,
  /^(?:tsup|esbuild|rollup|vite|babel|swc)\.config\./,
];

export function checkDistFreshness() {
  const distDir = path.join(REPO_ROOT, "dist");
  const distIndex = path.join(distDir, "index.js");
  if (!fs.existsSync(distIndex)) {
    return {
      ok: false,
      reason: "dist/index.js is missing. Run `npm run build` first.",
    };
  }

  const distOldest = oldestMtimeNs(distDir);
  const distIndexMtime = fs.statSync(distIndex, { bigint: true }).mtimeNs;
  const distBaselineNs =
    distOldest !== null && distOldest < distIndexMtime
      ? distOldest
      : distIndexMtime;

  let newestInput = { mtimeNs: 0n, rel: null };

  const srcDir = path.join(REPO_ROOT, "src");
  if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
    const srcNewest = newestMtimeNs(srcDir, REPO_ROOT);
    if (srcNewest.mtimeNs > newestInput.mtimeNs) {
      newestInput = srcNewest;
    }
  }

  // Check root build config files (package.json, tsconfig*.json, bundler configs)
  for (const entry of fs.readdirSync(REPO_ROOT, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!BUILD_CONFIG_PATTERNS.some((re) => re.test(entry.name))) continue;
    const full = path.join(REPO_ROOT, entry.name);
    const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
    if (mtimeNs > newestInput.mtimeNs) {
      newestInput = { mtimeNs, rel: entry.name };
    }
  }

  if (newestInput.rel && newestInput.mtimeNs > distBaselineNs) {
    return {
      ok: false,
      reason: `dist/ is older than build input ${newestInput.rel}. Run \`npm run build\` before writing canonical receipts.`,
    };
  }

  // Detect stale compiled outputs left behind after deleting a source module under src/
  if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
    for (const rel of walkRelFiles(distDir).sort()) {
      if (!/\.(?:js|cjs|mjs|d\.ts)$/.test(rel)) continue;
      const stem = rel.replace(/(?:\.d\.ts|\.(?:js|cjs|mjs))$/, "");
      const hasSrc =
        fs.existsSync(path.join(srcDir, `${stem}.ts`)) ||
        fs.existsSync(path.join(srcDir, `${stem}.tsx`)) ||
        fs.existsSync(path.join(srcDir, `${stem}.d.ts`));
      if (!hasSrc) {
        return {
          ok: false,
          reason: `dist/${rel} has no matching source file under src/ (stale output from deleted source). Run \`npm run build\` first.`,
        };
      }
    }
  }

  return { ok: true, reason: null };
}

export function loadManifest() {
  return JSON.parse(
    fs.readFileSync(path.join(EVALS_DIR, "manifest.json"), "utf8"),
  );
}

export function computeProvenanceDigests() {
  const manifest = loadManifest();
  const suiteFiles = [
    "evals/manifest.json",
    ...manifest.suites.map((s) => s.file),
  ];
  const graderFiles = ["evals/lib/graders.mjs", "evals/calibration.json"];
  const envFiles = [
    "evals/env/lab.mjs",
    "evals/env/docker-compose.yml",
    "evals/env/strfry.conf",
    "evals/env/nostr-rs-relay.toml",
    "evals/env/chaos-relay/go.mod",
    "evals/env/chaos-relay/main.go",
  ];
  const digests = {
    suiteDigest: sha256Files(suiteFiles),
    graderDigest: sha256Files(graderFiles),
    envDigest: sha256Files(envFiles),
  };
  const distDigest = computeDistDigest();
  if (distDigest) {
    digests.distDigest = distDigest;
  }
  const consumerRevision = getConsumerRevision();
  if (consumerRevision) {
    digests.consumerRevision = consumerRevision;
  }
  return digests;
}

export function getGitCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim();
}

export function isGitDirty() {
  const out = execFileSync("git", ["status", "--porcelain"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).trim();
  return out.length > 0;
}
