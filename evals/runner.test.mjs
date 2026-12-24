import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { publishReceipts } from "./lib/receipts.mjs";
import {
  runArdiaBrowserCheck,
  runLifecycleSubprocess,
  subscribeUntilEose,
} from "./suites/chaos-lifecycle.mjs";
import { connectForChallenge } from "./suites/nip-compliance.mjs";

test("a rebuild between receipts or after both restores the previous pair", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-receipts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "results"));
  const score = path.join(dir, "scorecard.json");
  const baseline = path.join(dir, "baseline.json");
  fs.writeFileSync(score, "previous score");
  const pair = { "scorecard.json": { pass: true }, "baseline.json": {} };
  for (const failAt of [2, 3]) {
    let checks = 0;
    function checkBuild() {
      if (++checks === failAt) throw new Error("Build changed");
    }
    assert.throws(
      () =>
        publishReceipts(
          dir,
          pair,
          () => {},
          checkBuild,
          () => {},
        ),
      /Build changed/,
    );
    assert.equal(fs.readFileSync(score, "utf8"), "previous score");
    assert.equal(fs.existsSync(baseline), false);
    assert.deepEqual(fs.readdirSync(path.join(dir, "results")), []);
  }
});

test("missing runtime and browser reject without uncaught child errors", async () => {
  const missing = path.join(os.tmpdir(), "snstr-missing-runtime", "bun");
  await assert.rejects(runLifecycleSubprocess(missing, []), { code: "ENOENT" });
  await assert.rejects(runArdiaBrowserCheck("", missing + "-ardia"), {
    code: "ENOENT",
  });
});

test("missing initial EOSE fails the suite and a prompt EOSE succeeds", async () => {
  await assert.rejects(
    subscribeUntilEose({ subscribe() {} }, [], () => {}, 10),
    /EOSE timed out/,
  );
  await subscribeUntilEose(
    { subscribe: (_, __, done) => done() },
    [],
    () => {},
  );
});

test("AUTH listener is removed after refusal, timeout and early challenge", async () => {
  const relay = new EventEmitter();
  relay.connect = async () => false;
  await assert.rejects(connectForChallenge(relay, 10), /Failed to connect/);
  assert.equal(relay.listenerCount("auth"), 0);
  relay.connect = async () => true;
  await assert.rejects(connectForChallenge(relay, 10), /no AUTH challenge/);
  assert.equal(relay.listenerCount("auth"), 0);
  relay.connect = async () => relay.emit("auth", "challenge");
  assert.equal(await connectForChallenge(relay), "challenge");
  assert.equal(relay.listenerCount("auth"), 0);
});

test("raw runs accept unchanged dirty trees and reject source drift during import", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-source-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const root = path.join(cwd, "evals");
  fs.cpSync(import.meta.dirname, root, {
    recursive: true,
    filter: (src) =>
      !["results", "chaos-relay.exe"].includes(path.basename(src)) &&
      !src.endsWith("chaos-relay/chaos-relay"),
  });
  fs.mkdirSync(path.join(cwd, "dist"));
  fs.writeFileSync(path.join(cwd, "dist/index.js"), "");
  fs.writeFileSync(path.join(cwd, ".gitignore"), "evals/results/\n");
  // Exercise the actual CLI with a disposable lab and deliberately empty observations.
  fs.writeFileSync(
    path.join(root, "env/lab.mjs"),
    "export function startLab() { return { stop() {}, fingerprint() { return {}; } }; }",
  );
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "manifest.json"), "utf8"),
  );
  for (const { file } of manifest.suites) {
    const module = path.join(cwd, file);
    const name = fs
      .readFileSync(module, "utf8")
      .match(/export async function (run\w+)\(lab\)/)[1];
    fs.writeFileSync(
      module,
      `import fs from "node:fs";
      if (process.env.CHANGE_SOURCE) fs.appendFileSync(new URL(import.meta.url), "\\n");
      export function ${name}() { return {}; }`,
    );
  }
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-b", "fixture");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.org",
    "commit",
    "--no-gpg-sign",
    "-m",
    "Fixture",
  );
  function run(change) {
    const result = spawnSync(
      process.execPath,
      ["evals/run.mjs", "--suites", "benchmarks"],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          CHANGE_SOURCE: change ? "1" : "",
          SNSTR_NAI_REPO: path.join(cwd, "absent"),
        },
      },
    );
    assert.equal(result.status, 1, result.stderr);
    const latest = JSON.parse(
      fs.readFileSync(path.join(root, "results/latest.json"), "utf8"),
    );
    return JSON.parse(fs.readFileSync(latest.runJsonPath, "utf8"));
  }
  const changed = run(true);
  assert.equal(changed.status, "invalid");
  assert.match(changed.invalidReason, /Source changed/);
  const stable = run(false);
  assert.equal(stable.dirty, true);
  assert.equal(stable.status, "fail"); // Empty observations, valid provenance.
});
