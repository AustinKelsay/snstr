/**
 * Markdown (`guides/GUIDE.md`) and LLM context (`guides/llms.txt`) renderers
 * generated from the single source of truth in `guides/src/data.mjs`.
 */

import { GOTCHAS, MIGRATION_TABLE, NIP_MATRIX, RECIPES, SUBPATH_DOCS } from "./data.mjs";

export function renderGuideMarkdown({ pkg, scorecard }) {
  const exportKeys = Object.keys(pkg.exports);
  const gatesPassed = scorecard?.gates?.passed ?? 0;
  const gatesFailed = scorecard?.gates?.failed ?? 0;
  const totalGates = gatesPassed + gatesFailed;
  const evalPass = scorecard?.status === "pass" && gatesFailed === 0;
  const evalStatusLabel = String(scorecard?.status ?? "pending").toUpperCase();
  const evalSummary = scorecard?.summary ?? "Pending evaluation.";
  const evalCommit = (scorecard?.commit ?? "unknown").slice(0, 8);

  const nipTable = NIP_MATRIX.map((item) => {
    const dedicated = item.evalGates.filter((g) => g !== "examples_execute_clean");
    const status = evalPass
      ? dedicated.length > 0
        ? `PASS (${dedicated.join(", ")})`
        : "PASS (example + suite)"
      : "pending";
    return `| ${item.nip} | ${item.title} | \`${item.subpath}\` | [\`${item.example}\`](../${item.example}) | ${status} |`;
  }).join("\n");

  const recipesMd = RECIPES.map(
    (r) => `### ${r.title}

${r.description}

\`\`\`ts
${r.code}
\`\`\``,
  ).join("\n\n");

  const gotchasMd = GOTCHAS.map((g) => `- **${g.title}:** ${g.detail}`).join("\n");

  const migrationMd = MIGRATION_TABLE.map(
    (row) => `| \`${row.removed}\` | \`${row.replacement}\` |`,
  ).join("\n");

  const subpathsMd = exportKeys
    .map((key) => {
      const info = SUBPATH_DOCS[key] ?? {
        importPath: key === "." ? "snstr" : `snstr/${key.slice(2)}`,
        summary: "Subpath export",
        keyExports: [],
      };
      return `| \`${info.importPath}\` | ${info.summary} | \`${info.keyExports.join("`, `")}\` |`;
    })
    .join("\n");

  return `# SNSTR v${pkg.version} Developer Guide

> Interactive HTML guide with live browser playground: [\`guides/index.html\`](./index.html)
> Compact LLM / agent reference: [\`guides/llms.txt\`](./llms.txt)
> Latest eval scorecard: [\`evals/scorecard.json\`](../evals/scorecard.json) (${evalStatusLabel}: ${gatesPassed}/${totalGates} hard gates passing at commit \`${evalCommit}\`)
> Eval summary: ${evalSummary}

SNSTR ${pkg.version} is a pure ESM (\`"type": "module"\`, \`"sideEffects": false\`) TypeScript toolkit for the Nostr protocol covering **${NIP_MATRIX.length} NIPs** across **${exportKeys.length} subpath exports**. Every universal runtime module contains **zero Node built-ins** and runs identically in Node 22+, Bun, Deno, modern browsers, React Native, and Edge runtimes.

## Architecture Mental Model

\`\`\`text
Architecture Diagram: SNSTR 1.0 Stack & PublishReport Partition

  Signer (LocalKeySigner | Nip07Signer | Nip46Signer)
       |
       v
  NostrClient (snstr/client)  -- publishTextNote / publish / fetchMany / stream / authenticate / await using
       |
       v
  RelayPool (snstr/pool)      -- dedupe + NIP-01 tie-break + eoseTimeoutMs + AbortSignal
       |
       +---> Relay A (healthy)   ---> PublishReport.accepted: string[]       (["OK", id, true, ""])
       +---> Relay B (policy)    ---> PublishReport.rejected: Map<url, msg>  (["OK", id, false, "auth-required: ..."])
       +---> Relay C (down)      ---> PublishReport.failed:   Map<url, Err>  (timeout / socket error)
                                      PublishReport.ok = accepted.length >= minSuccess (default 1)
\`\`\`

### NIP-17 + NIP-44 Gift Wrap Onion

\`\`\`text
Protocol Diagram: NIP-17 Metadata-Private DM

  [Kind 1059 Gift Wrap]  pubkey: random ephemeral key, tags: [["p", bob]], created_at: jittered (-48h..now)
     |-- NIP-44 v2 (ephemeral -> bob)
     v
  [Kind 13 Seal]         pubkey: alice, signed by Alice, tags: [], created_at: jittered
     |-- NIP-44 v2 (alice -> bob)
     v
  [Kind 14 Rumor]        pubkey: alice, unsigned (deniable), tags: [["p", bob]], content: plaintext
\`\`\`

### NIP-42 Relay Authentication Flow

\`\`\`text
Sequence Diagram: NIP-42 Challenge & Retry

  Relay       ---> ["AUTH", challenge]  (+ OK false "auth-required:" on unauth write) ---> NostrClient
  NostrClient ---> client.authenticate(relayUrl, challenge)                           ---> Signer (signs kind 22242)
  NostrClient ---> ["AUTH", signedKind22242Event]                                     ---> Relay
  Relay       ---> ["OK", authEventId, true, ""]                                      ---> NostrClient
  NostrClient ---> Retry EVENT / REQ (including NIP-70 ["-"] protected events)        ---> Relay (accepted)
\`\`\`

### NIP-46 Remote Signer (Bunker) & NIP-47 Wallet Connect (NWC)

\`\`\`text
Sequence Diagram: Encrypted Relay RPC (NIP-44 v2)

  NIP-46: NostrRemoteSignerClient <-> Relay (kind 24133) <-> NostrRemoteSignerBunker (private keys never leave bunker)
          Wrap with new Nip46Signer(remoteClient) and pass into createClient({ signer }).

  NIP-47: NostrWalletConnectClient <-> Relay (kind 13194 info, 23194 req, 23195 res, 23196/23197 notif) <-> NostrWalletService
          Connect via nostr+walletconnect:// URI with preferredEncryption: NIP47EncryptionScheme.NIP44_V2.
\`\`\`

## Verified v1.0.0 Recipes

${recipesMd}

## Critical v1.0.0 Invariants & Gotchas

${gotchasMd}

## 0.6.x to 1.0 Removal & Replacement Table

| Removed in 1.0 | Canonical v1.0.0 Replacement |
| --- | --- |
${migrationMd}

## 23-NIP Verification Matrix

| NIP | Specification | Subpath | Runnable Example | Eval Verification |
| --- | --- | --- | --- | --- |
${nipTable}

## All ${exportKeys.length} Subpath Exports

| Subpath | Purpose | Primary Exports |
| --- | --- | --- |
${subpathsMd}

## Regenerating & Verifying Guides and Evals

\`\`\`bash
npm run build           # Compile dist/ ESM + declarations
npm run guides:build    # Bundle offline browser playground + guides/assets/snstr.bundle.mjs + render index.html, GUIDE.md, llms.txt
npm run guides:qa       # Verify exports, 0.x scrub, and run Ardia desktop/mobile + live playground checks
npm run eval:validate   # Offline adversarial grader calibration & scorecard schema validation
npm run eval:run        # Live Hermetic Local Relay Lab (strfry, nostr-rs-relay, chaos-relay, nak, Ardia)
\`\`\`
`;
}

export function renderLlmsTxt({ pkg, scorecard }) {
  const exportKeys = Object.keys(pkg.exports);
  const gatesPassed = scorecard?.gates?.passed ?? 0;
  const gatesFailed = scorecard?.gates?.failed ?? 0;
  const totalGates = gatesPassed + gatesFailed;
  const evalStatusLabel = String(scorecard?.status ?? "pending").toUpperCase();
  const evalSummary = scorecard?.summary ?? "Pending evaluation.";
  const evalCommit = (scorecard?.commit ?? "unknown").slice(0, 8);

  const subpathLines = exportKeys
    .map((key) => {
      const info = SUBPATH_DOCS[key] ?? {
        importPath: key === "." ? "snstr" : `snstr/${key.slice(2)}`,
        summary: "Subpath export",
        keyExports: [],
      };
      return `- \`${info.importPath}\`: ${info.summary} (${info.keyExports.join(", ")})`;
    })
    .join("\n");

  const gotchaLines = GOTCHAS.map((g, i) => `${i + 1}. ${g.title}: ${g.detail}`).join("\n");

  const migrationLines = MIGRATION_TABLE.map(
    (row) => `- Do NOT use \`${row.removed}\` -> use \`${row.replacement}\``,
  ).join("\n");

  return `# SNSTR v${pkg.version} (llms.txt)

> Canonical v${pkg.version} API reference for LLMs and coding agents.
> Runtime: Pure ESM ("type": "module", "sideEffects": false), Node >= 22, Bun, Deno, browsers, React Native, Edge.
> Cryptography: @noble/curves v2, @noble/hashes v2, @noble/ciphers v2, @scure/base v2. Zero Node built-ins in universal subpaths. Zero crypto init functions.
> Eval status: ${evalStatusLabel} (${gatesPassed}/${totalGates} deterministic hard gates passing at commit ${evalCommit}; see evals/scorecard.json).
> Eval summary: ${evalSummary}

## Install

\`\`\`bash
npm install snstr
\`\`\`

## Canonical Quick Start (v${pkg.version})

\`\`\`ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { LocalKeySigner } from "snstr/signer";

const { privateKey, publicKey } = await generateKeypair();

await using client = createClient({
  relays: ["wss://relay.example.com"],
  signer: new LocalKeySigner(privateKey),
  relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
});

const report = await client.publishTextNote("Hello from SNSTR 1.0!", [["t", "snstr"]]);
if (report.ok) {
  console.log("Accepted:", report.accepted);
}

const notes = await client.fetchMany(
  [{ kinds: [1], authors: [publicKey], limit: 10 }],
  { timeout: 5000, eoseTimeoutMs: 1500, limit: 10 },
);

for await (const event of client.stream([{ kinds: [1], limit: 5 }], { closeOnEose: true })) {
  console.log(event.id, event.content);
}
\`\`\`

## Browser NIP-07, NIP-44 v2, NIP-17, NIP-19/21, NIP-46, NIP-47 Snippets

\`\`\`ts
// Shared keypairs & connection URI for the snippets below
import { generateKeypair } from "snstr/crypto";
const { privateKey: alicePriv, publicKey: alicePub } = await generateKeypair();
const { privateKey: bobPriv, publicKey: bobPub } = await generateKeypair();
const bunkerUri = "bunker://<remote-signer-pubkey>?relay=wss://relay.example.com";

// NIP-07 browser extension signer
import { createClient } from "snstr/client";
import { Nip07Signer } from "snstr/signer";
const browserClient = createClient({ relays: ["wss://relay.example.com"], signer: new Nip07Signer() });

// NIP-44 v2 (plaintext first, then senderPrivkey, recipientPubkey)
import { encrypt as encryptNIP44, decrypt as decryptNIP44 } from "snstr/nip44";
const cipher = encryptNIP44("secret", alicePriv, bobPub);
const plain = decryptNIP44(cipher, bobPriv, alicePub);

// NIP-17 gift-wrapped private DM (kind 14 -> kind 13 -> kind 1059)
import { createDirectMessage, decryptDirectMessage } from "snstr/nip17";
const giftWrap = await createDirectMessage("private msg", alicePriv, bobPub);
const rumor = decryptDirectMessage(giftWrap, bobPriv);

// NIP-19 & NIP-21
import { encodePublicKey, encodeEvent, decode, filterEntity } from "snstr/nip19";
import { encodeNostrURI, decodeNostrURI } from "snstr/nip21";
const uri = encodeNostrURI(encodePublicKey(alicePub));
const decoded = decodeNostrURI(uri);

// NIP-46 remote signing composed with Nip46Signer
import { NostrRemoteSignerClient } from "snstr/nip46";
import { Nip46Signer } from "snstr/signer";
const remote = new NostrRemoteSignerClient({ relays: ["wss://relay.example.com"] });
await remote.connect(bunkerUri);
const userPubkey = await remote.getUserPublicKey();
const remoteClient = createClient({ relays: ["wss://relay.example.com"], signer: new Nip46Signer(remote) });

// Testing with in-process NostrRelay
import { NostrRelay } from "snstr/testing";
const testRelay = new NostrRelay(0, { requireAuth: false });
await testRelay.start();
void [browserClient, plain, rumor, decoded, userPubkey, remoteClient, encodeEvent, decode, filterEntity];
\`\`\`

## All ${exportKeys.length} Subpath Exports (package.json)

${subpathLines}

## Critical v${pkg.version} Gotchas

${gotchaLines}

## Removed 0.x APIs (Never Generate These)

${migrationLines}
`;
}
