#!/usr/bin/env node
/**
 * Strict provenance-checked comparison against evals/baseline.json.
 *
 * Refuses apples-to-oranges comparisons whenever suiteDigest, graderDigest,
 * envDigest, consumerRevision, or the evaluated hard-gate set differs (unless `--force` is passed).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EVALS_DIR } from "./lib/provenance.mjs";

function parseArgs(argv) {
  const opts = {
    baseline: path.join(EVALS_DIR, "baseline.json"),
    run: null,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--baseline" && argv[i + 1]) {
      opts.baseline = path.resolve(argv[++i]);
    } else if (a === "--run" && argv[i + 1]) {
      opts.run = path.resolve(argv[++i]);
    } else if (a === "--force") {
      opts.force = true;
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node evals/compare.mjs [--baseline path/to/baseline.json] [--run path/to/run.json] [--force]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function resolveLatestRun() {
  const latestFile = path.join(EVALS_DIR, "results", "latest.json");
  if (!fs.existsSync(latestFile)) {
    throw new Error(
      "No eval run found in evals/results/latest.json. Run `npm run eval:run` first.",
    );
  }
  const latest = JSON.parse(fs.readFileSync(latestFile, "utf8"));
  if (!latest.runJsonPath || !fs.existsSync(latest.runJsonPath)) {
    throw new Error(`Latest run file missing: ${latest.runJsonPath}`);
  }
  return latest.runJsonPath;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.baseline)) {
    console.error(`[eval:compare] Baseline file not found: ${opts.baseline}`);
    process.exit(1);
  }
  const runPath = opts.run || resolveLatestRun();
  if (!fs.existsSync(runPath)) {
    console.error(`[eval:compare] Candidate run file not found: ${runPath}`);
    process.exit(1);
  }

  const baseline = JSON.parse(fs.readFileSync(opts.baseline, "utf8"));
  const candidate = JSON.parse(fs.readFileSync(runPath, "utf8"));

  if (baseline.status === "invalid") {
    console.error(
      `[eval:compare] REFUSED: baseline run is invalid (${baseline.invalidReason ?? "build changed during run"}).`,
    );
    process.exit(2);
  }
  if (candidate.status === "invalid") {
    console.error(
      `[eval:compare] REFUSED: candidate run is invalid (${candidate.invalidReason ?? "build changed during run"}). Re-run on a stable build.`,
    );
    process.exit(2);
  }

  // Strict provenance check
  const mismatches = [];
  if (baseline.digests?.suiteDigest !== candidate.digests?.suiteDigest) {
    mismatches.push(
      `suiteDigest mismatch (baseline=${baseline.digests?.suiteDigest?.slice(0, 12)}, candidate=${candidate.digests?.suiteDigest?.slice(0, 12)})`,
    );
  }
  if (baseline.digests?.graderDigest !== candidate.digests?.graderDigest) {
    mismatches.push(
      `graderDigest mismatch (baseline=${baseline.digests?.graderDigest?.slice(0, 12)}, candidate=${candidate.digests?.graderDigest?.slice(0, 12)})`,
    );
  }
  if (baseline.digests?.envDigest !== candidate.digests?.envDigest) {
    mismatches.push(
      `envDigest mismatch (baseline=${baseline.digests?.envDigest?.slice(0, 12)}, candidate=${candidate.digests?.envDigest?.slice(0, 12)})`,
    );
  }
  if (
    (baseline.digests?.consumerRevision || candidate.digests?.consumerRevision) &&
    baseline.digests?.consumerRevision !== candidate.digests?.consumerRevision
  ) {
    mismatches.push(
      `consumerRevision mismatch (baseline=${baseline.digests?.consumerRevision ?? "missing"}, candidate=${candidate.digests?.consumerRevision ?? "missing"})`,
    );
  }
  const baseGates = Object.keys(baseline.gateStates ?? {}).sort();
  const candGates = Object.keys(candidate.gateStates ?? {}).sort();
  if (JSON.stringify(baseGates) !== JSON.stringify(candGates)) {
    mismatches.push(
      `evaluated gate set mismatch (baseline=${baseGates.length} gates, candidate=${candGates.length} gates)`,
    );
  }

  if (mismatches.length > 0 && !opts.force) {
    console.error(
      "[eval:compare] REFUSED: provenance mismatch (pass --force to override):",
    );
    for (const m of mismatches) console.error(`  - ${m}`);
    process.exit(2);
  }
  if (mismatches.length > 0 && opts.force) {
    console.warn("[eval:compare] WARNING: comparing across mismatched provenance (--force):");
    for (const m of mismatches) console.warn(`  - ${m}`);
  }

  const regressions = [];
  const improvements = [];
  for (const gateId of baseGates) {
    const b = Boolean(baseline.gateStates?.[gateId]);
    const c = Boolean(candidate.gateStates?.[gateId]);
    if (b && !c) regressions.push(gateId);
    if (!b && c) improvements.push(gateId);
  }

  const baseMetrics = new Map(baseline.metrics ?? []);
  const candMetrics = new Map(candidate.metrics ?? []);

  console.log(
    `[eval:compare] baseline=${baseline.commit.slice(0, 8)} (${baseline.status}) -> candidate=${candidate.commit.slice(0, 8)} (${candidate.status})`,
  );
  console.log(
    `[eval:compare] gates: ${baseline.gates.passed}/${baseline.gates.passed + baseline.gates.failed} -> ${candidate.gates.passed}/${candidate.gates.passed + candidate.gates.failed} (regressions=${regressions.length}, improvements=${improvements.length})`,
  );

  if (regressions.length > 0) {
    console.error("Hard-gate regressions:");
    for (const r of regressions) console.error(`  - REGRESSED: ${r}`);
  }
  if (improvements.length > 0) {
    console.log("Hard-gate fixes:");
    for (const f of improvements) console.log(`  + FIXED: ${f}`);
  }

  console.log("\nSoft metrics comparison:");
  for (const [k, candVal] of candMetrics.entries()) {
    const baseVal = baseMetrics.get(k);
    if (typeof candVal === "number" && typeof baseVal === "number") {
      const delta = candVal - baseVal;
      const pct = baseVal !== 0 ? ((delta / baseVal) * 100).toFixed(1) : "n/a";
      const sign = delta > 0 ? "+" : "";
      console.log(
        `  ${k}: ${baseVal} -> ${candVal} (${sign}${Number(delta.toFixed(2))}, ${sign}${pct}%)`,
      );
    } else {
      console.log(`  ${k}: ${baseVal ?? "n/a"} -> ${candVal}`);
    }
  }

  if (regressions.length > 0 || candidate.status !== "pass") {
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
