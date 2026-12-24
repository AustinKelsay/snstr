# SNSTR — Secure Nostr Software Toolkit for Renegades

A modern, modular, batteries-included TypeScript library for the Nostr protocol.

- **Universal ESM (`"type": "module"`, `"sideEffects": false`)**: Runs identically on Node 22+ LTS, Bun, Deno, modern browsers, React Native, and Edge runtimes with **zero Node built-ins** in the library runtime graph (including NIP-04, NIP-44, NIP-46 remote signing, and NIP-47 Wallet Connect).
- **Minimal audited cryptography**: Powered by `@noble/curves` v2, `@noble/hashes` v2, `@noble/ciphers` v2, and `@scure/base` v2—no `crypto-js`, no `websocket-polyfill`, no `eval()`, and no runtime init ceremonies.
- **Composable architecture**: Clean `Relay` → `RelayPool` → signer-first `NostrClient` stack with `AbortSignal` cancellation, structured `PublishReport`, resilient partial-failure EOSE handling, `AsyncIterable` streaming, and `AsyncDisposable` cleanup.
- **Tree-shakable subpaths**: Import everything from `snstr` or pull only what you need (`snstr/client`, `snstr/pool`, `snstr/relay`, `snstr/signer`, `snstr/nip19`, `snstr/nip44`, `snstr/nip46`, `snstr/nip47`, `snstr/nip57`, `snstr/testing`, etc.).

> Upgrading from `0.6.x`? See [MIGRATING.md](./MIGRATING.md).
>
> **Developer Guides & Evals:** Open the self-contained interactive web guide & live browser playground in [guides/index.html](./guides/index.html), read [guides/GUIDE.md](./guides/GUIDE.md), feed [guides/llms.txt](./guides/llms.txt) to AI coding agents, or inspect the hermetic local relay lab in [evals/README.md](./evals/README.md) & [evals/scorecard.json](./evals/scorecard.json).

## Installation

```bash
npm install snstr
```

Requires **Node >= 22.0.0** (or Bun / Deno / modern browser / React Native).

## Quick Start

```ts
import { createClient, generateKeypair, LocalKeySigner } from "snstr";

const { privateKey, publicKey } = await generateKeypair();

await using client = createClient({
  relays: ["wss://relay.damus.io", "wss://nos.lol"],
  signer: new LocalKeySigner(privateKey), // or omit for read-only, or pass Nip07Signer / Nip46Signer
});

// Publish with structured per-relay reporting
const report = await client.publishTextNote("Hello from SNSTR 1.0!");
console.log({ ok: report.ok, accepted: report.accepted });

// Fetch deduplicated, NIP-01 ordered events
const notes = await client.fetchMany([{ kinds: [1], authors: [publicKey], limit: 10 }]);

// Stream events as an AsyncIterable
for await (const event of client.stream([{ kinds: [1], limit: 5 }], { closeOnEose: true })) {
  console.log(event.id, event.content);
}
```

## Subpath Exports

| Subpath | Contents |
| --- | --- |
| `snstr` | Full canonical public surface |
| `snstr/client` | `NostrClient`, `createClient` |
| `snstr/pool` | `RelayPool`, `PublishReport`, `SubscriptionHandle`, `FetchOptions` |
| `snstr/relay` | `Relay` (`implements RelayInterface`) |
| `snstr/signer` | `Signer`, `LocalKeySigner`, `Nip07Signer`, `Nip46Signer` |
| `snstr/event` | Event creation, signing, hashing, validation |
| `snstr/crypto` | `generateKeypair`, `getPublicKey`, `signEvent`, `verifySignature`, `sha256Hex` |
| `snstr/validation` | Centralized event & relay ingress validation |
| `snstr/types` / `snstr/protocol` | NIP-01 types & wire message tuple definitions |
| `snstr/nip02` … `snstr/nip86` | Individual NIP modules (23 NIPs supported) |
| `snstr/testing` | `NostrRelay` ephemeral/in-memory test relay & behavior controls |

## Supported NIPs

NIP-01 (Core), NIP-02 (Follow List), NIP-04 (Legacy Encrypted DM), NIP-05 (DNS Identifiers), NIP-07 (`window.nostr`), NIP-09 (Deletion), NIP-10 (Threading), NIP-11 (Relay Info), NIP-17 (Gift-Wrapped Private DMs), NIP-19 (bech32 Entities), NIP-21 (`nostr:` URIs), NIP-29 (Relay Groups), NIP-42 (Relay Auth), NIP-44 (Versioned Encryption), NIP-46 (Remote Signing / Bunker), NIP-47 (Nostr Wallet Connect), NIP-50 (Search), NIP-56 (Reporting), NIP-57 (Lightning Zaps), NIP-65 (Relay Lists), NIP-66 (Relay Discovery & Monitoring), NIP-70 (Protected Events), NIP-86 (Relay Management).

## Development Commands

```bash
npm run typecheck          # TypeScript strict check (NodeNext ESM)
npm run lint               # ESLint 10 + typescript-eslint
npm test                   # Routine Vitest suite
npm run test:slow          # Security & performance load tests
npm run test:all           # Complete Vitest suite
npm run test:coverage:all  # V8 coverage report
npm run build              # Clean ESM build to dist/
npm run pack:verify        # Tarball, subpath, type, and universal runtime purity verifier
npm run guides:build       # Build interactive browser playground bundle, guides/index.html, GUIDE.md, llms.txt
npm run guides:qa          # Verify v1.0.0 docs accuracy + run Ardia desktop/mobile & live playground QA
npm run eval:validate      # Offline grader calibration & evals/scorecard.json Schema v1 check
npm run eval:run           # Live Hermetic Local Relay Lab (strfry, nostr-rs-relay, chaos-relay, nak, Ardia)
```

## License

MIT
