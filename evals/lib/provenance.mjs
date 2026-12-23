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

function newestMtimeMs(dir, extFilter = null) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestMtimeMs(full, extFilter));
    } else if (!extFilter || entry.name.endsWith(extFilter)) {
      newest = Math.max(newest, fs.statSync(full).mtimeMs);
    }
  }
  return newest;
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
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: resolved,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!status) return commit;
    const diffHash = crypto
      .createHash("sha256")
      .update(status)
      .update("\n")
      .update(
        execFileSync("git", ["diff", "HEAD"], {
          cwd: resolved,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      )
      .digest("hex")
      .slice(0, 12);
    return `${commit}-dirty-${diffHash}`;
  } catch {
    return null;
  }
}

export function getWorkingTreeDigest() {
  try {
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (!status.trim()) return "clean";

    const hash = crypto.createHash("sha256");
    hash.update("STATUS:\n");
    hash.update(status);
    hash.update("\nDIFF:\n");
    hash.update(
      execFileSync("git", ["diff", "HEAD"], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );

    // Also hash untracked non-ignored files so edits to untracked files invalidate resume
    const untracked = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    )
      .split("\0")
      .filter(Boolean)
      .sort();
    for (const rel of untracked) {
      const abs = path.join(REPO_ROOT, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        hash.update(`\nUNTRACKED:${rel}\n`);
        hash.update(fs.readFileSync(abs));
      }
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export function checkDistFreshness() {
  const distIndex = path.join(REPO_ROOT, "dist", "index.js");
  if (!fs.existsSync(distIndex)) {
    return {
      ok: false,
      reason: "dist/index.js is missing. Run `npm run build` first.",
    };
  }
  const srcDir = path.join(REPO_ROOT, "src");
  if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
    const srcNewest = newestMtimeMs(srcDir, ".ts");
    const distMtime = fs.statSync(distIndex).mtimeMs;
    if (srcNewest > distMtime + 1000) {
      return {
        ok: false,
        reason:
          "dist/index.js is older than files under src/. Run `npm run build` before writing canonical receipts.",
      };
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
