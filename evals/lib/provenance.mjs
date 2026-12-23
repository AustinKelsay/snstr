import crypto from "node:crypto";
import fs from "node:fs";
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
    "evals/env/docker-compose.yml",
    "evals/env/strfry.conf",
    "evals/env/nostr-rs-relay.toml",
    "evals/env/chaos-relay/go.mod",
    "evals/env/chaos-relay/main.go",
  ];
  return {
    suiteDigest: sha256Files(suiteFiles),
    graderDigest: sha256Files(graderFiles),
    envDigest: sha256Files(envFiles),
  };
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
