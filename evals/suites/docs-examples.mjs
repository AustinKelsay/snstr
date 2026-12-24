import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "../../dist/nip01/client.js";
import { fetchRelayInformation } from "../../dist/nip11/index.js";
import { LocalKeySigner } from "../../dist/signer/index.js";
import { generateKeypair } from "../../dist/utils/crypto.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "examples");

function collectExampleFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectExampleFiles(full, out);
    } else if (entry.name.endsWith(".ts")) {
      out.push(path.relative(REPO_ROOT, full));
    }
  }
  return out.sort();
}

export async function runDocsExamples(lab) {
  // 1. Typecheck all examples via npm run build:examples
  const tc = spawnSync("npm", ["run", "build:examples"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 60000,
  });

  // 2. Execute every runnable TypeScript example via local tsx binary
  const tsxBin = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
  const files = collectExampleFiles(EXAMPLES_DIR);
  const examples = [];

  for (const relFile of files) {
    const started = Date.now();
    const res = spawnSync(tsxBin, [relFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 20000,
    });
    const stdout = (res.stdout ?? "").trim();
    examples.push({
      file: relFile,
      exitCode: res.status ?? -1,
      timedOut: res.error?.code === "ETIMEDOUT",
      durationMs: Date.now() - started,
      stdoutSample: stdout.split(/\r?\n/)[0]?.slice(0, 120) ?? "",
      stderrSample: (res.stderr ?? "").trim().slice(0, 200),
    });
  }

  // 3. Execute core README / docs client workflow directly against live lab strfry
  const keys = await generateKeypair();
  const client = createClient({
    relays: [lab.relays.strfry.url],
    signer: new LocalKeySigner(keys.privateKey),
    relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
  });
  let liveLabSnippet;
  try {
    const report = await client.publishTextNote("docs-examples-live-strfry", [
      ["t", "snstr-eval"],
    ]);
    const fetched = await client.fetchMany([{ ids: [report.event.id] }]);
    const info = await fetchRelayInformation(lab.relays.strfry.url, {
      useCache: false,
    });
    liveLabSnippet = {
      publishedOk: report.ok === true,
      eventId: report.event.id,
      fetchedEventId: fetched[0]?.id ?? null,
      nip11Ok: Boolean(info && info.name),
    };
  } finally {
    await client.close();
  }

  return {
    typecheckExitCode: tc.status ?? -1,
    examples,
    liveLabSnippet,
  };
}
