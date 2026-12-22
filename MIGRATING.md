# Migrating from SNSTR 0.6.x to 1.0

SNSTR 1.0 is a clean architectural reset: pure ESM (`"type": "module"`), Node 22+ LTS, zero polyfills or `eval()`, universal browser/React Native/Node/Bun runtime parity across all 23 NIPs, modular subpath exports, and one canonical signer-first client stack.

## Runtime & Packaging

| 0.6.x | 1.0 |
| --- | --- |
| Dual CJS + ESM, Node 16+ | **ESM-only**, **Node >= 22.0.0** (plus Bun, Deno, modern browsers, React Native) |
| `websocket-polyfill`, `crypto-js`, `ws` runtime deps | Native `globalThis.WebSocket` / `fetch` / `crypto` (with per-instance injection); `ws` is optional peer for `snstr/testing` TCP mode only |
| `initializeNIP04Crypto()`, `initializeNIP17Crypto()`, `initializeCrypto()` | **Removed** — all crypto works synchronously/universally out of the box via `@noble/*` v2 and `@scure/base` v2 |
| Monolithic root barrel + Node-vs-Web split | Universal root `snstr` **plus** tree-shakable subpaths (`snstr/client`, `snstr/pool`, `snstr/relay`, `snstr/signer`, `snstr/nip04`, `snstr/nip19`, `snstr/nip44`, `snstr/nip46`, `snstr/nip47`, `snstr/nip57`, `snstr/testing`, etc.) |
| NIP-46 & NIP-47 omitted from browser/RN builds | **Full NIP-46 & NIP-47 support everywhere** (0 Node built-ins in runtime graph) |

## Client, Pool & Signer

### `Nostr` + `Nip07Nostr` → `NostrClient` / `createClient`

```ts
// Before (0.6.x)
import { Nostr } from "snstr";
const nostr = new Nostr(["wss://relay.damus.io"]);
nostr.setPrivateKey(privkey);
await nostr.connectToRelays();
const note = await nostr.publishTextNote("hello");
await nostr.disconnectFromRelays();

// After (1.0)
import { createClient, LocalKeySigner, Nip07Signer } from "snstr";

const client = createClient({
  relays: ["wss://relay.damus.io"],
  signer: new LocalKeySigner(privkey), // or `privateKey: privkey`, or `new Nip07Signer()`, or omit for read-only
});

const report = await client.publishTextNote("hello");
if (report.ok) {
  console.log("Accepted by:", report.accepted);
}

// Ergonomic AsyncIterable streaming or fetchMany / fetchOne
for await (const event of client.stream([{ kinds: [1], limit: 20 }], { closeOnEose: true })) {
  console.log(event.id);
}

await client.close(); // or `await using client = createClient(...)`
```

### `RelayPool`

- `pool.publish(relays, event, options)` now returns `Promise<PublishReport>` (`{ event, ok, accepted, rejected, failed, results }`) instead of `Promise<PublishResponse>[]`.
- `pool.subscribe(relays, filters, { onEvent, onEose, onError, eoseTimeoutMs, dedupe, signal })` returns a `SubscriptionHandle` (`id`, `relays`, `closed`, `close()`, `[Symbol.dispose]()`).
- `pool.querySync` / `pool.get` → `pool.fetchMany(relays, filters, options)` / `pool.fetchOne(relays, filters, options)` (with deduplication, replaceable/addressable resolution, and deterministic NIP-01 sorting).
- `Relay` strictly implements `RelayInterface` and accepts per-instance `webSocket` and `AbortSignal`.

## Removed Compatibility Aliases (ADR 0003)

| Removed in 1.0 | Replacement |
| --- | --- |
| `Nostr` | `NostrClient` / `createClient` (`snstr/client`) |
| `Nip07Nostr` | `createClient({ signer: new Nip07Signer() })` |
| `SimpleNIP46Client` / `SimpleNIP46Bunker` | `NostrRemoteSignerClient` / `NostrRemoteSignerBunker` (`snstr/nip46`) |
| `client.getPublicKey()` (NIP-46) | `client.getUserPublicKey()` |
| `validateEventContent` / `validatePubkey` / `validateEventId` / `validateSignature` / `validatePrivateKey` / `validateRelayUrl` (NIP-46) | `isValidNip46EventContent` / `isValidNip46Pubkey` / `isValidNip46EventId` / `isValidNip46Signature` / `isValidNip46PrivateKey` / `isValidNip46RelayUrl` |
| `ZapClient` | `NostrZapClient` (`snstr/nip57`, takes `{ client: nostrClient }`) |
| `nwcClient.getNostrClient()` | `nwcClient.getRelayPool()` (and `pool?: RelayPool` injection supported on NIP-46 & NIP-47) |
| `nip19.validateRelayUrl` | `isValidRelayUrl` (`snstr/nip19`) |
| `RelayInformation` | `RelayInfo` (`snstr/types`) |
| `NIP47Logger` / `NIP47LogArgument` / NIP-02 `Logger` | `DiagnosticLogger` / `DiagnosticLogArgument` / `WarningLogger` |
| `initializeCrypto` / `initializeNIP04Crypto` / `initializeNIP17Crypto` | Removed (not needed) |
