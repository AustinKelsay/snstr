#!/usr/bin/env node
/**
 * Automated QA gate runner for SNSTR 1.0 `guides/`.
 *
 * Runs:
 *  1. Built asset integrity & 100% offline verification (zero external CDN tags)
 *  2. PII, secret, private-path, and stray em-dash scrub across `guides/`
 *  3. Export & 23-NIP completeness + runnable example link check
 *  4. Fenced TypeScript snippet verification (real v1.0.0 exports, zero 0.x rot across guides/ & src/ READMEs)
 *  5. Headless Ardia Browser QA at Desktop (1440x900) and Mobile (390x844) with live playground crypto clicks
 *
 * Optional flag:
 *   --screenshots <dir>  Save desktop (dark/light) and mobile PNG screenshots for visual inspection
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { NIP_MATRIX, SUBPATH_DOCS } from "./src/data.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const GUIDES_DIR = __dirname;
const ARDIA_BIN =
  process.env.CHROME_BIN ||
  path.join(os.homedir(), ".local", "bin", "ardia-automation");

const REMOVED_0X_PATTERNS = [
  { name: "new Nostr(", re: /\bnew\s+Nostr\s*\(/ },
  { name: "Nip07Nostr", re: /\bNip07Nostr\b/ },
  { name: "querySync(", re: /\.querySync\s*\(/ },
  { name: "initializeCrypto", re: /\binitializeCrypto\b/ },
  { name: "initializeNIP04Crypto", re: /\binitializeNIP04Crypto\b/ },
  { name: "initializeNIP17Crypto", re: /\binitializeNIP17Crypto\b/ },
  { name: "SimpleNIP46Client", re: /\bSimpleNIP46Client\b/ },
  { name: "SimpleNIP46Bunker", re: /\bSimpleNIP46Bunker\b/ },
  { name: "new ZapClient(", re: /\bnew\s+ZapClient\s*\(/ },
  { name: "getNostrClient(", re: /\.getNostrClient\s*\(/ },
  { name: "connectToRelays(", re: /\.connectToRelays\s*\(/ },
  { name: "disconnectFromRelays(", re: /\.disconnectFromRelays\s*\(/ },
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseArgs(argv) {
  const opts = { screenshots: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--screenshots" && argv[i + 1]) {
      opts.screenshots = path.resolve(argv[++i]);
    }
  }
  return opts;
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function extractFencedCodeBlocks(markdown, langs = ["ts", "typescript"]) {
  const blocks = [];
  const re = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    const lang = m[1].toLowerCase();
    if (langs.includes(lang)) {
      blocks.push({ lang, code: m[2] });
    }
  }
  return blocks;
}

function checkAssetsAndOffline() {
  const errors = [];
  const required = [
    "guides/index.html",
    "guides/GUIDE.md",
    "guides/llms.txt",
    "guides/assets/snstr.bundle.mjs",
  ];
  for (const rel of required) {
    const full = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      errors.push(`Missing or empty generated guide artifact: ${rel}`);
    }
  }
  if (errors.length > 0) return errors;

  const html = fs.readFileSync(path.join(GUIDES_DIR, "index.html"), "utf8");
  const externalAssetRe =
    /<(?:script|link|img|iframe)[^>]*(?:src|href)=["']https?:\/\//i;
  if (externalAssetRe.test(html)) {
    errors.push("guides/index.html references an external http(s) asset (must be 100% offline)");
  }
  if (/@import\s+url\(\s*["']?https?:\/\//i.test(html)) {
    errors.push("guides/index.html contains an external CSS @import");
  }

  const bundle = fs.readFileSync(
    path.join(GUIDES_DIR, "assets", "snstr.bundle.mjs"),
    "utf8",
  );
  if (/["']node:[a-z0-9/_-]+["']/.test(bundle)) {
    errors.push("guides/assets/snstr.bundle.mjs contains a node: builtin specifier");
  }
  if (/["']node:[a-z0-9/_-]+["']/.test(html)) {
    errors.push("guides/index.html embedded bundle contains a node: builtin specifier");
  }
  if (html.includes('import("./assets/snstr.bundle.mjs")')) {
    errors.push("guides/index.html still uses dynamic ESM import that fails over file://");
  }

  return errors;
}

function checkScorecardParity() {
  const errors = [];
  const scorecardPath = path.join(REPO_ROOT, "evals", "scorecard.json");
  if (!fs.existsSync(scorecardPath)) return errors;

  const scorecard = JSON.parse(fs.readFileSync(scorecardPath, "utf8"));
  const expectedCommitShort = String(scorecard.commit ?? "").slice(0, 8);
  if (!expectedCommitShort) {
    errors.push("evals/scorecard.json is missing a commit field");
    return errors;
  }

  const status = String(scorecard.status ?? "").toLowerCase();
  if (!["pass", "fail", "warn"].includes(status)) {
    errors.push(
      `evals/scorecard.json has invalid status (${JSON.stringify(scorecard.status)})`,
    );
    return errors;
  }
  const gatesPassed = scorecard.gates?.passed;
  const gatesFailed = scorecard.gates?.failed;
  if (!Number.isInteger(gatesPassed) || !Number.isInteger(gatesFailed)) {
    errors.push(
      "evals/scorecard.json is missing integer gates.passed / gates.failed counts",
    );
    return errors;
  }
  if (gatesFailed > 0 && status === "pass") {
    errors.push(
      `evals/scorecard.json reports status="pass" despite gates.failed=${gatesFailed}`,
    );
  }

  const totalGates = gatesPassed + gatesFailed;
  const expectedRatio = `${gatesPassed}/${totalGates}`;
  const expectedStatusLabel = status.toUpperCase();
  const evalPass = status === "pass" && gatesFailed === 0;
  const expectedSummary =
    typeof scorecard.summary === "string" && scorecard.summary.trim().length > 0
      ? scorecard.summary
      : null;
  const escapeHtmlInline = (str) =>
    String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const html = fs.readFileSync(path.join(GUIDES_DIR, "index.html"), "utf8");
  const guideMd = fs.readFileSync(path.join(GUIDES_DIR, "GUIDE.md"), "utf8");
  const llmsTxt = fs.readFileSync(path.join(GUIDES_DIR, "llms.txt"), "utf8");

  // 1. Commit parity across index.html, GUIDE.md, and llms.txt
  const htmlHeroCommit = html.match(/commit\s+([0-9a-f]{7,40})/)?.[1] ?? null;
  const htmlFooterCommit =
    html.match(/Built from commit <code>([0-9a-f]{7,40})<\/code>/)?.[1] ?? null;
  const mdCommit = guideMd.match(/commit\s+`([0-9a-f]{7,40})`/)?.[1] ?? null;
  const llmsCommit =
    llmsTxt.match(/Eval status:[^\n]*at commit\s+([0-9a-f]{7,40})/)?.[1] ?? null;

  if (htmlHeroCommit !== expectedCommitShort) {
    errors.push(
      `guides/index.html hero commit (${htmlHeroCommit}) does not match evals/scorecard.json commit (${expectedCommitShort})`,
    );
  }
  if (htmlFooterCommit !== expectedCommitShort) {
    errors.push(
      `guides/index.html footer commit (${htmlFooterCommit}) does not match evals/scorecard.json commit (${expectedCommitShort})`,
    );
  }
  if (mdCommit !== expectedCommitShort) {
    errors.push(
      `guides/GUIDE.md commit (${mdCommit}) does not match evals/scorecard.json commit (${expectedCommitShort})`,
    );
  }
  if (llmsCommit !== expectedCommitShort) {
    errors.push(
      `guides/llms.txt commit (${llmsCommit}) does not match evals/scorecard.json commit (${expectedCommitShort})`,
    );
  }

  // 2. Gate counts & status parity across index.html, GUIDE.md, and llms.txt
  const expectedHtmlHeroGates = `<span>${expectedStatusLabel}: ${expectedRatio} eval gates passing</span>`;
  if (!html.includes(expectedHtmlHeroGates)) {
    const actualHero =
      html.match(/<span>[^<]*eval gates passing<\/span>/)?.[0] ?? "missing";
    errors.push(
      `guides/index.html hero status/gates stale: expected "${expectedHtmlHeroGates}", found "${actualHero}"`,
    );
  }
  const htmlStatGates =
    html.match(
      /<div class="stat-value">(\d+\/\d+)<\/div>\s*<div class="stat-label">Hermetic eval hard gates passing/,
    )?.[1] ?? null;
  if (htmlStatGates !== expectedRatio) {
    errors.push(
      `guides/index.html stat card gate count (${htmlStatGates}) does not match evals/scorecard.json (${expectedRatio})`,
    );
  }

  const expectedMdScorecard = `(${expectedStatusLabel}: ${expectedRatio} hard gates passing at commit \`${expectedCommitShort}\`)`;
  if (!guideMd.includes(expectedMdScorecard)) {
    const actualMdLine =
      guideMd.match(/^> Latest eval scorecard:.*$/m)?.[0] ?? "missing";
    errors.push(
      `guides/GUIDE.md scorecard status/gates stale: expected "${expectedMdScorecard}", found "${actualMdLine}"`,
    );
  }

  const expectedLlmsStatus = `> Eval status: ${expectedStatusLabel} (${expectedRatio} deterministic hard gates passing at commit ${expectedCommitShort}; see evals/scorecard.json).`;
  if (!llmsTxt.includes(expectedLlmsStatus)) {
    const actualLlmsLine =
      llmsTxt.match(/^> Eval status:.*$/m)?.[0] ?? "missing";
    errors.push(
      `guides/llms.txt eval status stale: expected "${expectedLlmsStatus}", found "${actualLlmsLine}"`,
    );
  }

  // 3. Scorecard summary parity across index.html, GUIDE.md, and llms.txt
  if (expectedSummary) {
    const expectedHtmlSummary = `Latest scorecard: ${escapeHtmlInline(expectedSummary)}`;
    if (!html.includes(expectedHtmlSummary)) {
      errors.push(
        `guides/index.html eval summary stale: expected "${expectedHtmlSummary}" from evals/scorecard.json`,
      );
    }
    const expectedMdSummary = `> Eval summary: ${expectedSummary}`;
    if (!guideMd.includes(expectedMdSummary)) {
      errors.push(
        `guides/GUIDE.md eval summary stale: expected "${expectedMdSummary}" from evals/scorecard.json`,
      );
    }
    if (!llmsTxt.includes(expectedMdSummary)) {
      errors.push(
        `guides/llms.txt eval summary stale: expected "${expectedMdSummary}" from evals/scorecard.json`,
      );
    }
  }

  // 4. NIP verification matrix pass/pending state parity across index.html and GUIDE.md
  const tbodyMatch = html.match(/<tbody id="nip-tbody">([\s\S]*?)<\/tbody>/);
  if (!tbodyMatch) {
    errors.push("guides/index.html is missing <tbody id=\"nip-tbody\">");
  } else {
    const tbody = tbodyMatch[1];
    const htmlNipRows = (tbody.match(/<tr class="nip-row"/g) ?? []).length;
    const htmlPassBadges = (
      tbody.match(/>(?:Eval Pass \([^<]*\)|Example \+ Suite Pass)<\/span>/g) ??
      []
    ).length;
    const htmlPendingBadges = (
      tbody.match(/>Pending Eval<\/span>/g) ?? []
    ).length;
    if (evalPass) {
      if (htmlNipRows === 0 || htmlPassBadges !== htmlNipRows || htmlPendingBadges > 0) {
        errors.push(
          `guides/index.html NIP matrix pass state mismatch for passing scorecard (rows=${htmlNipRows}, passBadges=${htmlPassBadges}, pendingBadges=${htmlPendingBadges})`,
        );
      }
    } else if (htmlPassBadges > 0 || htmlPendingBadges !== htmlNipRows) {
      errors.push(
        `guides/index.html NIP matrix stale for ${expectedStatusLabel} scorecard (rows=${htmlNipRows}, passBadges=${htmlPassBadges}, pendingBadges=${htmlPendingBadges})`,
      );
    }
  }

  const mdNipRows = guideMd.match(/^\| NIP-[^|\n]+\|[^\n]+\|$/gm) ?? [];
  const mdPassRows = mdNipRows.filter((line) => /\|\s*PASS \(/.test(line)).length;
  const mdPendingRows = mdNipRows.filter((line) => /\|\s*pending\s*\|$/.test(line)).length;
  if (evalPass) {
    if (mdNipRows.length === 0 || mdPassRows !== mdNipRows.length || mdPendingRows > 0) {
      errors.push(
        `guides/GUIDE.md NIP matrix pass state mismatch for passing scorecard (rows=${mdNipRows.length}, passRows=${mdPassRows}, pendingRows=${mdPendingRows})`,
      );
    }
  } else if (mdPassRows > 0 || mdPendingRows !== mdNipRows.length) {
    errors.push(
      `guides/GUIDE.md NIP matrix stale for ${expectedStatusLabel} scorecard (rows=${mdNipRows.length}, passRows=${mdPassRows}, pendingRows=${mdPendingRows})`,
    );
  }

  // 5. Key metric parity in index.html
  const metricsMap = new Map(scorecard.metrics ?? []);
  const nip19Ops = metricsMap.get("nip19_roundtrip_ops_sec");
  if (typeof nip19Ops === "number" && Number.isFinite(nip19Ops)) {
    const expectedOpsText = `${Number(nip19Ops).toLocaleString("en-US")} ops/s`;
    if (!html.includes(expectedOpsText)) {
      errors.push(
        `guides/index.html metrics stale: expected "${expectedOpsText}" from evals/scorecard.json`,
      );
    }
  }
  const nip44Ops = metricsMap.get("nip44_100b_ops_sec");
  if (typeof nip44Ops === "number" && Number.isFinite(nip44Ops)) {
    const expectedNip44Text = `NIP-44 100B: ${Number(nip44Ops).toLocaleString("en-US")} ops/s`;
    if (!html.includes(expectedNip44Text)) {
      errors.push(
        `guides/index.html metrics stale: expected "${expectedNip44Text}" from evals/scorecard.json`,
      );
    }
  }
  const examplesExecuted = metricsMap.get("examples_executed");
  const examplesPassed = metricsMap.get("examples_passed");
  if (typeof examplesExecuted === "number" && Number.isFinite(examplesExecuted)) {
    const expectedExamplesText =
      typeof examplesPassed === "number" && Number.isFinite(examplesPassed)
        ? `<div class="stat-value">${examplesPassed} / ${examplesExecuted}</div>`
        : `<div class="stat-value">${examplesExecuted}</div>`;
    if (!html.includes(expectedExamplesText)) {
      errors.push(
        `guides/index.html metrics stale: expected "${expectedExamplesText}" from evals/scorecard.json`,
      );
    }
  }

  return errors;
}

function checkScrub() {
  const errors = [];
  const homePrefixMac = "/" + "Users" + "/";
  const homePrefixLinux = "/" + "home" + "/";
  const realNsecRe = /\bnsec1[02-9ac-hj-np-z]{58}\b/;
  const emDash = "\u2014";

  const files = walkFiles(GUIDES_DIR).filter((f) => {
    const ext = path.extname(f);
    return [".html", ".md", ".txt", ".json", ".mjs", ".css"].includes(ext);
  });

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    if (rel === "guides/assets/snstr.bundle.mjs") continue;
    const text = fs.readFileSync(file, "utf8");
    if (text.includes(homePrefixMac)) {
      errors.push(`PII/path scrub failed (${rel}): contains ${homePrefixMac}`);
    }
    if (text.includes(homePrefixLinux)) {
      errors.push(`PII/path scrub failed (${rel}): contains ${homePrefixLinux}`);
    }
    if (realNsecRe.test(text)) {
      errors.push(`Secret scrub failed (${rel}): contains a real nsec1 secret`);
    }
    if (text.includes(emDash)) {
      errors.push(`Style scrub failed (${rel}): contains unwanted em-dash`);
    }
  }
  return errors;
}

function checkCompleteness(pkg) {
  const errors = [];
  const exportKeys = Object.keys(pkg.exports);
  const html = fs.readFileSync(path.join(GUIDES_DIR, "index.html"), "utf8");
  const guideMd = fs.readFileSync(path.join(GUIDES_DIR, "GUIDE.md"), "utf8");
  const llmsTxt = fs.readFileSync(path.join(GUIDES_DIR, "llms.txt"), "utf8");

  for (const key of exportKeys) {
    const importPath = key === "." ? "snstr" : `snstr/${key.slice(2)}`;
    if (!llmsTxt.includes(`\`${importPath}\``)) {
      errors.push(`guides/llms.txt missing subpath export: ${importPath}`);
    }
    if (!html.includes(`>${importPath}<`)) {
      errors.push(`guides/index.html missing subpath export card: ${importPath}`);
    }
    if (!guideMd.includes(`\`${importPath}\``)) {
      errors.push(`guides/GUIDE.md missing subpath export: ${importPath}`);
    }
  }

  if (NIP_MATRIX.length !== 23) {
    errors.push(`Expected 23 NIPs in NIP_MATRIX, found ${NIP_MATRIX.length}`);
  }
  for (const item of NIP_MATRIX) {
    if (!html.includes(`>${item.nip}<`)) {
      errors.push(`guides/index.html missing NIP row: ${item.nip}`);
    }
    if (!guideMd.includes(`| ${item.nip} |`)) {
      errors.push(`guides/GUIDE.md missing NIP row: ${item.nip}`);
    }
    const exFull = path.join(REPO_ROOT, item.example);
    if (!fs.existsSync(exFull)) {
      errors.push(`NIP matrix example path does not exist: ${item.example}`);
    }
  }

  return errors;
}

async function checkDocsSnippetsAndDocRot(pkg) {
  const errors = [];
  const exportCache = new Map();

  async function getExportedNamesForSubpath(specifier) {
    if (exportCache.has(specifier)) return exportCache.get(specifier);
    const key = specifier === "snstr" ? "." : `./${specifier.slice("snstr/".length)}`;
    const entry = pkg.exports[key];
    if (!entry) return null;

    const names = new Set();
    const jsRel = typeof entry === "string" ? entry : entry.import;
    const dtsRel = typeof entry === "string" ? null : entry.types;

    if (jsRel) {
      const mod = await import(pathToFileURL(path.join(REPO_ROOT, jsRel)).href);
      for (const k of Object.keys(mod)) names.add(k);
    }

    if (dtsRel) {
      const dtsPath = path.join(REPO_ROOT, dtsRel);
      const program = ts.createProgram([dtsPath], {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        skipLibCheck: true,
        noEmit: true,
      });
      const checker = program.getTypeChecker();
      const sf = program.getSourceFile(dtsPath);
      if (sf) {
        const sym = checker.getSymbolAtLocation(sf);
        if (sym) {
          for (const exp of checker.getExportsOfModule(sym)) {
            names.add(exp.getName());
          }
        }
      }
    }

    exportCache.set(specifier, names);
    return names;
  }

  // 1. Strictly validate every fenced TS snippet in guides/GUIDE.md and guides/llms.txt
  const guideDocs = ["guides/GUIDE.md", "guides/llms.txt"];
  let checkedBlocks = 0;
  let checkedImports = 0;

  for (const rel of guideDocs) {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    const blocks = extractFencedCodeBlocks(text);
    if (blocks.length === 0) {
      errors.push(`${rel} contains zero fenced TypeScript blocks`);
      continue;
    }

    for (const [idx, block] of blocks.entries()) {
      checkedBlocks += 1;
      for (const pat of REMOVED_0X_PATTERNS) {
        if (pat.re.test(block.code)) {
          errors.push(`${rel} code block #${idx + 1} uses removed 0.x symbol: ${pat.name}`);
        }
      }

      const sf = ts.createSourceFile(
        `${rel}#${idx + 1}.ts`,
        block.code,
        ts.ScriptTarget.ES2022,
        true,
        ts.ScriptKind.TS,
      );
      if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) {
        errors.push(`${rel} code block #${idx + 1} has TypeScript syntax errors`);
      }

      for (const stmt of sf.statements) {
        if (
          ts.isImportDeclaration(stmt) &&
          ts.isStringLiteral(stmt.moduleSpecifier)
        ) {
          const spec = stmt.moduleSpecifier.text;
          if (spec === "snstr" || spec.startsWith("snstr/")) {
            const exported = await getExportedNamesForSubpath(spec);
            if (!exported) {
              errors.push(
                `${rel} code block #${idx + 1} imports non-existent subpath "${spec}"`,
              );
              continue;
            }
            const bindings = stmt.importClause?.namedBindings;
            if (bindings && ts.isNamedImports(bindings)) {
              for (const el of bindings.elements) {
                checkedImports += 1;
                const importedName = el.propertyName
                  ? el.propertyName.text
                  : el.name.text;
                if (!exported.has(importedName)) {
                  errors.push(
                    `${rel} code block #${idx + 1} imports unknown symbol "${importedName}" from "${spec}"`,
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  // 2. Validate SUBPATH_DOCS[*].keyExports and NIP_MATRIX[*].symbols against real dist/ runtime + .d.ts exports
  let checkedMetadataExports = 0;
  for (const [key, info] of Object.entries(SUBPATH_DOCS)) {
    if (key === "./nip07-ambient") continue;
    const exported = await getExportedNamesForSubpath(info.importPath);
    if (!exported) {
      errors.push(`SUBPATH_DOCS["${key}"] references unknown subpath "${info.importPath}"`);
      continue;
    }
    for (const symName of info.keyExports ?? []) {
      checkedMetadataExports += 1;
      if (!exported.has(symName)) {
        errors.push(
          `SUBPATH_DOCS["${key}"] (${info.importPath}) lists non-existent export "${symName}"`,
        );
      }
    }
  }

  for (const item of NIP_MATRIX) {
    const subpaths = item.subpath
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const unionExports = new Set();
    for (const spec of subpaths) {
      const exported = await getExportedNamesForSubpath(spec);
      if (!exported) {
        errors.push(`NIP_MATRIX[${item.nip}] references unknown subpath "${spec}"`);
        continue;
      }
      for (const name of exported) unionExports.add(name);
    }
    for (const symName of item.symbols ?? []) {
      checkedMetadataExports += 1;
      if (!unionExports.has(symName)) {
        errors.push(
          `NIP_MATRIX[${item.nip}] lists symbol "${symName}" not exported by ${item.subpath}`,
        );
      }
    }
  }

  // 3. Scan README.md and all src/*/README.md for stale 0.x API usage inside fenced TS blocks
  const docFiles = [
    path.join(REPO_ROOT, "README.md"),
    ...walkFiles(path.join(REPO_ROOT, "src")).filter(
      (f) => path.basename(f) === "README.md",
    ),
  ];

  for (const file of docFiles) {
    const rel = path.relative(REPO_ROOT, file);
    const text = fs.readFileSync(file, "utf8");
    const blocks = extractFencedCodeBlocks(text);
    for (const [idx, block] of blocks.entries()) {
      for (const pat of REMOVED_0X_PATTERNS) {
        if (pat.re.test(block.code)) {
          errors.push(`${rel} code block #${idx + 1} still contains 0.x symbol: ${pat.name}`);
        }
      }
    }
  }

  return {
    errors,
    checkedBlocks,
    checkedImports,
    checkedMetadataExports,
    checkedReadmes: docFiles.length,
  };
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.sessionId = null;

    ws.addEventListener("message", (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
        return;
      }
      if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params, msg.sessionId);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  send(method, params = {}, useSession = true) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (useSession && this.sessionId) {
      payload.sessionId = this.sessionId;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime.evaluate exception";
      throw new Error(desc);
    }
    return res.result?.value;
  }
}

async function runArdiaBrowserQa({ screenshotsDir }) {
  if (!fs.existsSync(ARDIA_BIN)) {
    throw new Error(`Ardia binary not found at ${ARDIA_BIN}`);
  }

  const mimeMap = {
    ".html": "text/html; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ts": "text/plain; charset=utf-8",
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const relPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const target = path.resolve(REPO_ROOT, relPath || "guides/index.html");
    if (
      !target.startsWith(REPO_ROOT + path.sep) ||
      !fs.existsSync(target) ||
      !fs.statSync(target).isFile()
    ) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": mimeMap[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fs.createReadStream(target).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const guideUrl = `http://127.0.0.1:${port}/guides/index.html`;

  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "snstr-guides-qa-"));
  const child = spawn(
    ARDIA_BIN,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(tmpProfile, "profile")}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let ws = null;
  try {
    const devtoolsWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(
        () => reject(new Error(`Ardia DevTools timeout: ${stderrBuf.slice(0, 400)}`)),
        12000,
      );
      child.stderr.on("data", (chunk) => {
        stderrBuf += chunk.toString();
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Ardia exited early with code ${code}`));
      });
    });

    ws = new WebSocket(devtoolsWsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    const cdp = new CdpSession(ws);
    const { targetId } = await cdp.send(
      "Target.createTarget",
      { url: "about:blank" },
      false,
    );
    const { sessionId } = await cdp.send(
      "Target.attachToTarget",
      { targetId, flatten: true },
      false,
    );
    cdp.sessionId = sessionId;

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Network.enable");

    const consoleErrors = [];
    const pageErrors = [];
    const externalRequests = [];

    cdp.on("Runtime.exceptionThrown", (params) => {
      const detail =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        "Uncaught exception";
      pageErrors.push(detail);
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      if (params.type === "error") {
        const msg = (params.args || [])
          .map((a) => a.value ?? a.description ?? "")
          .join(" ");
        consoleErrors.push(msg);
      }
    });
    cdp.on("Log.entryAdded", (params) => {
      if (params.entry?.level === "error") {
        consoleErrors.push(params.entry.text || "Log error");
      }
    });
    cdp.on("Network.requestWillBeSent", (params) => {
      const reqUrl = params.request?.url || "";
      if (
        reqUrl.startsWith("http://") ||
        reqUrl.startsWith("https://")
      ) {
        if (!reqUrl.startsWith(`http://127.0.0.1:${port}/`)) {
          externalRequests.push(reqUrl);
        }
      }
    });

    async function loadAtViewport(width, height, mobile, targetUrl = guideUrl) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
      await cdp.send("Page.navigate", { url: targetUrl });

      // Wait for playground ready + fonts ready
      const deadline = Date.now() + 12000;
      let ready = false;
      while (Date.now() < deadline) {
        ready = await cdp.eval(`Boolean(window.__SNSTR_PLAYGROUND_READY__)`);
        if (ready) break;
        const loadErr = await cdp.eval(`window.__SNSTR_PLAYGROUND_ERROR__ || ""`);
        if (loadErr) {
          throw new Error(`Playground failed to load (${targetUrl}): ${loadErr}`);
        }
        await sleep(80);
      }
      if (!ready) {
        throw new Error(`Timed out waiting for __SNSTR_PLAYGROUND_READY__ at ${width}x${height} (${targetUrl})`);
      }
      await cdp.eval(`document.fonts.ready.then(() => true)`);
      await sleep(100);
    }

    async function saveShot(filename, fullPage = false) {
      if (!screenshotsDir) return;
      fs.mkdirSync(screenshotsDir, { recursive: true });
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: fullPage,
      });
      fs.writeFileSync(path.join(screenshotsDir, filename), Buffer.from(data, "base64"));
    }

    // ------------------------------------------------------------------
    // 0. Direct file:// offline load check (WITHOUT --allow-file-access-from-files)
    // ------------------------------------------------------------------
    const fileGuideUrl = pathToFileURL(path.join(GUIDES_DIR, "index.html")).href;
    await loadAtViewport(1440, 900, false, fileGuideUrl);
    const fileProtocolCheck = await cdp.eval(`(async () => {
      document.getElementById("btn-sign").click();
      await new Promise((r) => setTimeout(r, 120));
      return {
        protocol: location.protocol,
        ready: Boolean(window.__SNSTR_PLAYGROUND_READY__),
        error: window.__SNSTR_PLAYGROUND_ERROR__ || null,
        statusText: document.getElementById("runtime-label")?.textContent?.trim() || "",
        sigBadge: document.getElementById("out-sig-badge")?.textContent?.trim() || "",
        nip19Badge: document.getElementById("out-nip19-badge")?.textContent?.trim() || "",
        nip44Badge: document.getElementById("out-nip44-badge")?.textContent?.trim() || "",
        eventId: document.getElementById("out-event-id")?.textContent?.trim() || "",
      };
    })()`);

    // ------------------------------------------------------------------
    // 1. Desktop (1440x900) http:// checks + full live playground interaction
    // ------------------------------------------------------------------
    await loadAtViewport(1440, 900, false, guideUrl);

    const desktopLayout = await cdp.eval(`(() => {
      const imgs = Array.from(document.querySelectorAll("img"));
      const brokenImgs = imgs.filter((i) => !i.complete || i.naturalWidth === 0).length;
      const svgs = Array.from(document.querySelectorAll("svg.guide-svg"));
      const svgBoxes = svgs.map((s) => {
        const r = s.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height) };
      });
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        imgCount: imgs.length,
        brokenImgs,
        svgCount: svgs.length,
        svgBoxes,
        nipRows: document.querySelectorAll(".nip-row").length,
        statusText: document.getElementById("runtime-label")?.textContent || "",
      };
    })()`);

    await saveShot("desktop-dark.png", false);

    // Scroll to playground and capture live state
    await cdp.eval(`document.getElementById("playground").scrollIntoView({ behavior: "instant" })`);
    await sleep(80);
    await saveShot("desktop-playground.png", false);

    // Scroll to diagrams and capture SVG visual check
    await cdp.eval(`document.getElementById("diagrams").scrollIntoView({ behavior: "instant" })`);
    await sleep(80);
    await saveShot("desktop-diagrams-top.png", false);

    await cdp.eval(`document.getElementById("diagram-nip17").scrollIntoView({ behavior: "instant" })`);
    await sleep(80);
    await saveShot("desktop-diagrams-nip17.png", false);

    await cdp.eval(`document.getElementById("diagram-nip42").scrollIntoView({ behavior: "instant" })`);
    await sleep(80);
    await saveShot("desktop-diagrams-bottom.png", false);

    await cdp.eval(`window.scrollTo(0, 0)`);
    await sleep(60);

    // Filter interaction check
    const filterCheck = await cdp.eval(`(() => {
      const input = document.getElementById("nip-search");
      input.value = "nip44";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const filteredText = document.getElementById("nip-count").textContent;
      const visibleAfterSearch = Array.from(document.querySelectorAll(".nip-row"))
        .filter((r) => r.style.display !== "none").length;
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const visibleAfterReset = Array.from(document.querySelectorAll(".nip-row"))
        .filter((r) => r.style.display !== "none").length;
      return { filteredText, visibleAfterSearch, visibleAfterReset };
    })()`);

    // Live Playground Click 1: NIP-01 Keygen + Sign + Verify
    const nip01Live = await cdp.eval(`(async () => {
      const beforePub = document.getElementById("out-pubkey").textContent.trim();
      document.getElementById("btn-keygen").click();
      await new Promise((r) => setTimeout(r, 150));
      const afterPub = document.getElementById("out-pubkey").textContent.trim();
      document.getElementById("nip01-content").value = "Ardia live NIP-01 verified note";
      document.getElementById("btn-sign").click();
      await new Promise((r) => setTimeout(r, 150));
      const id = document.getElementById("out-event-id").textContent.trim();
      const sig = document.getElementById("out-event-sig").textContent.trim();
      const badge = document.getElementById("out-sig-badge").textContent.trim();
      const jsonText = document.getElementById("out-event-json").textContent;
      return { beforePub, afterPub, keyRotated: beforePub !== afterPub, id, sig, badge, jsonText };
    })()`);

    // Live Playground Click 2: NIP-19 / NIP-21 Encode & Decode
    const nip19Live = await cdp.eval(`(async () => {
      document.getElementById("tab-nip19").click();
      await new Promise((r) => setTimeout(r, 60));
      document.getElementById("btn-nip19-encode").click();
      await new Promise((r) => setTimeout(r, 80));
      const npub = document.getElementById("out-nip19-npub").textContent.trim();
      const nevent = document.getElementById("out-nip19-nevent").textContent.trim();
      const nprofile = document.getElementById("out-nip19-nprofile").textContent.trim();
      const naddr = document.getElementById("out-nip19-naddr").textContent.trim();
      const uri = document.getElementById("out-nip21-uri").textContent.trim();
      const badge = document.getElementById("out-nip19-badge").textContent.trim();
      // Test manual universal decode with npub
      document.getElementById("nip19-decode-input").value = npub;
      document.getElementById("btn-nip19-decode").click();
      await new Promise((r) => setTimeout(r, 60));
      const decodedManual = JSON.parse(document.getElementById("out-nip19-decoded").textContent);
      return { npub, nevent, nprofile, naddr, uri, badge, decodedManual };
    })()`);

    // Live Playground Click 3: NIP-44 v2 + NIP-17 Gift Wrap
    const nip44Live = await cdp.eval(`(async () => {
      document.getElementById("tab-nip44").click();
      await new Promise((r) => setTimeout(r, 60));
      document.getElementById("btn-nip44-rekey").click();
      await new Promise((r) => setTimeout(r, 150));
      document.getElementById("nip44-plaintext").value = "Ardia live NIP-44 + NIP-17 secret";
      document.getElementById("btn-nip44-run").click();
      await new Promise((r) => setTimeout(r, 180));
      return {
        alicePub: document.getElementById("out-alice-pub").textContent.trim(),
        bobPub: document.getElementById("out-bob-pub").textContent.trim(),
        cipher: document.getElementById("out-nip44-cipher").textContent.trim(),
        plain: document.getElementById("out-nip44-plain").textContent.trim(),
        wrapPub: document.getElementById("out-nip17-wrap-pub").textContent.trim(),
        rumor: document.getElementById("out-nip17-rumor").textContent.trim(),
        badge: document.getElementById("out-nip44-badge").textContent.trim(),
      };
    })()`);

    // Capture desktop light mode after toggling theme
    await cdp.eval(`(() => {
      document.getElementById("tab-nip01").click();
      document.getElementById("theme-toggle").click();
      window.scrollTo(0, 0);
    })()`);
    await sleep(100);
    await saveShot("desktop-light.png", false);

    // ------------------------------------------------------------------
    // 2. Mobile (390x844) checks
    // ------------------------------------------------------------------
    await loadAtViewport(390, 844, true);
    const mobileLayout = await cdp.eval(`(async () => {
      document.getElementById("btn-sign").click();
      await new Promise((r) => setTimeout(r, 140));
      const imgs = Array.from(document.querySelectorAll("img"));
      const brokenImgs = imgs.filter((i) => !i.complete || i.naturalWidth === 0).length;
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        brokenImgs,
        sigBadge: document.getElementById("out-sig-badge").textContent.trim(),
      };
    })()`);
    await saveShot("mobile-dark.png", false);
    await saveShot("mobile-dark-full.png", true);

    return {
      consoleErrors,
      pageErrors,
      externalRequests,
      fileProtocolCheck,
      desktopLayout,
      filterCheck,
      nip01Live,
      nip19Live,
      nip44Live,
      mobileLayout,
    };
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    await Promise.race([exited, sleep(3000)]);
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      await Promise.race([exited, sleep(1000)]);
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpProfile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  );
  const errors = [];

  // 1. Offline assets check
  const assetErrors = checkAssetsAndOffline();
  errors.push(...assetErrors);

  // 1b. Built guide vs evals/scorecard.json commit & metrics parity
  errors.push(...checkScorecardParity());

  // 2. Scrub check
  const scrubErrors = checkScrub();
  errors.push(...scrubErrors);

  // 3. Completeness check
  const compErrors = checkCompleteness(pkg);
  errors.push(...compErrors);

  // 4. Docs TypeScript snippet & 0.x rot verification
  const docsRes = await checkDocsSnippetsAndDocRot(pkg);
  errors.push(...docsRes.errors);

  // 5. Headless Ardia Desktop + Mobile + Live Playground QA
  let browserRes = null;
  if (assetErrors.length === 0) {
    browserRes = await runArdiaBrowserQa({ screenshotsDir: opts.screenshots });

    if (browserRes.consoleErrors.length > 0) {
      errors.push(`Browser console errors: ${browserRes.consoleErrors.join(" | ")}`);
    }
    if (browserRes.pageErrors.length > 0) {
      errors.push(`Browser page errors: ${browserRes.pageErrors.join(" | ")}`);
    }
    if (browserRes.externalRequests.length > 0) {
      errors.push(`Non-offline external requests detected: ${browserRes.externalRequests.join(", ")}`);
    }

    const d = browserRes.desktopLayout;
    if (d.brokenImgs > 0) errors.push(`Desktop broken images: ${d.brokenImgs}`);
    if (d.scrollWidth > d.innerWidth) {
      errors.push(`Desktop horizontal overflow: scrollWidth=${d.scrollWidth} > innerWidth=${d.innerWidth}`);
    }
    if (d.svgCount !== 4 || d.svgBoxes.some((b) => b.w <= 0 || b.h <= 0)) {
      errors.push(`Desktop inline SVG check failed: count=${d.svgCount}, boxes=${JSON.stringify(d.svgBoxes)}`);
    }
    if (d.nipRows !== 23) {
      errors.push(`Desktop NIP matrix row count expected 23, got ${d.nipRows}`);
    }
    if (
      browserRes.filterCheck.visibleAfterSearch < 1 ||
      browserRes.filterCheck.visibleAfterSearch >= 23 ||
      browserRes.filterCheck.visibleAfterReset !== 23
    ) {
      errors.push(`NIP matrix filter interaction failed: ${JSON.stringify(browserRes.filterCheck)}`);
    }

    const hex64 = /^[0-9a-f]{64}$/;
    const hex128 = /^[0-9a-f]{128}$/;

    const fp = browserRes.fileProtocolCheck;
    if (
      !fp ||
      fp.protocol !== "file:" ||
      fp.ready !== true ||
      fp.error ||
      !fp.sigBadge.includes("Verified") ||
      fp.nip19Badge !== "Round-Trip Verified" ||
      fp.nip44Badge !== "NIP-44 + NIP-17 Verified" ||
      !hex64.test(fp.eventId)
    ) {
      errors.push(`Direct file:// offline load check failed: ${JSON.stringify(fp)}`);
    }

    const n01 = browserRes.nip01Live;
    if (
      !n01.keyRotated ||
      !hex64.test(n01.afterPub) ||
      !hex64.test(n01.id) ||
      !hex128.test(n01.sig) ||
      !n01.badge.includes("Verified") ||
      !n01.jsonText.includes("Ardia live NIP-01 verified note")
    ) {
      errors.push(`Playground NIP-01 live crypto check failed: ${JSON.stringify(n01)}`);
    }

    const n19 = browserRes.nip19Live;
    if (
      !n19.npub.startsWith("npub1") ||
      !n19.nevent.startsWith("nevent1") ||
      !n19.nprofile.startsWith("nprofile1") ||
      !n19.naddr.startsWith("naddr1") ||
      !n19.uri.startsWith("nostr:nevent1") ||
      n19.badge !== "Round-Trip Verified" ||
      n19.decodedManual?.decoded?.type !== "npub" ||
      n19.decodedManual?.decoded?.data !== n01.afterPub
    ) {
      errors.push(`Playground NIP-19/21 live codec check failed: ${JSON.stringify(n19)}`);
    }

    const n44 = browserRes.nip44Live;
    if (
      !hex64.test(n44.alicePub) ||
      !hex64.test(n44.bobPub) ||
      n44.cipher.length < 132 ||
      n44.plain !== "Ardia live NIP-44 + NIP-17 secret" ||
      !n44.wrapPub.includes("(ephemeral != Alice)") ||
      !n44.rumor.includes("kind 14") ||
      !n44.rumor.includes("Ardia live NIP-44 + NIP-17 secret") ||
      n44.badge !== "NIP-44 + NIP-17 Verified"
    ) {
      errors.push(`Playground NIP-44/17 live crypto check failed: ${JSON.stringify(n44)}`);
    }

    const m = browserRes.mobileLayout;
    if (m.brokenImgs > 0) errors.push(`Mobile broken images: ${m.brokenImgs}`);
    if (m.scrollWidth > m.innerWidth) {
      errors.push(`Mobile horizontal overflow: scrollWidth=${m.scrollWidth} > innerWidth=${m.innerWidth}`);
    }
    if (!m.sigBadge.includes("Verified")) {
      errors.push(`Mobile live playground sign check failed: ${m.sigBadge}`);
    }
  }

  if (errors.length > 0) {
    console.error("[guides:qa] FAIL:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  console.log("[guides:qa] PASS");
  console.log(
    `  - Offline assets & scrub: 0 external refs, 0 PII/secrets/em-dashes across guides/`,
  );
  console.log(
    `  - Completeness: ${Object.keys(pkg.exports).length} subpath exports, ${NIP_MATRIX.length} NIPs, all linked examples present`,
  );
  console.log(
    `  - Docs & 0.x rot check: ${docsRes.checkedBlocks} guide TS blocks (${docsRes.checkedImports} imported symbols + ${docsRes.checkedMetadataExports} metadata exports verified against dist/), ${docsRes.checkedReadmes} READMEs scanned (0 removed 0.x APIs)`,
  );
  console.log(
    `  - Ardia file:// (offline, no --allow-file-access-from-files): ready=${browserRes.fileProtocolCheck.ready}, NIP-01=${browserRes.fileProtocolCheck.sigBadge}, NIP-19=${browserRes.fileProtocolCheck.nip19Badge}, NIP-44/17=${browserRes.fileProtocolCheck.nip44Badge}`,
  );
  console.log(
    `  - Ardia Desktop (1440x900): 0 console/page errors, 0 external requests, scrollWidth=${browserRes.desktopLayout.scrollWidth}/${browserRes.desktopLayout.innerWidth}, 4/4 inline SVGs, 23 NIPs (filter -> ${browserRes.filterCheck.visibleAfterSearch} -> ${browserRes.filterCheck.visibleAfterReset})`,
  );
  console.log(
    `  - Ardia Live Playground: NIP-01 keygen+sign+verify (${browserRes.nip01Live.id.slice(0, 12)}...), NIP-19/21 (${browserRes.nip19Live.npub.slice(0, 14)}... + nostr:nevent1...), NIP-44 v2 (${browserRes.nip44Live.cipher.length} chars) + NIP-17 kind 1059 unwrap OK`,
  );
  console.log(
    `  - Ardia Mobile (390x844): 0 console/page errors, scrollWidth=${browserRes.mobileLayout.scrollWidth}/${browserRes.mobileLayout.innerWidth}, live sign=${browserRes.mobileLayout.sigBadge}`,
  );
  if (opts.screenshots) {
    console.log(`  - Screenshots written to: ${opts.screenshots}`);
  }
}

main().catch((err) => {
  console.error("[guides:qa] FATAL:", err);
  process.exit(1);
});
