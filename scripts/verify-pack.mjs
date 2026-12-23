#!/usr/bin/env node
/* eslint-disable no-console */

/**
 * SNSTR 1.0 Package & Universal Runtime Verifier
 *
 * Verifies:
 * 1. Every package.json export target exists in dist/ and in the npm pack tarball.
 * 2. The entire library runtime graph (excluding snstr/testing) is 100% free of
 *    Node built-ins, ws, crypto-js, websocket-polyfill, and eval().
 * 3. Published .d.ts files contain zero Vitest/Jest test-runner leakage.
 * 4. A fresh isolated consumer installing the packed tarball can import every
 *    key subpath in native ESM and typecheck strictly under NodeNext.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function fail(msg) {
  console.error(`[pack:verify] FAIL: ${msg}`);
  process.exit(1);
}

function toPackPath(p) {
  if (typeof p !== "string" || p.length === 0) return null;
  return p.startsWith("./") ? p.slice(2) : p;
}

function collectExportTargets(node, out) {
  if (typeof node === "string") {
    const p = toPackPath(node);
    if (p) out.add(p);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const val of Object.values(node)) collectExportTargets(val, out);
}

function collectSpecifiers(source) {
  const specs = [];
  const patterns = [
    /\b(?:import|export)\b[\s\S]*?\bfrom\s*["']([^"']+)["']/g,
    /(?:^|\n)\s*import\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(source)) !== null) {
      specs.push(m[1]);
    }
  }
  return specs;
}

function verifyUniversalRuntimeGraph(entryFiles) {
  const builtins = new Set(builtinModules.map((b) => b.replace(/^node:/, "")));
  const forbiddenPackages = new Set(["ws", "websocket-polyfill", "crypto-js"]);
  const visited = new Set();
  const pending = entryFiles.map((entryFile) =>
    path.resolve(repoRoot, entryFile),
  );
  const violations = [];

  while (pending.length > 0) {
    const filePath = pending.pop();
    if (visited.has(filePath)) continue;
    visited.add(filePath);

    if (!fs.existsSync(filePath)) {
      violations.push(`missing file ${path.relative(repoRoot, filePath)}`);
      continue;
    }

    const source = fs.readFileSync(filePath, "utf8");
    if (/\beval\s*\(/.test(source)) {
      violations.push(`${path.relative(repoRoot, filePath)} uses eval()`);
    }

    for (const spec of collectSpecifiers(source)) {
      if (spec.startsWith(".")) {
        pending.push(path.resolve(path.dirname(filePath), spec));
        continue;
      }
      const pkg = spec.startsWith("@")
        ? spec.split("/").slice(0, 2).join("/")
        : spec.split("/")[0];
      const bare = pkg.replace(/^node:/, "");
      if (
        spec.startsWith("node:") ||
        builtins.has(bare) ||
        forbiddenPackages.has(pkg)
      ) {
        violations.push(
          `${path.relative(repoRoot, filePath)} imports non-universal dependency ${JSON.stringify(spec)}`,
        );
      }
    }
  }

  if (violations.length > 0) {
    fail(`Universal runtime purity failed:\n  - ${violations.join("\n  - ")}`);
  }
  return visited.size;
}

function walkFiles(dir, ext, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

function verifyDeclarationPurity(distRoot) {
  const forbidden = [
    /\bvitest\b/,
    /\bjest\s*\./,
    /@types\/jest/,
    /from\s*["'](?:vitest|@jest\/globals|jest)["']/,
  ];
  const polluted = walkFiles(distRoot, ".d.ts").filter((f) => {
    const text = fs.readFileSync(f, "utf8");
    return forbidden.some((re) => re.test(text));
  });
  if (polluted.length > 0) {
    fail(
      `Published declarations leak test runner types: ${polluted.map((p) => path.relative(repoRoot, p)).join(", ")}`,
    );
  }
}

const pkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
);

const referenced = new Set();
if (pkg.types) referenced.add(toPackPath(pkg.types));
collectExportTargets(pkg.exports, referenced);
const referencedFiles = [...referenced].filter(Boolean);

const missingOnDisk = referencedFiles.filter(
  (p) => !fs.existsSync(path.join(repoRoot, p)),
);
if (missingOnDisk.length > 0) {
  fail(`Missing dist files: ${missingOnDisk.join(", ")}`);
}

const universalExportEntries = Object.entries(pkg.exports)
  .filter(([subpath]) => subpath !== "./testing")
  .map(([, target]) =>
    typeof target === "string"
      ? toPackPath(target)
      : toPackPath(target?.import),
  )
  .filter((p) => p && p.endsWith(".js"));

const universalModuleCount = verifyUniversalRuntimeGraph(
  universalExportEntries,
);
verifyDeclarationPurity(path.join(repoRoot, "dist"));

const cacheDir = path.join(repoRoot, ".npm-cache");
fs.mkdirSync(cacheDir, { recursive: true });

const dryRunOutput = execFileSync(
  "npm",
  ["pack", "--dry-run", "--ignore-scripts", "--json", "--cache", cacheDir],
  { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);
const dryRunInfo = JSON.parse(dryRunOutput)[0];
const packedPaths = new Set((dryRunInfo.files || []).map((f) => f.path));

const missingInTarball = referencedFiles.filter((p) => !packedPaths.has(p));
if (missingInTarball.length > 0) {
  fail(`Missing from npm tarball: ${missingInTarball.join(", ")}`);
}

// Install packed tarball in isolated temp consumer and verify ESM runtime + TS types
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-v1-pack-verify-"));
const nonDryRunEnv = { ...process.env };
delete nonDryRunEnv.npm_config_dry_run;
delete nonDryRunEnv.NPM_CONFIG_DRY_RUN;
try {
  const packOut = execFileSync(
    "npm",
    [
      "pack",
      "--ignore-scripts",
      "--json",
      "--cache",
      cacheDir,
      "--pack-destination",
      tempDir,
    ],
    {
      cwd: repoRoot,
      env: nonDryRunEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const tarball = path.join(tempDir, JSON.parse(packOut)[0].filename);

  fs.writeFileSync(
    path.join(tempDir, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      cacheDir,
      tarball,
    ],
    { cwd: tempDir, env: nonDryRunEnv, stdio: "pipe" },
  );

  // Runtime ESM import verification across ALL universal subpaths with globalThis.process deleted
  // (simulates browser / Cloudflare Workers / Deno Edge environment)
  const universalSubpaths = Object.keys(pkg.exports)
    .filter((subpath) => subpath !== "./testing")
    .map((subpath) =>
      subpath === "." ? "snstr" : `snstr/${subpath.slice(2)}`,
    );

  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        "const realExit = process.exit.bind(process);",
        "delete globalThis.process;",
        `const subpaths = ${JSON.stringify(universalSubpaths)};`,
        "for (const s of subpaths) { await import(s); }",
        'const root = await import("snstr");',
        'const client = await import("snstr/client");',
        'const pool = await import("snstr/pool");',
        'const relay = await import("snstr/relay");',
        'const signer = await import("snstr/signer");',
        'const nip04 = await import("snstr/nip04");',
        'const nip19 = await import("snstr/nip19");',
        'const nip44 = await import("snstr/nip44");',
        'const nip46 = await import("snstr/nip46");',
        'const nip47 = await import("snstr/nip47");',
        'const nip57 = await import("snstr/nip57");',
        'if (typeof root.createClient !== "function") realExit(1);',
        'if (typeof client.NostrClient !== "function") realExit(1);',
        'if (typeof pool.RelayPool !== "function") realExit(1);',
        'if (typeof relay.Relay !== "function") realExit(1);',
        'if (typeof signer.LocalKeySigner !== "function") realExit(1);',
        'if (typeof nip04.encrypt !== "function") realExit(1);',
        'if (typeof nip19.encodePublicKey !== "function") realExit(1);',
        'if (typeof nip44.encrypt !== "function") realExit(1);',
        'if (typeof nip46.NostrRemoteSignerClient !== "function") realExit(1);',
        'if (typeof nip47.NostrWalletConnectClient !== "function") realExit(1);',
        'if (typeof nip57.NostrZapClient !== "function") realExit(1);',
      ].join("\n"),
    ],
    { cwd: tempDir, stdio: "pipe" },
  );

  // Verify snstr/testing imports cleanly even WITHOUT optional peer `ws` installed
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        'const testing = await import("snstr/testing");',
        'if (typeof testing.NostrRelay !== "function") process.exit(1);',
      ].join("\n"),
    ],
    { cwd: tempDir, stdio: "pipe" },
  );

  // Typecheck strict universal ESM consumer WITHOUT @types/node installed
  const consumerFile = path.join(tempDir, "consumer.mts");
  fs.writeFileSync(
    consumerFile,
    [
      'import { createClient, LocalKeySigner, type NostrEvent, type RelayInterface, type PublishReport } from "snstr";',
      'import { Relay } from "snstr/relay";',
      'import { RelayPool } from "snstr/pool";',
      'import { encrypt as encrypt44 } from "snstr/nip44";',
      'import { encodePublicKey } from "snstr/nip19";',
      'import { NostrRemoteSignerClient } from "snstr/nip46";',
      'import { NostrWalletConnectClient } from "snstr/nip47";',
      'import { NostrZapClient } from "snstr/nip57";',
      'import { NostrRelay } from "snstr/testing";',
      "",
      'const r: RelayInterface = new Relay("wss://relay.example.com");',
      "const p = new RelayPool();",
      "const c = createClient({ pool: p });",
      "void [r, c, LocalKeySigner, encrypt44, encodePublicKey, NostrRemoteSignerClient, NostrWalletConnectClient, NostrZapClient, NostrRelay];",
      "export type Check = [NostrEvent, PublishReport];",
    ].join("\n"),
  );

  const program = ts.createProgram({
    rootNames: [consumerFile],
    options: {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts", "lib.dom.d.ts"],
    },
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => tempDir,
      getNewLine: () => "\n",
    });
    fail(`Packed consumer typecheck failed:\n${formatted}`);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(
  `[pack:verify] OK (${referencedFiles.length} export targets, ${packedPaths.size} packed files, ${universalModuleCount} universal runtime modules with 0 Node built-ins)`,
);
