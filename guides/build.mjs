#!/usr/bin/env node
/**
 * Builds all SNSTR 1.0 guide outputs from the single source of truth under `guides/src/`:
 *  1. `guides/assets/snstr.bundle.mjs` (standalone browser ESM) + inlined browser IIFE for `file://` & `http://`
 *  2. `guides/index.html` (100% self-contained offline interactive web guide + live playground + inline SVG diagrams)
 *  3. `guides/GUIDE.md` (human-readable Markdown developer guide)
 *  4. `guides/llms.txt` (compact canonical v1.0.0 LLM reference)
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SUBPATH_DOCS } from "./src/data.mjs";
import { renderGuideMarkdown, renderLlmsTxt } from "./src/markdown.mjs";
import { renderHtml } from "./src/template.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const GUIDES_DIR = __dirname;
const ASSETS_DIR = path.join(GUIDES_DIR, "assets");

function main() {
  const distIndex = path.join(REPO_ROOT, "dist", "index.js");
  if (!fs.existsSync(distIndex)) {
    console.error("[guides:build] dist/index.js not found. Run `npm run build` first.");
    process.exit(1);
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  );
  const scorecardPath = path.join(REPO_ROOT, "evals", "scorecard.json");
  const scorecard = fs.existsSync(scorecardPath)
    ? JSON.parse(fs.readFileSync(scorecardPath, "utf8"))
    : null;
  const evalManifestPath = path.join(REPO_ROOT, "evals", "manifest.json");
  const evalManifest = fs.existsSync(evalManifestPath)
    ? JSON.parse(fs.readFileSync(evalManifestPath, "utf8"))
    : null;
  const vectors = JSON.parse(
    fs.readFileSync(path.join(GUIDES_DIR, "fixtures", "vectors.json"), "utf8"),
  );
  const stylesCss = fs.readFileSync(
    path.join(GUIDES_DIR, "src", "styles.css"),
    "utf8",
  );

  // Verify every package.json export has metadata in SUBPATH_DOCS
  const exportKeys = Object.keys(pkg.exports);
  const undocumented = exportKeys.filter((k) => !(k in SUBPATH_DOCS));
  if (undocumented.length > 0) {
    console.error(
      `[guides:build] Missing SUBPATH_DOCS metadata for package.json exports: ${undocumented.join(", ")}`,
    );
    process.exit(1);
  }

  // 1a. Bundle standalone pure browser ESM from dist/index.js via bun build
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const entryPath = path.join(GUIDES_DIR, "src", "playground-entry.mjs");
  const bundleOut = path.join(ASSETS_DIR, "snstr.bundle.mjs");
  execFileSync(
    "bun",
    [
      "build",
      entryPath,
      "--outfile",
      bundleOut,
      "--target=browser",
      "--format=esm",
      "--minify",
    ],
    { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );

  // 1b. Bundle classic browser IIFE for inline offline execution on both file:// and http://
  const iifeEntryPath = path.join(GUIDES_DIR, "src", "playground-iife-entry.mjs");
  const inlineBundleJs = execFileSync(
    "bun",
    [
      "build",
      iifeEntryPath,
      "--target=browser",
      "--format=iife",
      "--minify",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
  if (!inlineBundleJs || /["']node:[a-z0-9/_-]+["']/.test(inlineBundleJs)) {
    console.error("[guides:build] Invalid or Node-dependent inline IIFE bundle.");
    process.exit(1);
  }

  // 2. Render index.html, GUIDE.md, and llms.txt
  const html = renderHtml({
    pkg,
    scorecard,
    evalManifest,
    vectors,
    stylesCss,
    inlineBundleJs,
  });
  const guideMd = renderGuideMarkdown({ pkg, scorecard });
  const llmsTxt = renderLlmsTxt({ pkg, scorecard });

  fs.writeFileSync(path.join(GUIDES_DIR, "index.html"), html, "utf8");
  fs.writeFileSync(path.join(GUIDES_DIR, "GUIDE.md"), guideMd, "utf8");
  fs.writeFileSync(path.join(GUIDES_DIR, "llms.txt"), llmsTxt, "utf8");

  const bundleKb = (fs.statSync(bundleOut).size / 1024).toFixed(1);
  const htmlKb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
  const mdKb = (Buffer.byteLength(guideMd, "utf8") / 1024).toFixed(1);
  const llmsKb = (Buffer.byteLength(llmsTxt, "utf8") / 1024).toFixed(1);

  console.log(
    `[guides:build] OK (v${pkg.version}, ${exportKeys.length} subpaths, bundle=${bundleKb}KB, index.html=${htmlKb}KB, GUIDE.md=${mdKb}KB, llms.txt=${llmsKb}KB)`,
  );
}

main();
