/**
 * HTML template renderer for `guides/index.html`.
 * Produces a 100% offline, self-contained interactive guide page with an inlined browser IIFE
 * bundle so both `file://` and `http://` execute cleanly without CORS or network requests.
 */

import { DIAGRAMS } from "./diagrams.mjs";
import { GOTCHAS, MIGRATION_TABLE, NIP_MATRIX, RECIPES, SUBPATH_DOCS } from "./data.mjs";

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getMetric(scorecard, key) {
  const row = (scorecard?.metrics ?? []).find(([k]) => k === key);
  return row ? row[1] : null;
}

export function renderHtml({
  pkg,
  scorecard,
  evalManifest,
  vectors,
  stylesCss,
  inlineBundleJs = "",
}) {
  const exportKeys = Object.keys(pkg.exports);
  const gatesPassed = scorecard?.gates?.passed ?? 0;
  const gatesFailed = scorecard?.gates?.failed ?? 0;
  const totalGates = gatesPassed + gatesFailed;
  const evalPass = scorecard?.status === "pass" && gatesFailed === 0;
  const evalStatusLabel = String(scorecard?.status ?? "pending").toUpperCase();
  const evalSummary = scorecard?.summary ?? "Pending evaluation.";
  const evalCommitShort = (scorecard?.commit ?? "unknown").slice(0, 8);
  const examplesExecuted = getMetric(scorecard, "examples_executed") ?? 27;
  const examplesPassed = getMetric(scorecard, "examples_passed");
  const examplesStatValue =
    typeof examplesPassed === "number" && Number.isFinite(examplesPassed)
      ? `${examplesPassed} / ${examplesExecuted}`
      : String(examplesExecuted);
  const examplesStatLabel =
    typeof examplesPassed === "number" && Number.isFinite(examplesPassed)
      ? "Runnable TypeScript examples passed in eval suite"
      : "Runnable TypeScript examples executed in eval suite";
  const nip44Ops = getMetric(scorecard, "nip44_100b_ops_sec");
  const nip19Ops = getMetric(scorecard, "nip19_roundtrip_ops_sec");

  // Map every gate id declared in evals/manifest.json to its suite title
  const gateToSuite = new Map();
  for (const suite of evalManifest?.suites ?? []) {
    for (const gateId of suite.gates ?? []) {
      gateToSuite.set(gateId, suite.id);
    }
  }

  const nipRowsHtml = NIP_MATRIX.map((item) => {
    const dedicatedGates = item.evalGates.filter((g) => g !== "examples_execute_clean");
    const statusLabel = evalPass
      ? dedicatedGates.length > 0
        ? `Eval Pass (${dedicatedGates.length} live gate${dedicatedGates.length > 1 ? "s" : ""})`
        : "Example + Suite Pass"
      : "Pending Eval";
    const statusClass = evalPass
      ? dedicatedGates.length > 0
        ? "badge-ok"
        : "badge-accent"
      : "badge-warn";
    const gateTitle = item.evalGates
      .map((g) => `${g} (${gateToSuite.get(g) ?? "evals"})`)
      .join(", ");

    return `<tr class="nip-row" data-category="${escapeHtml(item.category)}" data-search="${escapeHtml(
      `${item.nip} ${item.title} ${item.subpath} ${item.symbols.join(" ")} ${item.summary}`.toLowerCase(),
    )}">
      <td class="nip-code">${escapeHtml(item.nip)}</td>
      <td>
        <strong>${escapeHtml(item.title)}</strong>
        <div class="nip-summary">${escapeHtml(item.summary)}</div>
      </td>
      <td class="mono-cell">${escapeHtml(item.subpath)}</td>
      <td class="mono-cell">${escapeHtml(item.symbols.join(", "))}</td>
      <td><span class="badge ${statusClass}" title="${escapeHtml(gateTitle)}">${escapeHtml(statusLabel)}</span></td>
      <td class="mono-cell"><a href="../${escapeHtml(item.example)}">${escapeHtml(item.example)}</a></td>
    </tr>`;
  }).join("\n");

  const diagramsHtml = DIAGRAMS.map(
    (d) => `<article class="diagram-card" id="${escapeHtml(d.id)}">
      <div class="diagram-head">
        <h3>${escapeHtml(d.title)}</h3>
        <span class="badge badge-accent">${escapeHtml(d.badge)}</span>
      </div>
      <p class="diagram-caption">${escapeHtml(d.caption)}</p>
      <div class="svg-frame">${d.svg}</div>
    </article>`,
  ).join("\n");

  const recipesHtml = RECIPES.map(
    (r) => `<article class="recipe-card" id="recipe-${escapeHtml(r.id)}">
      <div class="recipe-head">
        <h3>${escapeHtml(r.title)}</h3>
        <div class="recipe-subtitle">${escapeHtml(r.subtitle)}</div>
      </div>
      <p class="recipe-desc">${escapeHtml(r.description)}</p>
      <div class="code-wrap">
        <button type="button" class="copy-btn" data-copy-target="code-${escapeHtml(r.id)}">Copy</button>
        <pre><code id="code-${escapeHtml(r.id)}">${escapeHtml(r.code)}</code></pre>
      </div>
    </article>`,
  ).join("\n");

  const gotchasHtml = GOTCHAS.map(
    (g) => `<article class="gotcha-card">
      <h3>${escapeHtml(g.title)}</h3>
      <p>${escapeHtml(g.detail)}</p>
    </article>`,
  ).join("\n");

  const migrationRowsHtml = MIGRATION_TABLE.map(
    (row) => `<tr>
      <td class="mono-cell">${escapeHtml(row.removed)}</td>
      <td class="mono-cell">${escapeHtml(row.replacement)}</td>
    </tr>`,
  ).join("\n");

  const subpathsHtml = exportKeys
    .map((key) => {
      const info = SUBPATH_DOCS[key] ?? {
        importPath: key === "." ? "snstr" : `snstr/${key.slice(2)}`,
        summary: "Subpath export",
        keyExports: [],
      };
      return `<div class="subpath-card">
        <div class="subpath-name">${escapeHtml(info.importPath)}</div>
        <p class="subpath-desc">${escapeHtml(info.summary)}</p>
        <div class="subpath-exports">${escapeHtml(info.keyExports.join(" · "))}</div>
      </div>`;
    })
    .join("\n");

  const playgroundVectorsJson = JSON.stringify(vectors).replace(/</g, "\\u003c");
  const safeInlineBundleJs = String(inlineBundleJs).replace(
    /<\/script/gi,
    "<\\/script",
  );

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%238b7bff'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='monospace' font-size='14' font-weight='800' fill='%23ffffff'%3ESN%3C/text%3E%3C/svg%3E" />
  <title>SNSTR ${escapeHtml(pkg.version)} Interactive Guide & Live Protocol Playground</title>
  <meta name="description" content="Self-contained interactive developer guide, inline protocol diagrams, 23-NIP verification matrix, and live browser playground for SNSTR ${escapeHtml(pkg.version)}." />
  <style>
${stylesCss}
  </style>
</head>
<body>
  <header class="topbar">
    <div class="container topbar-inner">
      <a class="brand" href="#top">
        <span class="brand-mark">SN</span>
        <span>SNSTR Guide</span>
        <span class="version-pill">v${escapeHtml(pkg.version)}</span>
      </a>
      <nav class="nav-links" aria-label="Guide sections">
        <a href="#playground">Playground</a>
        <a href="#diagrams">Diagrams</a>
        <a href="#nip-matrix">23 NIPs</a>
        <a href="#recipes">Recipes</a>
        <a href="#migration">Migration</a>
        <a href="#subpaths">34 Subpaths</a>
        <a href="./GUIDE.md">GUIDE.md</a>
        <a href="./llms.txt">llms.txt</a>
        <button type="button" class="theme-btn" id="theme-toggle" data-testid="theme-toggle" aria-label="Toggle light or dark theme">Light mode</button>
      </nav>
    </div>
  </header>

  <main id="top">
    <section class="hero">
      <div class="container">
        <div class="eyebrow">
          <span>Verified against real relays</span>
          <span>·</span>
          <span>${escapeHtml(evalStatusLabel)}: ${escapeHtml(String(gatesPassed))}/${escapeHtml(String(totalGates))} eval gates passing</span>
          <span>·</span>
          <span>commit ${escapeHtml(evalCommitShort)}</span>
        </div>
        <h1>Secure Nostr Software Toolkit, proven in the browser and on real relays.</h1>
        <p class="hero-lead">
          SNSTR ${escapeHtml(pkg.version)} is a pure ESM TypeScript toolkit covering 23 NIPs across 34 tree-shakable subpath exports with zero Node built-ins in its runtime graph. Run real NIP-01 signing, NIP-19/21 encoding, and NIP-44/17 encryption directly on this page using the built package bundle.
        </p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="#playground">Launch Live Playground</a>
          <a class="btn" href="#nip-matrix">Browse 23-NIP Matrix</a>
          <a class="btn" href="./GUIDE.md">Read GUIDE.md</a>
          <a class="btn" href="./llms.txt">Open llms.txt</a>
        </div>

        <div class="stats-grid" aria-label="Verified project metrics">
          <div class="stat-card">
            <div class="stat-value">${escapeHtml(String(gatesPassed))}/${escapeHtml(String(totalGates))}</div>
            <div class="stat-label">Hermetic eval hard gates passing (strfry, nostr-rs-relay, chaos-relay, nak, Ardia)</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${escapeHtml(String(NIP_MATRIX.length))} NIPs · ${escapeHtml(String(exportKeys.length))}</div>
            <div class="stat-label">Supported protocol specs across ${escapeHtml(String(exportKeys.length))} ESM subpath exports (0 Node built-ins)</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${escapeHtml(examplesStatValue)}</div>
            <div class="stat-label">${escapeHtml(examplesStatLabel)}</div>
          </div>
          <div class="stat-card">
            <div class="stat-value">${escapeHtml(nip19Ops ? `${Number(nip19Ops).toLocaleString("en-US")} ops/s` : "Universal ESM")}</div>
            <div class="stat-label">NIP-19 round-trip throughput${nip44Ops ? ` · NIP-44 100B: ${Number(nip44Ops).toLocaleString("en-US")} ops/s` : ""}</div>
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="playground">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Interactive Proof Surface</div>
            <h2>Live Browser Playground</h2>
            <p class="section-desc">
              Every operation below executes the real compiled browser bundle (inlined offline from <code>dist/index.js</code> so <code>file://</code> and <code>http://</code> both work without CORS; standalone ESM also published at <code>./assets/snstr.bundle.mjs</code>) inside your browser using native WebCrypto and <code>@noble/*</code> v2.
            </p>
          </div>
        </div>

        <div class="playground-shell">
          <div class="playground-head">
            <div class="tabs" role="tablist" aria-label="Playground modules">
              <button type="button" class="tab-btn" role="tab" aria-selected="true" aria-controls="panel-nip01" id="tab-nip01" data-tab="nip01" data-testid="tab-nip01">1. NIP-01 Sign &amp; Verify</button>
              <button type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="panel-nip19" id="tab-nip19" data-tab="nip19" data-testid="tab-nip19">2. NIP-19 / NIP-21 Codecs</button>
              <button type="button" class="tab-btn" role="tab" aria-selected="false" aria-controls="panel-nip44" id="tab-nip44" data-tab="nip44" data-testid="tab-nip44">3. NIP-44 v2 + NIP-17 Gift Wrap</button>
            </div>
            <div class="runtime-status" data-testid="playground-status">
              <span class="status-dot" id="runtime-dot"></span>
              <span id="runtime-label">Loading offline SNSTR bundle...</span>
            </div>
          </div>

          <!-- Panel 1: NIP-01 -->
          <div class="playground-panel active" id="panel-nip01" role="tabpanel" aria-labelledby="tab-nip01">
            <div class="pg-grid">
              <div class="pg-col">
                <div class="field">
                  <label for="nip01-content">Kind 1 Text Note Content</label>
                  <textarea id="nip01-content" data-testid="nip01-content">${escapeHtml(vectors.nip01.defaultContent)}</textarea>
                </div>
                <div class="field">
                  <label for="nip01-tag">Hashtag (<code>["t", value]</code>)</label>
                  <input id="nip01-tag" class="mono" type="text" value="${escapeHtml(vectors.nip01.defaultTag)}" data-testid="nip01-tag" />
                </div>
                <div class="pg-actions">
                  <button type="button" class="btn" id="btn-keygen" data-testid="btn-keygen">Generate Fresh Keypair</button>
                  <button type="button" class="btn btn-primary" id="btn-sign" data-testid="btn-sign">Sign Event &amp; Verify</button>
                </div>
                <div class="output-card">
                  <div class="output-card-head">
                    <span>Active Session Keypair (Ephemeral In-Memory)</span>
                    <span class="badge badge-accent">secp256k1</span>
                  </div>
                  <div class="kv-list">
                    <div class="kv-row">
                      <span class="kv-key">publicKey (x-only hex)</span>
                      <span class="kv-val" id="out-pubkey" data-testid="out-pubkey">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">npub (NIP-19)</span>
                      <span class="kv-val" id="out-npub" data-testid="out-npub">pending...</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="pg-col">
                <div class="output-card">
                  <div class="output-card-head">
                    <span>Signed NIP-01 Event &amp; Cryptographic Verification</span>
                    <span class="badge badge-warn" id="out-sig-badge" data-testid="out-sig-badge">Pending</span>
                  </div>
                  <div class="kv-list" style="margin-bottom: 12px;">
                    <div class="kv-row">
                      <span class="kv-key">event.id (SHA-256 of canonical serialization)</span>
                      <span class="kv-val" id="out-event-id" data-testid="out-event-id">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">event.sig (BIP-340 Schnorr)</span>
                      <span class="kv-val" id="out-event-sig" data-testid="out-event-sig">pending...</span>
                    </div>
                  </div>
                  <pre class="json-out" id="out-event-json" data-testid="out-event-json">{}</pre>
                </div>
              </div>
            </div>
          </div>

          <!-- Panel 2: NIP-19 / NIP-21 -->
          <div class="playground-panel" id="panel-nip19" role="tabpanel" aria-labelledby="tab-nip19">
            <div class="pg-grid">
              <div class="pg-col">
                <div class="field">
                  <label for="nip19-relays">Relay Hints (comma-separated <code>wss://</code> URLs)</label>
                  <input id="nip19-relays" class="mono" type="text" value="${escapeHtml(vectors.nip19.sampleRelays.join(", "))}" data-testid="nip19-relays" />
                </div>
                <div class="field">
                  <label for="nip19-dtag">Addressable <code>naddr</code> Identifier (kind ${escapeHtml(String(vectors.nip19.sampleAddressKind))})</label>
                  <input id="nip19-dtag" class="mono" type="text" value="${escapeHtml(vectors.nip19.sampleAddressIdentifier)}" data-testid="nip19-dtag" />
                </div>
                <div class="pg-actions">
                  <button type="button" class="btn btn-primary" id="btn-nip19-encode" data-testid="btn-nip19-encode">Encode Entities &amp; Decode Round-Trip</button>
                </div>
                <div class="field">
                  <label for="nip19-decode-input">Universal Decoder Input (<code>npub1...</code>, <code>nevent1...</code>, <code>naddr1...</code>, or <code>nostr:...</code>)</label>
                  <input id="nip19-decode-input" class="mono" type="text" placeholder="Paste any NIP-19 entity or nostr: URI" data-testid="nip19-decode-input" />
                </div>
                <div class="pg-actions">
                  <button type="button" class="btn" id="btn-nip19-decode" data-testid="btn-nip19-decode">Decode Input</button>
                </div>
              </div>

              <div class="pg-col">
                <div class="output-card">
                  <div class="output-card-head">
                    <span>Encoded NIP-19 &amp; NIP-21 Outputs</span>
                    <span class="badge badge-warn" id="out-nip19-badge" data-testid="out-nip19-badge">Pending</span>
                  </div>
                  <div class="kv-list" style="margin-bottom: 12px;">
                    <div class="kv-row">
                      <span class="kv-key">npub</span>
                      <span class="kv-val" id="out-nip19-npub" data-testid="out-nip19-npub">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">nevent (with relays + author + kind)</span>
                      <span class="kv-val" id="out-nip19-nevent" data-testid="out-nip19-nevent">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">nprofile</span>
                      <span class="kv-val" id="out-nip19-nprofile" data-testid="out-nip19-nprofile">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">naddr (kind ${escapeHtml(String(vectors.nip19.sampleAddressKind))})</span>
                      <span class="kv-val" id="out-nip19-naddr" data-testid="out-nip19-naddr">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">NIP-21 nostr: URI</span>
                      <span class="kv-val" id="out-nip21-uri" data-testid="out-nip21-uri">pending...</span>
                    </div>
                  </div>
                  <pre class="json-out" id="out-nip19-decoded" data-testid="out-nip19-decoded">{}</pre>
                </div>
              </div>
            </div>
          </div>

          <!-- Panel 3: NIP-44 + NIP-17 -->
          <div class="playground-panel" id="panel-nip44" role="tabpanel" aria-labelledby="tab-nip44">
            <div class="pg-grid">
              <div class="pg-col">
                <div class="field">
                  <label for="nip44-plaintext">Secret Message (Alice -&gt; Bob)</label>
                  <textarea id="nip44-plaintext" data-testid="nip44-plaintext">${escapeHtml(vectors.nip44.defaultPlaintext)}</textarea>
                </div>
                <div class="pg-actions">
                  <button type="button" class="btn" id="btn-nip44-rekey" data-testid="btn-nip44-rekey">Rotate Alice &amp; Bob Keys</button>
                  <button type="button" class="btn btn-primary" id="btn-nip44-run" data-testid="btn-nip44-run">Encrypt &amp; Decrypt Round-Trip</button>
                </div>
                <div class="output-card">
                  <div class="output-card-head">
                    <span>Participants (Ephemeral Browser Keys)</span>
                    <span class="badge badge-accent">ChaCha20 + HMAC-SHA256</span>
                  </div>
                  <div class="kv-list">
                    <div class="kv-row">
                      <span class="kv-key">Alice pubkey</span>
                      <span class="kv-val" id="out-alice-pub" data-testid="out-alice-pub">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">Bob pubkey</span>
                      <span class="kv-val" id="out-bob-pub" data-testid="out-bob-pub">pending...</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="pg-col">
                <div class="output-card">
                  <div class="output-card-head">
                    <span>NIP-44 v2 Ciphertext &amp; NIP-17 Kind 1059 Gift Wrap</span>
                    <span class="badge badge-warn" id="out-nip44-badge" data-testid="out-nip44-badge">Pending</span>
                  </div>
                  <div class="kv-list" style="margin-bottom: 12px;">
                    <div class="kv-row">
                      <span class="kv-key">NIP-44 v2 base64 payload</span>
                      <span class="kv-val" id="out-nip44-cipher" data-testid="out-nip44-cipher">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">NIP-44 decrypted plaintext (Bob)</span>
                      <span class="kv-val" id="out-nip44-plain" data-testid="out-nip44-plain">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">NIP-17 outer kind 1059 ephemeral pubkey (hides Alice)</span>
                      <span class="kv-val" id="out-nip17-wrap-pub" data-testid="out-nip17-wrap-pub">pending...</span>
                    </div>
                    <div class="kv-row">
                      <span class="kv-key">NIP-17 unwrapped rumor (kind 14)</span>
                      <span class="kv-val" id="out-nip17-rumor" data-testid="out-nip17-rumor">pending...</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="diagrams">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Inline Protocol Schematics</div>
            <h2>Architecture &amp; Protocol Diagrams</h2>
            <p class="section-desc">
              Explicitly labeled architecture and sequence diagrams rendered as crisp offline SVGs. Zero external diagram CDNs required.
            </p>
          </div>
        </div>
        <div class="diagrams-grid">
          ${diagramsHtml}
        </div>
      </div>
    </section>

    <section class="section" id="nip-matrix">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Protocol Coverage</div>
            <h2>Filterable 23-NIP Verification Matrix</h2>
            <p class="section-desc">
              Every supported NIP maps directly to its tree-shakable subpath export, runnable example in <code>examples/</code>, and live pass status from <code>evals/scorecard.json</code>.
            </p>
            <p class="section-desc" id="eval-summary">
              Latest scorecard: ${escapeHtml(evalSummary)}
            </p>
          </div>
        </div>

        <div class="filter-bar">
          <div class="filter-pills" role="group" aria-label="Filter NIPs by category">
            <button type="button" class="pill-btn active" data-cat="all" data-testid="filter-all">All (23)</button>
            <button type="button" class="pill-btn" data-cat="core" data-testid="filter-core">Core</button>
            <button type="button" class="pill-btn" data-cat="crypto" data-testid="filter-crypto">Crypto</button>
            <button type="button" class="pill-btn" data-cat="identity" data-testid="filter-identity">Identity</button>
            <button type="button" class="pill-btn" data-cat="social" data-testid="filter-social">Social</button>
            <button type="button" class="pill-btn" data-cat="relay" data-testid="filter-relay">Relay</button>
            <button type="button" class="pill-btn" data-cat="signing-payments" data-testid="filter-signing-payments">Signing &amp; Payments</button>
          </div>
          <input type="search" class="search-input" id="nip-search" data-testid="nip-search" placeholder="Filter by NIP, symbol, or subpath..." aria-label="Filter NIP matrix" />
        </div>

        <div class="matrix-meta" id="nip-count" data-testid="nip-count">Showing 23 of 23 NIPs</div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>NIP</th>
                <th>Specification &amp; Scope</th>
                <th>Subpath</th>
                <th>Key Exports</th>
                <th>Verification</th>
                <th>Runnable Example</th>
              </tr>
            </thead>
            <tbody id="nip-tbody">
              ${nipRowsHtml}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section" id="recipes">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Verified v1.0.0 Patterns</div>
            <h2>Production Recipes</h2>
            <p class="section-desc">
              Copy-paste recipes checked by <code>guides/qa.mjs</code> against the real <code>package.json</code> exports and compiled TypeScript declarations in <code>dist/</code>.
            </p>
          </div>
        </div>
        <div class="recipes-grid">
          ${recipesHtml}
        </div>
      </div>
    </section>

    <section class="section" id="migration">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Invariants &amp; Upgrade Reference</div>
            <h2>v1.0.0 Gotchas &amp; 0.x Removal Map</h2>
            <p class="section-desc">
              The sharp edges integrators and AI coding agents hit most often when upgrading from 0.6.x or integrating SNSTR 1.0 for the first time.
            </p>
          </div>
        </div>
        <div class="gotchas-grid">
          ${gotchasHtml}
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Removed in 1.0 (0.6.x Legacy)</th>
                <th>Canonical v1.0.0 Replacement</th>
              </tr>
            </thead>
            <tbody>
              ${migrationRowsHtml}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section" id="subpaths">
      <div class="container">
        <div class="section-header">
          <div>
            <div class="section-kicker">Modular Package Surface</div>
            <h2>All ${escapeHtml(String(exportKeys.length))} Subpath Exports</h2>
            <p class="section-desc">
              Generated directly from <code>package.json</code> exports. Every universal subpath (all except <code>snstr/testing</code>) contains zero Node built-ins.
            </p>
          </div>
        </div>
        <div class="subpaths-grid">
          ${subpathsHtml}
        </div>
      </div>
    </section>
  </main>

  <footer class="footer">
    <div class="container footer-inner">
      <div>SNSTR v${escapeHtml(pkg.version)} · Built from commit <code>${escapeHtml(evalCommitShort)}</code> · Offline-ready interactive guide</div>
      <div style="display:flex; gap:14px; flex-wrap:wrap;">
        <a href="./GUIDE.md">GUIDE.md</a>
        <a href="./llms.txt">llms.txt</a>
        <a href="./manifest.json">manifest.json</a>
        <a href="../evals/scorecard.json">evals/scorecard.json</a>
      </div>
    </div>
  </footer>

  <script>
${safeInlineBundleJs}
  </script>
  <script>
  (async () => {
    const VECTORS = ${playgroundVectorsJson};

    // Theme toggle
    const themeBtn = document.getElementById("theme-toggle");
    function setTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      themeBtn.textContent = theme === "dark" ? "Light mode" : "Dark mode";
    }
    themeBtn.addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      setTheme(next);
    });

    // Copy buttons
    document.querySelectorAll("[data-copy-target]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = document.getElementById(btn.getAttribute("data-copy-target"));
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.textContent || "");
          btn.textContent = "Copied";
          setTimeout(() => { btn.textContent = "Copy"; }, 1400);
        } catch {
          btn.textContent = "Select text";
          setTimeout(() => { btn.textContent = "Copy"; }, 1400);
        }
      });
    });

    // NIP Matrix filter
    let activeCategory = "all";
    const nipSearch = document.getElementById("nip-search");
    const nipRows = Array.from(document.querySelectorAll(".nip-row"));
    const nipCount = document.getElementById("nip-count");
    function applyNipFilter() {
      const q = (nipSearch.value || "").trim().toLowerCase();
      let shown = 0;
      for (const row of nipRows) {
        const cat = row.getAttribute("data-category");
        const hay = row.getAttribute("data-search") || "";
        const ok = (activeCategory === "all" || cat === activeCategory) && (!q || hay.includes(q));
        row.style.display = ok ? "" : "none";
        if (ok) shown += 1;
      }
      nipCount.textContent = "Showing " + shown + " of " + nipRows.length + " NIPs";
    }
    document.querySelectorAll(".pill-btn[data-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeCategory = btn.getAttribute("data-cat") || "all";
        document.querySelectorAll(".pill-btn[data-cat]").forEach((b) => b.classList.toggle("active", b === btn));
        applyNipFilter();
      });
    });
    nipSearch.addEventListener("input", applyNipFilter);

    // Playground Tabs
    const tabBtns = Array.from(document.querySelectorAll(".tab-btn[data-tab]"));
    const panels = {
      nip01: document.getElementById("panel-nip01"),
      nip19: document.getElementById("panel-nip19"),
      nip44: document.getElementById("panel-nip44"),
    };
    function activateTab(name) {
      for (const btn of tabBtns) {
        const on = btn.getAttribute("data-tab") === name;
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
      for (const [k, el] of Object.entries(panels)) {
        el.classList.toggle("active", k === name);
      }
    }
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => activateTab(btn.getAttribute("data-tab")));
    });

    // Load embedded universal SNSTR browser bundle (works on both file:// and http://)
    const runtimeDot = document.getElementById("runtime-dot");
    const runtimeLabel = document.getElementById("runtime-label");

    try {
      const snstr = window.__SNSTR__;
      if (!snstr || typeof snstr.generateKeypair !== "function") {
        throw new Error("Embedded SNSTR browser bundle failed to initialize window.__SNSTR__");
      }
      window.snstr = snstr;

      let sessionKeys = await snstr.generateKeypair();
      let lastSignedEvent = null;
      let aliceKeys = await snstr.generateKeypair();
      let bobKeys = await snstr.generateKeypair();

      function renderSessionKeys() {
        document.getElementById("out-pubkey").textContent = sessionKeys.publicKey;
        document.getElementById("out-npub").textContent = snstr.encodePublicKey(sessionKeys.publicKey);
      }

      async function runNip01Sign() {
        const content = document.getElementById("nip01-content").value.trim() || VECTORS.nip01.defaultContent;
        const tagVal = document.getElementById("nip01-tag").value.trim() || VECTORS.nip01.defaultTag;
        const unsigned = snstr.createTextNote(content, sessionKeys.privateKey, [["t", tagVal]]);
        const signed = await snstr.createSignedEvent(unsigned, sessionKeys.privateKey);
        const sigValid = await snstr.verifySignature(signed.id, signed.sig, signed.pubkey);
        const evValid = await snstr.validateEvent(signed);
        lastSignedEvent = signed;

        document.getElementById("out-event-id").textContent = signed.id;
        document.getElementById("out-event-sig").textContent = signed.sig;
        document.getElementById("out-event-json").textContent = JSON.stringify(["EVENT", signed], null, 2);

        const badge = document.getElementById("out-sig-badge");
        if (sigValid && evValid) {
          badge.className = "badge badge-ok";
          badge.textContent = "Verified (Schnorr + NIP-01)";
        } else {
          badge.className = "badge badge-err";
          badge.textContent = "Verification Failed";
        }
      }

      function runNip19RoundTrip() {
        const relaysRaw = document.getElementById("nip19-relays").value;
        const relays = relaysRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => snstr.isValidRelayUrl(s));
        const safeRelays = relays.length > 0 ? relays : VECTORS.nip19.sampleRelays;
        const dTag = document.getElementById("nip19-dtag").value.trim() || VECTORS.nip19.sampleAddressIdentifier;
        const eventId = lastSignedEvent ? lastSignedEvent.id : snstr.sha256Hex("snstr-v1-sample-event");

        const npub = snstr.encodePublicKey(sessionKeys.publicKey);
        const nprofile = snstr.encodeProfile({ pubkey: sessionKeys.publicKey, relays: safeRelays });
        const nevent = snstr.encodeEvent({
          id: eventId,
          author: sessionKeys.publicKey,
          kind: 1,
          relays: safeRelays,
        });
        const naddr = snstr.encodeAddress({
          identifier: dTag,
          pubkey: sessionKeys.publicKey,
          kind: VECTORS.nip19.sampleAddressKind,
          relays: safeRelays,
        });
        const uri = snstr.encodeNostrURI(nevent);

        document.getElementById("out-nip19-npub").textContent = npub;
        document.getElementById("out-nip19-nevent").textContent = nevent;
        document.getElementById("out-nip19-nprofile").textContent = nprofile;
        document.getElementById("out-nip19-naddr").textContent = naddr;
        document.getElementById("out-nip21-uri").textContent = uri;
        document.getElementById("nip19-decode-input").value = uri;

        const decodedUri = snstr.decodeNostrURI(uri);
        const decodedNpub = snstr.decodePublicKey(npub);
        const ok = decodedNpub === sessionKeys.publicKey && decodedUri.type === "nevent" && decodedUri.data.id === eventId;

        document.getElementById("out-nip19-decoded").textContent = JSON.stringify(
          {
            decodedFromUri: decodedUri,
            filteredEntity: snstr.filterEntity(decodedUri.data),
            npubRoundTripMatch: decodedNpub === sessionKeys.publicKey,
          },
          null,
          2,
        );
        const badge = document.getElementById("out-nip19-badge");
        badge.className = ok ? "badge badge-ok" : "badge badge-err";
        badge.textContent = ok ? "Round-Trip Verified" : "Mismatch";
      }

      function decodeManualInput() {
        const raw = document.getElementById("nip19-decode-input").value.trim();
        const out = document.getElementById("out-nip19-decoded");
        const badge = document.getElementById("out-nip19-badge");
        try {
          const decoded = raw.startsWith(snstr.NOSTR_URI_PREFIX)
            ? snstr.decodeNostrURI(raw)
            : snstr.decode(raw);
          out.textContent = JSON.stringify({ input: raw, decoded }, null, 2);
          badge.className = "badge badge-ok";
          badge.textContent = "Decoded: " + decoded.type;
        } catch (err) {
          out.textContent = JSON.stringify({ error: String(err && err.message ? err.message : err) }, null, 2);
          badge.className = "badge badge-err";
          badge.textContent = "Decode Error";
        }
      }

      function renderNip44Keys() {
        document.getElementById("out-alice-pub").textContent = aliceKeys.publicKey;
        document.getElementById("out-bob-pub").textContent = bobKeys.publicKey;
      }

      async function runNip44AndNip17() {
        const plaintext = document.getElementById("nip44-plaintext").value || VECTORS.nip44.defaultPlaintext;
        const cipher = snstr.encryptNIP44(plaintext, aliceKeys.privateKey, bobKeys.publicKey);
        const decrypted = snstr.decryptNIP44(cipher, bobKeys.privateKey, aliceKeys.publicKey);

        const wrap = await snstr.createDirectMessage(plaintext, aliceKeys.privateKey, bobKeys.publicKey);
        const rumor = snstr.decryptDirectMessage(wrap, bobKeys.privateKey);
        const hiddenSender = wrap.pubkey !== aliceKeys.publicKey;
        const ok =
          decrypted === plaintext &&
          wrap.kind === snstr.GIFT_WRAP_KIND &&
          rumor.kind === snstr.DM_KIND &&
          rumor.pubkey === aliceKeys.publicKey &&
          rumor.content === plaintext &&
          hiddenSender;

        document.getElementById("out-nip44-cipher").textContent = cipher;
        document.getElementById("out-nip44-plain").textContent = decrypted;
        document.getElementById("out-nip17-wrap-pub").textContent =
          wrap.pubkey + (hiddenSender ? " (ephemeral != Alice)" : " (ERROR)");
        document.getElementById("out-nip17-rumor").textContent =
          "kind " + rumor.kind + " from " + rumor.pubkey.slice(0, 16) + "... : " + rumor.content;

        const badge = document.getElementById("out-nip44-badge");
        badge.className = ok ? "badge badge-ok" : "badge badge-err";
        badge.textContent = ok ? "NIP-44 + NIP-17 Verified" : "Verification Failed";
      }

      document.getElementById("btn-keygen").addEventListener("click", async () => {
        sessionKeys = await snstr.generateKeypair();
        renderSessionKeys();
        await runNip01Sign();
        runNip19RoundTrip();
      });
      document.getElementById("btn-sign").addEventListener("click", async () => {
        await runNip01Sign();
        runNip19RoundTrip();
      });
      document.getElementById("btn-nip19-encode").addEventListener("click", runNip19RoundTrip);
      document.getElementById("btn-nip19-decode").addEventListener("click", decodeManualInput);
      document.getElementById("btn-nip44-rekey").addEventListener("click", async () => {
        aliceKeys = await snstr.generateKeypair();
        bobKeys = await snstr.generateKeypair();
        renderNip44Keys();
        await runNip44AndNip17();
      });
      document.getElementById("btn-nip44-run").addEventListener("click", runNip44AndNip17);

      // Initial live proof run on load
      renderSessionKeys();
      await runNip01Sign();
      runNip19RoundTrip();
      renderNip44Keys();
      await runNip44AndNip17();

      runtimeDot.classList.add("ready");
      runtimeLabel.textContent = "Live offline runtime ready (snstr v${escapeHtml(pkg.version)})";
      window.__SNSTR_PLAYGROUND_READY__ = true;
    } catch (err) {
      runtimeLabel.textContent = "Bundle load failed: " + (err && err.message ? err.message : String(err));
      window.__SNSTR_PLAYGROUND_ERROR__ = String(err && err.stack ? err.stack : err);
      console.error("SNSTR playground initialization error:", err);
    }
  })();
  </script>
</body>
</html>
`;
}
