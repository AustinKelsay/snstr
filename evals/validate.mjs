#!/usr/bin/env node
/**
 * Zero-cost offline validator for snstr evals (CI-safe: NO Docker, NO network).
 *
 * Verifies:
 *  1. Suite manifest, suite files, and Go chaos-relay / Docker environment definitions.
 *  2. Adversarial grader calibration (known-good, empty, plausible-wrong) achieving
 *     0 false passes and 0 false misses across every automated grader.
 *  3. evals/scorecard.json (when present) against Schema v1 (and invokes the skill's
 *     validate_scorecard.mjs script when installed on the host).
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GRADERS } from "./lib/graders.mjs";
import {
  computeProvenanceDigests,
  EVALS_DIR,
  loadManifest,
  REPO_ROOT,
} from "./lib/provenance.mjs";
import { validateScorecardObject } from "./lib/scorecard-validator.mjs";

const SKILL_VALIDATOR =
  "/Users/plebdev/.agents/skills/project-evals/scripts/validate_scorecard.mjs";

export function runCalibration() {
  const manifest = loadManifest();
  const calPath = path.join(EVALS_DIR, "calibration.json");
  const calibration = JSON.parse(fs.readFileSync(calPath, "utf8"));
  const errors = [];

  if (!Array.isArray(calibration.cases) || calibration.cases.length === 0) {
    errors.push("evals/calibration.json must contain a non-empty cases array");
    return {
      ok: false,
      total: 0,
      passed: 0,
      falsePasses: 0,
      falseMisses: 0,
      errors,
    };
  }

  // Verify every declared grader has known-good, empty, and plausible-wrong cases
  const classesByGrader = new Map();
  for (const s of manifest.suites) {
    classesByGrader.set(s.grader, new Set());
  }

  let passed = 0;
  let falsePasses = 0;
  let falseMisses = 0;

  for (const c of calibration.cases) {
    const graderFn = GRADERS[c.grader];
    if (typeof graderFn !== "function") {
      errors.push(`Calibration case "${c.id}" references unknown grader "${c.grader}"`);
      continue;
    }
    if (classesByGrader.has(c.grader)) {
      classesByGrader.get(c.grader).add(c.class);
    }

    const result = graderFn(c.observation);
    const actualPass = result.ok === true;
    if (actualPass === Boolean(c.expectPass)) {
      // If expectedFailedGates is specified on plausible-wrong cases, verify the exact gate caught it
      if (Array.isArray(c.expectedFailedGates) && c.expectedFailedGates.length > 0) {
        const failedIds = new Set(
          result.gates.filter((g) => !g.passed).map((g) => g.id),
        );
        const missing = c.expectedFailedGates.filter((id) => !failedIds.has(id));
        if (missing.length > 0) {
          errors.push(
            `Calibration case "${c.id}" failed overall, but did not trigger expected gate(s): ${missing.join(", ")}`,
          );
          continue;
        }
      }
      passed += 1;
    } else if (actualPass && !c.expectPass) {
      falsePasses += 1;
      errors.push(
        `FALSE PASS on calibration case "${c.id}" (class=${c.class}, grader=${c.grader})`,
      );
    } else {
      falseMisses += 1;
      const failedGates = result.gates
        .filter((g) => !g.passed)
        .map((g) => `${g.id}: ${g.reason}`);
      errors.push(
        `FALSE MISS on calibration case "${c.id}" (class=${c.class}, grader=${c.grader}): ${failedGates.join("; ")}`,
      );
    }
  }

  for (const [graderName, classes] of classesByGrader.entries()) {
    for (const requiredClass of ["known-good", "empty", "plausible-wrong"]) {
      if (!classes.has(requiredClass)) {
        errors.push(
          `Grader "${graderName}" is missing mandatory calibration class "${requiredClass}"`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0 && falsePasses === 0 && falseMisses === 0,
    total: calibration.cases.length,
    passed,
    falsePasses,
    falseMisses,
    errors,
  };
}

function validateEnvironmentDefinitions() {
  const errors = [];
  const requiredFiles = [
    "evals/manifest.json",
    "evals/calibration.json",
    "evals/lib/graders.mjs",
    "evals/lib/provenance.mjs",
    "evals/env/docker-compose.yml",
    "evals/env/strfry.conf",
    "evals/env/nostr-rs-relay.toml",
    "evals/env/lab.mjs",
    "evals/env/chaos-relay/go.mod",
    "evals/env/chaos-relay/main.go",
  ];
  for (const rel of requiredFiles) {
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      errors.push(`Missing required eval file: ${rel}`);
    }
  }

  // Check docker-compose pins image digests and binds loopback only
  const composePath = path.join(REPO_ROOT, "evals/env/docker-compose.yml");
  if (fs.existsSync(composePath)) {
    const compose = fs.readFileSync(composePath, "utf8");
    const images = [...compose.matchAll(/^\s*image:\s*(\S+)/gm)].map(
      (m) => m[1],
    );
    if (images.length < 2) {
      errors.push("docker-compose.yml must define at least 2 real relay images");
    }
    for (const img of images) {
      if (!img.includes("@sha256:")) {
        errors.push(`docker-compose.yml image is not digest-pinned: ${img}`);
      }
    }
    const ports = [...compose.matchAll(/^\s*-\s*["']?([^"'\n]+:\d+)["']?/gm)].map(
      (m) => m[1],
    );
    for (const p of ports) {
      if (p.includes("/") || p.endsWith(":ro") || p.endsWith(":rw")) continue;
      if (!p.startsWith("127.0.0.1:")) {
        errors.push(`docker-compose.yml port is not loopback-bound: ${p}`);
      }
    }
  }

  // Check Go chaos-relay source defines required protocol features
  const mainGoPath = path.join(REPO_ROOT, "evals/env/chaos-relay/main.go");
  if (fs.existsSync(mainGoPath)) {
    const goSrc = fs.readFileSync(mainGoPath, "utf8");
    for (const token of [
      "validateNip42Auth",
      "validateNip98Auth",
      "handleNIP11",
      "handleNIP86",
      "handleControl",
      "hasProtectedTag",
      "schnorr.ParseSignature",
    ]) {
      if (!goSrc.includes(token)) {
        errors.push(`chaos-relay/main.go missing expected handler/symbol: ${token}`);
      }
    }
  }

  // Check manifest suites & gates
  const manifest = loadManifest();
  if (manifest.schema !== 1 || !Array.isArray(manifest.suites) || manifest.suites.length !== 5) {
    errors.push("evals/manifest.json must have schema=1 and 5 suites");
  } else {
    for (const s of manifest.suites) {
      if (!fs.existsSync(path.join(REPO_ROOT, s.file))) {
        errors.push(`Manifest suite file missing: ${s.file}`);
      }
      if (typeof GRADERS[s.grader] !== "function") {
        errors.push(`Manifest suite "${s.id}" references missing grader "${s.grader}"`);
      }
      if (!Array.isArray(s.gates) || s.gates.length === 0) {
        errors.push(`Manifest suite "${s.id}" must declare at least 1 hard gate`);
      }
    }
  }

  // Check .gitignore ignores evals/results/ and compiled chaos-relay binary
  const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
  if (!gitignore.includes("evals/results/")) {
    errors.push(".gitignore must ignore evals/results/");
  }
  if (!gitignore.includes("evals/env/chaos-relay/chaos-relay")) {
    errors.push(".gitignore must ignore evals/env/chaos-relay/chaos-relay");
  }

  return errors;
}

function validateScorecardIfPresent() {
  const scorecardPath = path.join(EVALS_DIR, "scorecard.json");
  if (!fs.existsSync(scorecardPath)) {
    return { present: false, ok: true, errors: [], detail: "not present yet" };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(scorecardPath, "utf8"));
  } catch (err) {
    return {
      present: true,
      ok: false,
      errors: [`Invalid JSON in evals/scorecard.json: ${err.message}`],
    };
  }

  const res = validateScorecardObject(parsed);
  if (!res.valid) {
    return { present: true, ok: false, errors: res.errors };
  }

  let skillOutput = "inline-schema-v1-ok";
  if (fs.existsSync(SKILL_VALIDATOR)) {
    try {
      skillOutput = execFileSync(
        process.execPath,
        [SKILL_VALIDATOR, scorecardPath],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ).trim();
    } catch (err) {
      return {
        present: true,
        ok: false,
        errors: [
          `validate_scorecard.mjs failed: ${err.stderr?.toString() || err.message}`,
        ],
      };
    }
  }

  return { present: true, ok: true, errors: [], detail: skillOutput };
}

function main() {
  const envErrors = validateEnvironmentDefinitions();
  const cal = runCalibration();
  const sc = validateScorecardIfPresent();
  const digests = computeProvenanceDigests();

  const allErrors = [...envErrors, ...cal.errors, ...sc.errors];
  if (allErrors.length > 0) {
    console.error("[eval:validate] FAIL:");
    for (const e of allErrors) {
      console.error(`  - ${e}`);
    }
    process.exit(1);
  }

  console.log(
    `[eval:validate] OK (calibration=${cal.passed}/${cal.total}, falsePasses=${cal.falsePasses}, falseMisses=${cal.falseMisses}, scorecard=${sc.present ? sc.detail : "not-yet-emitted"})`,
  );
  console.log(
    `[eval:validate] digests: suite=${digests.suiteDigest.slice(0, 12)} grader=${digests.graderDigest.slice(0, 12)} env=${digests.envDigest.slice(0, 12)}`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
