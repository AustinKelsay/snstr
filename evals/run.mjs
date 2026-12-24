#!/usr/bin/env node
/**
 * Resumable live evaluation runner for snstr.
 *
 * Boots the Hermetic Local Relay Lab (strfry + nostr-rs-relay + Go chaos-relay + nak),
 * runs all 5 eval suites, writes raw observations/traces/checkpoints to gitignored
 * `evals/results/<run-id>/`, pins provenance digests + environment fingerprint,
 * and separates deterministic hard gates from soft metrics.
 *
 * Flags:
 *   --resume <run-id>   Resume an existing run in evals/results/<run-id>/
 *   --suites <a,b>      Run only a comma-separated subset of suite IDs
 *   --seed <value>      Provenance seed identifier (default: snstr-eval-v1)
 *   --write-scorecard   Emit evals/scorecard.json (Schema v1)
 *   --write-baseline    Emit evals/baseline.json (for strict eval:compare)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startLab } from "./env/lab.mjs";
import { GRADERS } from "./lib/graders.mjs";
import {
  checkDistFreshness,
  computeDistDigest,
  computeDistStatStamp,
  computeProvenanceDigests,
  EVALS_DIR,
  getGitCommit,
  getWorkingTreeDigest,
  loadManifest,
  REPO_ROOT,
} from "./lib/provenance.mjs";
import { validateScorecardObject } from "./lib/scorecard-validator.mjs";
import { publishReceipts } from "./lib/receipts.mjs";
import { runCalibration } from "./validate.mjs";

// Suite modules import dist/ at evaluation time. Load them only after recording
// the build so an overlapping rebuild cannot be attributed to the new bytes.
async function loadSuiteRunners() {
  const [nip, chaos, benchmarks, consumer, docs] = await Promise.all([
    import("./suites/nip-compliance.mjs"),
    import("./suites/chaos-lifecycle.mjs"),
    import("./suites/benchmarks.mjs"),
    import("./suites/consumer-contracts.mjs"),
    import("./suites/docs-examples.mjs"),
  ]);
  return {
    "nip-compliance": nip.runNipCompliance,
    "chaos-lifecycle": chaos.runChaosLifecycle,
    benchmarks: benchmarks.runBenchmarks,
    "consumer-contracts": consumer.runConsumerContracts,
    "docs-examples": docs.runDocsExamples,
  };
}

function parseArgs(argv) {
  const opts = {
    resume: null,
    suites: null,
    seed: "snstr-eval-v1",
    writeScorecard: false,
    writeBaseline: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--resume" && argv[i + 1]) {
      opts.resume = argv[++i];
    } else if (a === "--suites" && argv[i + 1]) {
      opts.suites = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === "--seed" && argv[i + 1]) {
      opts.seed = argv[++i];
    } else if (a === "--write-scorecard") {
      opts.writeScorecard = true;
    } else if (a === "--write-baseline") {
      opts.writeBaseline = true;
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage: node evals/run.mjs [--resume <run-id>] [--suites <id1,id2>] [--seed <seed>] [--write-scorecard] [--write-baseline]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function makeRunId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = crypto.randomBytes(3).toString("hex");
  return `${stamp}-${rand}`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const commit = getGitCommit();
  const workingTreeDigest = getWorkingTreeDigest();
  if (!workingTreeDigest) throw new Error("Cannot snapshot the working tree");
  const dirty = workingTreeDigest !== "clean";
  const manifest = loadManifest();

  // Require built dist/ before running live evals
  if (!fs.existsSync(path.join(REPO_ROOT, "dist", "index.js"))) {
    console.error("[eval:run] dist/index.js missing. Run `npm run build` first.");
    process.exit(1);
  }

  // Enforce calibrated graders before measuring candidates
  const calibration = runCalibration();
  if (!calibration.ok) {
    console.error("[eval:run] Grader calibration failed; refusing to run:");
    for (const e of calibration.errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  const distStatStamp = computeDistStatStamp();
  const digests = computeProvenanceDigests();
  const distFreshness = checkDistFreshness();
  const distDigest = digests.distDigest ?? null;
  const runId = opts.resume || makeRunId();
  const resultsRoot = path.join(EVALS_DIR, "results");
  const runDir = path.join(resultsRoot, runId);
  const checkpointsDir = path.join(runDir, "checkpoints");

  if (opts.suites) {
    const validIds = new Set(manifest.suites.map((s) => s.id));
    const unknown = opts.suites.filter((id) => !validIds.has(id));
    if (unknown.length > 0) {
      console.error(
        `[eval:run] Unknown suite ID(s): ${unknown.join(", ")}. Valid suites: ${manifest.suites.map((s) => s.id).join(", ")}`,
      );
      process.exit(1);
    }
  }

  const selectedSuites = opts.suites
    ? manifest.suites.filter((s) => opts.suites.includes(s.id))
    : manifest.suites;

  if (selectedSuites.length === 0) {
    console.error("[eval:run] No matching suites selected.");
    process.exit(1);
  }

  const isPartialRun = selectedSuites.length !== manifest.suites.length;
  if (opts.writeScorecard || opts.writeBaseline) {
    if (isPartialRun) {
      console.error(
        `[eval:run] REFUSED: --write-scorecard and --write-baseline require a full run of all ${manifest.suites.length} suites (selected ${selectedSuites.length}: ${selectedSuites.map((s) => s.id).join(", ")}). Partial runs are recorded only under evals/results/<run-id>/.`,
      );
      process.exit(1);
    }
    if (dirty) {
      console.error(
        "[eval:run] REFUSED: --write-scorecard and --write-baseline require a clean git working tree. Commit or stash changes before recording canonical receipts.",
      );
      process.exit(1);
    }
    if (!distFreshness.ok) {
      console.error(`[eval:run] REFUSED: ${distFreshness.reason}`);
      process.exit(1);
    }
  } else if (!distFreshness.ok) {
    console.warn(
      `[eval:run] WARNING: ${distFreshness.reason} Checkpoints from this run will be marked stale and will not be reused on --resume.`,
    );
  }

  fs.mkdirSync(checkpointsDir, { recursive: true });

  console.log(
    `[eval:run] runId=${runId} commit=${commit.slice(0, 8)}${dirty ? " (dirty)" : ""} suites=${selectedSuites.map((s) => s.id).join(",")}`,
  );

  // A stable dirty checkout is valid for exploratory runs. A different dirty
  // checkout, a changed HEAD or a changed suite is a different experiment.
  function sourceChanged() {
    return getGitCommit() !== commit || getWorkingTreeDigest() !== workingTreeDigest;
  }
  const suiteRunners = await loadSuiteRunners();
  let sourceMutated = sourceChanged();
  const startedAt = new Date().toISOString();
  const lab = await startLab();
  const fingerprint = lab.fingerprint();
  const suiteResults = {};
  let distChangedDuringRun = false;

  const checkDistSnapshot = () => {
    const curDigest = computeDistDigest();
    const curStatStamp = computeDistStatStamp();
    return {
      curDigest,
      changed: curDigest !== distDigest || curStatStamp !== distStatStamp,
    };
  };

  try {
    // Recompute dist digest and file metadata stamp after lab startup to catch mid-boot rebuilds
    if (checkDistSnapshot().changed) {
      distChangedDuringRun = true;
      console.warn(
        "[eval:run] WARNING: dist/ changed during lab startup; checkpoints from prior builds will not be reused and canonical receipt writes will be refused.",
      );
    }

    for (const suiteDef of selectedSuites) {
      const preCheck = checkDistSnapshot();
      const preSuiteDistDigest = preCheck.curDigest;
      if (preCheck.changed) {
        distChangedDuringRun = true;
      }
      const checkpointPath = path.join(checkpointsDir, `${suiteDef.id}.json`);
      sourceMutated ||= sourceChanged();
      if (!sourceMutated && opts.resume && fs.existsSync(checkpointPath)) {
        const saved = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
        const mismatchReasons = [];
        if (saved.commit !== commit) mismatchReasons.push("commit");
        if (saved.dirty !== dirty) mismatchReasons.push("dirty-state");
        if (
          dirty &&
          (typeof saved.workingTreeDigest !== "string" ||
            saved.workingTreeDigest !== workingTreeDigest)
        ) {
          mismatchReasons.push("workingTreeDigest");
        }
        if (saved.suiteDigest !== digests.suiteDigest) {
          mismatchReasons.push("suiteDigest");
        }
        if (saved.graderDigest !== digests.graderDigest) {
          mismatchReasons.push("graderDigest");
        }
        if (saved.envDigest !== digests.envDigest) {
          mismatchReasons.push("envDigest");
        }
        if (
          distChangedDuringRun ||
          typeof saved.distDigest !== "string" ||
          typeof preSuiteDistDigest !== "string" ||
          saved.distDigest !== preSuiteDistDigest ||
          saved.distDigest !== distDigest
        ) {
          mismatchReasons.push("distDigest");
        }
        if (saved.distFresh !== true || distFreshness.ok !== true) {
          mismatchReasons.push("distFresh");
        }
        if (saved.seed !== opts.seed) mismatchReasons.push("seed");
        if (suiteDef.id === "consumer-contracts") {
          if (
            typeof saved.consumerRevision !== "string" ||
            typeof digests.consumerRevision !== "string" ||
            saved.consumerRevision !== digests.consumerRevision
          ) {
            mismatchReasons.push("consumerRevision");
          }
        } else if (
          (saved.consumerRevision ?? null) !== (digests.consumerRevision ?? null)
        ) {
          mismatchReasons.push("consumerRevision");
        }

        if (mismatchReasons.length === 0) {
          console.log(
            `[eval:run] [RESUME] ${suiteDef.id}: ${saved.graded.ok ? "PASS" : "FAIL"} (${saved.graded.passedCount}/${saved.graded.gates.length} gates)`,
          );
          suiteResults[suiteDef.id] = saved;
          continue;
        }
        console.log(
          `[eval:run] [RESUME-MISS] ${suiteDef.id}: checkpoint invalidated (${mismatchReasons.join(", ")}); re-running`,
        );
      }

      const runner = suiteRunners[suiteDef.id];
      const grader = GRADERS[suiteDef.grader];
      console.log(`[eval:run] Running suite: ${suiteDef.id} — ${suiteDef.title}`);
      const t0 = Date.now();
      let observation = {};
      let runtimeError = null;
      try {
        observation = await runner(lab);
      } catch (err) {
        runtimeError = err instanceof Error ? err.stack || err.message : String(err);
        observation = { runtimeError };
      }

      const postCheck = checkDistSnapshot();
      const postSuiteDistDigest = postCheck.curDigest;
      const suiteDistChanged =
        distChangedDuringRun || preCheck.changed || postCheck.changed;
      if (suiteDistChanged) {
        distChangedDuringRun = true;
      }

      const graded = grader(observation);
      if (runtimeError) {
        graded.ok = false;
      }
      const durationMs = Date.now() - t0;

      const record = {
        suiteId: suiteDef.id,
        title: suiteDef.title,
        commit,
        dirty,
        workingTreeDigest,
        seed: opts.seed,
        suiteDigest: digests.suiteDigest,
        graderDigest: digests.graderDigest,
        envDigest: digests.envDigest,
        distDigest: suiteDistChanged ? postSuiteDistDigest : distDigest,
        distFresh: !suiteDistChanged && distFreshness.ok,
        consumerRevision: digests.consumerRevision ?? null,
        durationMs,
        runtimeError,
        observation,
        graded,
        completedAt: new Date().toISOString(),
      };
      sourceMutated ||= sourceChanged();
      if (!suiteDistChanged && !sourceMutated) {
        fs.writeFileSync(checkpointPath, JSON.stringify(record, null, 2));
      } else {
        console.warn(
          `[eval:run] WARNING: source or dist/ changed during ${suiteDef.id}; skipping reusable checkpoint save.`,
        );
      }
      suiteResults[suiteDef.id] = record;

      const badge = graded.ok ? "PASS" : "FAIL";
      console.log(
        `[eval:run] [${badge}] ${suiteDef.id}: ${graded.passedCount}/${graded.gates.length} hard gates (${durationMs}ms)`,
      );
      for (const g of graded.gates) {
        console.log(`    ${g.passed ? "✓" : "✗"} ${g.id}: ${g.reason}`);
      }
      if (runtimeError) {
        console.error(`    ! runtimeError: ${runtimeError}`);
      }
    }
  } finally {
    await lab.stop();
  }

  const finishedAt = new Date().toISOString();
  let totalPassed = 0;
  let totalFailed = 0;
  const allMetrics = [];
  const allGateStates = {};

  for (const suiteDef of selectedSuites) {
    const rec = suiteResults[suiteDef.id];
    totalPassed += rec.graded.passedCount;
    totalFailed += rec.graded.failedCount;
    if (rec.runtimeError && rec.graded.failedCount === 0) {
      totalFailed += 1;
    }
    for (const g of rec.graded.gates) {
      allGateStates[`${suiteDef.id}:${g.id}`] = g.passed;
    }
    for (const [k, v] of rec.graded.metrics) {
      allMetrics.push([k, v]);
    }
  }
  allMetrics.push([
    "grader_calibration",
    `${calibration.passed}/${calibration.total}`,
  ]);

  const finalCheck = checkDistSnapshot();
  const buildMutated = distChangedDuringRun || finalCheck.changed;
  const invalidReason = buildMutated
    ? `dist/ changed during run (initial=${distDigest?.slice(0, 12) ?? "missing"}, final=${finalCheck.curDigest?.slice(0, 12) ?? "missing"})`
    : null;
  const status = buildMutated
    ? "invalid"
    : totalFailed === 0
      ? "pass"
      : "fail";

  const runRecord = {
    schema: 1,
    runId,
    project: manifest.project,
    environment: manifest.environment,
    commit,
    dirty,
    seed: opts.seed,
    startedAt,
    finishedAt,
    digests,
    fingerprint,
    status,
    ...(invalidReason ? { invalidReason } : {}),
    gates: {
      passed: totalPassed,
      failed: totalFailed,
    },
    gateStates: allGateStates,
    metrics: allMetrics,
    suites: Object.fromEntries(
      selectedSuites.map((s) => [
        s.id,
        {
          ok: suiteResults[s.id].graded.ok,
          durationMs: suiteResults[s.id].durationMs,
          passedCount: suiteResults[s.id].graded.passedCount,
          failedCount: suiteResults[s.id].graded.failedCount,
          gates: suiteResults[s.id].graded.gates,
          metrics: suiteResults[s.id].graded.metrics,
          runtimeError: suiteResults[s.id].runtimeError,
        },
      ]),
    ),
  };

  const runJsonPath = path.join(runDir, "run.json");
  // A concurrent comparison must never observe a pass before the last checks.
  const pending = {
    ...runRecord,
    status: "invalid",
    invalidReason: invalidReason ?? "Run has not finished validation",
  };
  fs.writeFileSync(runJsonPath, JSON.stringify(pending, null, 2));
  fs.writeFileSync(
    path.join(resultsRoot, "latest.json"),
    JSON.stringify({ runId, runJsonPath }, null, 2),
  );

  // Check again after Git and freshness probes and immediately before each
  // canonical write. A late rebuild must also invalidate the comparable run.
  function invalidateRun(reason) {
    runRecord.status = "invalid";
    runRecord.invalidReason = reason;
    fs.writeFileSync(runJsonPath, JSON.stringify(runRecord, null, 2));
    throw new Error(reason);
  }

  function checkSource() {
    if (sourceMutated || sourceChanged()) {
      throw new Error("Source changed during run");
    }
    const current = computeProvenanceDigests();
    for (const key of ["suiteDigest", "graderDigest", "envDigest", "consumerRevision"]) {
      if (current[key] !== digests[key]) {
        throw new Error(key + " changed during run");
      }
    }
  }

  function checkBuild() {
    if (checkDistSnapshot().changed) {
      throw new Error("dist/ changed during final validation");
    }
  }

  if (buildMutated) {
    throw new Error(invalidReason + "; run marked invalid.");
  }
  const receipts = {};
  const suiteWord = selectedSuites.length === 1 ? "suite" : "suites";
  const examplesMetric = allMetrics.find(([k]) => k === "examples_executed")?.[1];

  if (opts.writeScorecard) {
    const scorecard = {
      schema: 1,
      project: manifest.project,
      commit,
      evaluatedAt: finishedAt,
      status,
      summary:
        status === "pass"
          ? `All ${totalPassed} deterministic hard gates passed across ${selectedSuites.length} ${suiteWord} (strfry, nostr-rs-relay, Go chaos-relay, nak oracle, Node+Bun handle-leak checks, headless Ardia browser ESM, nostr-agent-interface contract, and ${examplesMetric ?? "all"} runnable examples).`
          : `${totalFailed} of ${totalPassed + totalFailed} hard gates failed across ${selectedSuites.length} ${suiteWord}.`,
      environment: manifest.environment,
      gates: {
        passed: totalPassed,
        failed: totalFailed,
      },
      metrics: allMetrics,
    };
    const check = validateScorecardObject(scorecard);
    if (!check.valid) {
      throw new Error(
        `Generated scorecard failed schema validation: ${check.errors.join("; ")}`,
      );
    }
    receipts["scorecard.json"] = scorecard;
  }

  if (opts.writeBaseline) {
    const baseline = {
      schema: 1,
      project: manifest.project,
      environment: manifest.environment,
      commit,
      evaluatedAt: finishedAt,
      seed: opts.seed,
      digests,
      fingerprint,
      status,
      gates: {
        passed: totalPassed,
        failed: totalFailed,
      },
      gateStates: allGateStates,
      metrics: allMetrics,
    };
    receipts["baseline.json"] = baseline;
  }

  function finish() {
    const next = runJsonPath + ".tmp";
    fs.writeFileSync(next, JSON.stringify(runRecord, null, 2));
    fs.renameSync(next, runJsonPath);
  }
  try {
    if (opts.writeScorecard || opts.writeBaseline) {
      const freshness = checkDistFreshness();
      if (!freshness.ok) throw new Error(freshness.reason);
      publishReceipts(EVALS_DIR, receipts, checkSource, checkBuild, finish);
    } else {
      checkSource();
      checkBuild();
      finish();
    }
  } catch (error) {
    invalidateRun(error.message);
  }
  for (const name of Object.keys(receipts)) {
    console.log(`[eval:run] Wrote evals/${name} (commit=${commit})`);
  }

  console.log(
    `\n[eval:run] SUMMARY: status=${status.toUpperCase()} gates=${totalPassed}/${totalPassed + totalFailed} run=${path.relative(REPO_ROOT, runJsonPath)}`,
  );

  if (status !== "pass") {
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error("[eval:run] FATAL:", err);
    process.exit(1);
  });
}
