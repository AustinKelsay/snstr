import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getDefaultConsumerRepoPath } from "../lib/provenance.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_NAI_SOURCE = getDefaultConsumerRepoPath();

function gitStatusPorcelain(dir) {
  return execFileSync("git", ["status", "--porcelain"], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseBunTestCounts(output) {
  // Bun prints lines like: " 215 pass" and " 0 fail"
  const passMatch = output.match(/^\s*(\d+)\s+pass\b/m);
  const failMatch = output.match(/^\s*(\d+)\s+fail\b/m);
  return {
    passedTests: passMatch ? Number(passMatch[1]) : 0,
    failedTests: failMatch ? Number(failMatch[1]) : 0,
  };
}

export async function runConsumerContracts(lab) {
  const sourceDir = path.resolve(DEFAULT_NAI_SOURCE);
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Consumer repo not found at ${sourceDir}`);
  }

  const gitStatusBefore = gitStatusPorcelain(sourceDir);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-nai-contract-"));
  const tempNaiDir = path.join(tempRoot, "nostr-agent-interface");
  const cacheDir = path.join(REPO_ROOT, ".npm-cache");
  fs.mkdirSync(cacheDir, { recursive: true });

  const env = { ...process.env };
  delete env.npm_config_dry_run;
  delete env.NPM_CONFIG_DRY_RUN;

  try {
    // 1. Pack local snstr tarball into disposable temp dir
    const packJson = execFileSync(
      "npm",
      [
        "pack",
        "--ignore-scripts",
        "--json",
        "--cache",
        cacheDir,
        "--pack-destination",
        tempRoot,
      ],
      { cwd: REPO_ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const tarballName = JSON.parse(packJson)[0].filename;
    const tarballPath = path.join(tempRoot, tarballName);
    const tarballCreated = fs.existsSync(tarballPath);

    // 2. Copy nostr-agent-interface into disposable temp dir (NEVER mutate sourceDir!)
    fs.cpSync(sourceDir, tempNaiDir, {
      recursive: true,
      dereference: false,
      filter: (src) => {
        const rel = path.relative(sourceDir, src);
        if (!rel) return true;
        const top = rel.split(path.sep)[0];
        return top !== ".git" && top !== "node_modules";
      },
    });

    // Point temp copy's snstr dependency to the freshly packed local tarball & install via bun
    const tempPkgPath = path.join(tempNaiDir, "package.json");
    const tempPkg = JSON.parse(fs.readFileSync(tempPkgPath, "utf8"));
    tempPkg.dependencies = {
      ...tempPkg.dependencies,
      snstr: `file:${tarballPath}`,
    };
    fs.writeFileSync(tempPkgPath, JSON.stringify(tempPkg, null, 2));
    // Remove stale lockfile in temp copy so bun resolves the local tarball cleanly
    for (const lockName of ["bun.lock", "bun.lockb", "package-lock.json"]) {
      fs.rmSync(path.join(tempNaiDir, lockName), { force: true });
    }

    const installRes = spawnSync("bun", ["install", "--no-save"], {
      cwd: tempNaiDir,
      encoding: "utf8",
      timeout: 120000,
    });
    if (installRes.status !== 0) {
      throw new Error(
        `bun install in temp NAI copy failed (code=${installRes.status}): ${installRes.stderr || installRes.stdout}`,
      );
    }

    const installedSnstrPkg = JSON.parse(
      fs.readFileSync(
        path.join(tempNaiDir, "node_modules", "snstr", "package.json"),
        "utf8",
      ),
    );
    const installedFromTarball =
      installedSnstrPkg.name === "snstr" &&
      fs.existsSync(
        path.join(tempNaiDir, "node_modules", "snstr", "dist", "testing", "index.js"),
      );

    // 3. Run NAI's test suite inside temp copy
    const testRes = spawnSync(
      "bun",
      ["test", "--path-ignore-patterns=__tests__/interface-parity.test.ts"],
      {
        cwd: tempNaiDir,
        encoding: "utf8",
        timeout: 120000,
      },
    );
    const combinedOut = `${testRes.stdout ?? ""}\n${testRes.stderr ?? ""}`;
    const { passedTests, failedTests } = parseBunTestCounts(combinedOut);

    // 4. Live local-relay publish & readback via NAI's CompatibleRelayPool against strfry
    const liveScript = `
import { getFreshPool } from "./utils/pool.ts";
import { createSignedEvent, createTextNote, generateKeypair } from "snstr";

const relayUrl = process.env.EVAL_STRFRY_URL;
const keys = await generateKeypair();
const note = await createSignedEvent(
  createTextNote("nai-contract-live-strfry", keys.privateKey),
  keys.privateKey,
);
const pool = getFreshPool([relayUrl]);
try {
  const report = await pool.publish([relayUrl], note, { timeout: 4000 });
  const fetched = await pool.get([relayUrl], { ids: [note.id] }, { timeout: 4000 });
  console.log(JSON.stringify({
    publishedOk: report.ok,
    publishedEventId: note.id,
    fetchedEventId: fetched?.id ?? null,
    relayUrl,
  }));
} finally {
  await pool.close();
}
`;
    const liveRes = spawnSync("bun", ["-e", liveScript], {
      cwd: tempNaiDir,
      env: { ...process.env, EVAL_STRFRY_URL: lab.relays.strfry.url },
      encoding: "utf8",
      timeout: 30000,
    });
    let liveRelayCheck = {
      publishedOk: false,
      publishedEventId: "",
      fetchedEventId: "",
      relayUrl: lab.relays.strfry.url,
      stderr: (liveRes.stderr ?? "").slice(0, 400),
    };
    if (liveRes.status === 0) {
      const line = (liveRes.stdout ?? "")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .pop();
      if (line) {
        liveRelayCheck = JSON.parse(line);
      }
    }

    const gitStatusAfter = gitStatusPorcelain(sourceDir);

    return {
      setup: {
        tarballCreated,
        sourceDir,
        tempDir: tempNaiDir,
        installedFromTarball,
      },
      testRun: {
        exitCode: testRes.status ?? -1,
        passedTests,
        failedTests,
        tail: combinedOut.split(/\r?\n/).slice(-12).join("\n"),
      },
      liveRelayCheck,
      nonMutation: {
        gitStatusBefore,
        gitStatusAfter,
      },
    };
  } finally {
    fs.rmSync(tempRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
