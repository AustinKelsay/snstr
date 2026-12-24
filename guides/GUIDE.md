# SNSTR v1.0.0 Developer Guide

> Interactive HTML guide with live browser playground: [`guides/index.html`](./index.html)
> Compact LLM / agent reference: [`guides/llms.txt`](./llms.txt)
> Latest eval scorecard: [`evals/scorecard.json`](../evals/scorecard.json) (PASS: 24/24 hard gates passing at commit `dec40a67`)
> Eval summary: All 24 deterministic hard gates passed across 5 suites (strfry, nostr-rs-relay, Go chaos-relay, nak oracle, Node+Bun handle-leak checks, headless Ardia browser ESM, nostr-agent-interface contract, and 27 runnable examples).

SNSTR 1.0.0 is a pure ESM (`"type": "module"`, `"sideEffects": false`) TypeScript toolkit for the Nostr protocol covering **23 NIPs** across **34 subpath exports**. Every universal runtime module contains **zero Node built-ins** and runs identically in Node 22+, Bun, Deno, modern browsers, React Native, and Edge runtimes.

## Architecture Mental Model

```text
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
```

### NIP-17 + NIP-44 Gift Wrap Onion

```text
Protocol Diagram: NIP-17 Metadata-Private DM

  [Kind 1059 Gift Wrap]  pubkey: random ephemeral key, tags: [["p", bob]], created_at: jittered (-48h..now)
     |-- NIP-44 v2 (ephemeral -> bob)
     v
  [Kind 13 Seal]         pubkey: alice, signed by Alice, tags: [], created_at: jittered
     |-- NIP-44 v2 (alice -> bob)
     v
  [Kind 14 Rumor]        pubkey: alice, unsigned (deniable), tags: [["p", bob]], content: plaintext
```

### NIP-42 Relay Authentication Flow

```text
Sequence Diagram: NIP-42 Challenge & Retry

  Relay       ---> ["AUTH", challenge]  (+ OK false "auth-required:" on unauth write) ---> NostrClient
  NostrClient ---> client.authenticate(relayUrl, challenge)                           ---> Signer (signs kind 22242)
  NostrClient ---> ["AUTH", signedKind22242Event]                                     ---> Relay
  Relay       ---> ["OK", authEventId, true, ""]                                      ---> NostrClient
  NostrClient ---> Retry EVENT / REQ (including NIP-70 ["-"] protected events)        ---> Relay (accepted)
```

### NIP-46 Remote Signer (Bunker) & NIP-47 Wallet Connect (NWC)

```text
Sequence Diagram: Encrypted Relay RPC (NIP-44 v2)

  NIP-46: NostrRemoteSignerClient <-> Relay (kind 24133) <-> NostrRemoteSignerBunker (private keys never leave bunker)
          Wrap with new Nip46Signer(remoteClient) and pass into createClient({ signer }).

  NIP-47: NostrWalletConnectClient <-> Relay (kind 13194 info, 23194 req, 23195 res, 23196/23197 notif) <-> NostrWalletService
          Connect via nostr+walletconnect:// URI with preferredEncryption: NIP47EncryptionScheme.NIP44_V2.
```

## Verified v1.0.0 Recipes

### AI Agent / CLI Workflow

Use createClient() with LocalKeySigner and `await using` so Node 22+ and Bun scripts drain sockets cleanly and exit with code 0 without leaked handles. Always inspect report.ok, report.accepted, report.rejected, and report.failed instead of assuming publish throws on partial outages.

```ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { LocalKeySigner } from "snstr/signer";

const { privateKey, publicKey } = await generateKeypair();

await using client = createClient({
  relays: ["wss://relay.example.com", "wss://nos.example.org"],
  signer: new LocalKeySigner(privateKey),
  relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
});

const report = await client.publishTextNote("Agent heartbeat from SNSTR 1.0", [
  ["t", "agent"],
], { minSuccess: 1, timeout: 4000 });

console.log({
  ok: report.ok,
  accepted: report.accepted,
  rejected: Object.fromEntries(report.rejected),
  failed: Array.from(report.failed.keys()),
});

const notes = await client.fetchMany(
  [{ kinds: [1], authors: [publicKey], limit: 10 }],
  { timeout: 5000, eoseTimeoutMs: 1500, limit: 10 },
);

for await (const event of client.stream(
  [{ kinds: [1], authors: [publicKey], limit: 5 }],
  { closeOnEose: true, eoseTimeoutMs: 1500 },
)) {
  console.log(event.id, event.content);
}
```

### Next.js / Browser with NIP-07

SNSTR 1.0 contains zero Node built-ins in its universal runtime graph, so it imports identically in React Client Components, Edge handlers, and browsers. Start read-only during render, then attach Nip07Signer once the user connects their browser extension.

```ts
import { createClient } from "snstr/client";
import { hasNip07Support } from "snstr/nip07";
import { Nip07Signer, getSignerCapabilities } from "snstr/signer";

export async function publishWithBrowserExtension(content: string) {
  if (!hasNip07Support()) {
    throw new Error("No NIP-07 extension detected on window.nostr");
  }

  const signer = new Nip07Signer();
  const caps = getSignerCapabilities(signer);
  console.log("Extension capabilities:", caps);

  await using client = createClient({
    relays: ["wss://relay.example.com"],
    signer,
  });

  const report = await client.publishTextNote(content);
  if (!report.ok) {
    throw new Error(`Publish rejected or failed on all relays`);
  }
  return report.event;
}
```

### Testing: snstr/testing vs Local strfry Lab

Use NostrRelay from snstr/testing for millisecond unit and fault-injection tests (including requireAuth and rejectEventsWith). Run `npm run eval:run` when you want end-to-end verification against real strfry, nostr-rs-relay, Go chaos-relay, nak CLI, and headless Ardia.

```ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { NostrRelay } from "snstr/testing";

const healthy = new NostrRelay(0);
const rateLimited = new NostrRelay(0, {
  rejectEventsWith: "rate-limited: slow down",
});
await Promise.all([healthy.start(), rateLimited.start()]);

try {
  const keys = await generateKeypair();
  await using client = createClient({
    relays: [healthy.url, rateLimited.url],
    privateKey: keys.privateKey,
    relayOptions: { autoReconnect: false },
  });

  const report = await client.publishTextNote("Fault partition check", [], {
    minSuccess: 1,
  });
  console.log("ok:", report.ok);
  console.log("accepted:", report.accepted);
  console.log("rejected:", Object.fromEntries(report.rejected));
} finally {
  await Promise.all([healthy.close(), rateLimited.close()]);
}
```

### 0.6.x to 1.0 Migration

SNSTR 1.0 removes all 0.x compatibility aliases (ADR 0003) and crypto initialization ceremonies. Move directly to createClient(), RelayPool.fetchMany/fetchOne, NostrRemoteSignerClient, NostrZapClient, and granular subpath imports.

```ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { encrypt as encryptNIP44, decrypt as decryptNIP44 } from "snstr/nip44";
import { NostrRemoteSignerClient } from "snstr/nip46";
import { NostrZapClient } from "snstr/nip57";
import { LocalKeySigner } from "snstr/signer";

// All @noble/* v2 cryptography works synchronously out of the box in v1.0.0
const alice = await generateKeypair();
const bob = await generateKeypair();
const ciphertext = encryptNIP44("Hello Bob", alice.privateKey, bob.publicKey);
const plaintext = decryptNIP44(ciphertext, bob.privateKey, alice.publicKey);

await using client = createClient({
  relays: ["wss://relay.example.com"],
  signer: new LocalKeySigner(alice.privateKey),
});

// Fetch deduplicated, NIP-01 sorted events
const notes = await client.fetchMany([{ kinds: [1], limit: 5 }]);

// Compose NostrZapClient over NostrClient
const zapClient = new NostrZapClient({ client });

// Use the canonical NIP-46 remote signer client
const remoteSigner = new NostrRemoteSignerClient({
  relays: ["wss://relay.example.com"],
});
void [plaintext, notes, zapClient, remoteSigner];
```

## Critical v1.0.0 Invariants & Gotchas

- **PublishReport does not throw on partial outages:** pool.publish() and client.publishTextNote() return a PublishReport ({ event, ok, accepted, rejected, failed, results }). `ok` is true when `accepted.length >= minSuccess` (default 1). Inspect `rejected` (OK=false from relay) separately from `failed` (network/timeout errors).
- **fetchMany() deduplicates, resolves replaceable events, and applies limit post-merge:** Pass `limit` inside each filter to bound relay work AND pass `{ limit, timeout, eoseTimeoutMs }` in FetchOptions to bound merged output. Replaceable (0, 3, 10000-19999) and addressable (30000-39999) winners follow strict NIP-01 tie-breaking: newest `created_at`, then lexicographically smallest `id`.
- **Argument order differs between NIP-44 and NIP-04:** NIP-44 uses `encryptNIP44(plaintext, senderPrivkey, recipientPubkey)` and `decryptNIP44(ciphertext, recipientPrivkey, senderPubkey)`. Legacy NIP-04 uses `encryptNIP04(senderPrivkey, recipientPubkey, plaintext)` and `decryptNIP04(recipientPrivkey, senderPubkey, ciphertext)`.
- **createTextNote() returns an unsigned event; signEvent() takes an eventId hex:** Use `client.publishTextNote(content, tags)` to sign and publish in one call. For standalone signing, pass an unsigned event to `createSignedEvent(unsignedEvent, privateKey)` (not `signEvent`, which signs a 64-char event hash).
- **NIP-46 connect() returns ack/secret, not the user pubkey:** After `await remoteClient.connect(bunkerUri)`, call `await remoteClient.getUserPublicKey()` or wrap `remoteClient` in `new Nip46Signer(remoteClient)` and pass it to `createClient({ signer })`.
- **Always close clients/pools (or use await using) for clean exit:** NostrClient and RelayPool implement AsyncDisposable (`await using`). Calling `await client.close()` or `await pool.close()` drains sockets and timers so Node 22+ and Bun exit naturally with code 0.

## 0.6.x to 1.0 Removal & Replacement Table

| Removed in 1.0 | Canonical v1.0.0 Replacement |
| --- | --- |
| `Nostr (new Nostr(...))` | `NostrClient / createClient (snstr/client)` |
| `Nip07Nostr` | `createClient({ signer: new Nip07Signer() })` |
| `pool.querySync(...) / pool.get(...)` | `pool.fetchMany(...) / pool.fetchOne(...) (snstr/pool)` |
| `pool.publish(...) -> Promise<PublishResponse>[]` | `pool.publish(...) -> Promise<PublishReport>` |
| `initializeCrypto / initializeNIP04Crypto / initializeNIP17Crypto` | `Removed (all @noble/* v2 crypto works synchronously out of the box)` |
| `SimpleNIP46Client / SimpleNIP46Bunker` | `NostrRemoteSignerClient / NostrRemoteSignerBunker (snstr/nip46)` |
| `client.getPublicKey() (NIP-46)` | `client.getUserPublicKey() (or Nip46Signer.getPublicKey())` |
| `ZapClient` | `NostrZapClient ({ client: nostrClient }) (snstr/nip57)` |
| `nwcClient.getNostrClient()` | `nwcClient.getRelayPool() (snstr/nip47)` |
| `nip19.validateRelayUrl` | `isValidRelayUrl (snstr/nip19)` |
| `RelayInformation` | `RelayInfo (snstr/types)` |

## 23-NIP Verification Matrix

| NIP | Specification | Subpath | Runnable Example | Eval Verification |
| --- | --- | --- | --- | --- |
| NIP-01 | Basic Protocol Flow | `snstr/client, snstr/pool, snstr/relay, snstr/event` | [`examples/basic-example.ts`](../examples/basic-example.ts) | PASS (nip01_mixed_relays_tiebreak, mixed_5_relay_publish_partition, browser_ardia_esm_webcrypto_ws) |
| NIP-02 | Follow List | `snstr/nip02` | [`examples/nip02/contacts.ts`](../examples/nip02/contacts.ts) | PASS (example + suite) |
| NIP-04 | Legacy Encrypted DM | `snstr/nip04` | [`examples/nip04/direct-message.ts`](../examples/nip04/direct-message.ts) | PASS (nip17_44_04_nak_interop) |
| NIP-05 | DNS Internet Identifiers | `snstr/nip05` | [`examples/nip05/verify.ts`](../examples/nip05/verify.ts) | PASS (example + suite) |
| NIP-07 | Browser Extension Signer | `snstr/nip07, snstr/signer` | [`examples/nip07/signer.ts`](../examples/nip07/signer.ts) | PASS (example + suite) |
| NIP-09 | Event Deletion Request | `snstr/nip09` | [`examples/nip09/deletion.ts`](../examples/nip09/deletion.ts) | PASS (nip09_deletion) |
| NIP-10 | Text Note Threads | `snstr/nip10` | [`examples/nip10/threads.ts`](../examples/nip10/threads.ts) | PASS (example + suite) |
| NIP-11 | Relay Information Document | `snstr/nip11` | [`examples/nip11/relay-info.ts`](../examples/nip11/relay-info.ts) | PASS (nip11_relay_info) |
| NIP-17 | Private Direct Messages | `snstr/nip17` | [`examples/nip17/private-dm.ts`](../examples/nip17/private-dm.ts) | PASS (nip17_44_04_nak_interop) |
| NIP-19 | bech32-Encoded Entities | `snstr/nip19` | [`examples/nip19/entities.ts`](../examples/nip19/entities.ts) | PASS (nip19_21_nak_crosscheck) |
| NIP-21 | nostr: URI Scheme | `snstr/nip21` | [`examples/nip21/nostr-uri.ts`](../examples/nip21/nostr-uri.ts) | PASS (nip19_21_nak_crosscheck) |
| NIP-29 | Relay-Based Groups | `snstr/nip29` | [`examples/nip29/groups.ts`](../examples/nip29/groups.ts) | PASS (example + suite) |
| NIP-42 | Relay Authentication | `snstr/nip42` | [`examples/nip42/auth.ts`](../examples/nip42/auth.ts) | PASS (nip42_auth_challenge_retry) |
| NIP-44 | Versioned Encryption (v2) | `snstr/nip44` | [`examples/nip44/encryption.ts`](../examples/nip44/encryption.ts) | PASS (nip17_44_04_nak_interop, crypto_throughput_sanity) |
| NIP-46 | Remote Signing (Bunker) | `snstr/nip46, snstr/signer` | [`examples/nip46/remote-signing.ts`](../examples/nip46/remote-signing.ts) | PASS (nip46_remote_signer_real_relay) |
| NIP-47 | Nostr Wallet Connect | `snstr/nip47` | [`examples/nip47/wallet-connect.ts`](../examples/nip47/wallet-connect.ts) | PASS (nip47_nwc_real_relay) |
| NIP-50 | Search Capability | `snstr/nip50` | [`examples/nip50/search.ts`](../examples/nip50/search.ts) | PASS (example + suite) |
| NIP-56 | Reporting | `snstr/nip56` | [`examples/nip56/reporting.ts`](../examples/nip56/reporting.ts) | PASS (example + suite) |
| NIP-57 | Lightning Zaps | `snstr/nip57` | [`examples/nip57/zaps.ts`](../examples/nip57/zaps.ts) | PASS (example + suite) |
| NIP-65 | Relay List Metadata | `snstr/nip65` | [`examples/nip65/relay-list.ts`](../examples/nip65/relay-list.ts) | PASS (example + suite) |
| NIP-66 | Relay Discovery & Monitoring | `snstr/nip66` | [`examples/nip66/relay-discovery.ts`](../examples/nip66/relay-discovery.ts) | PASS (example + suite) |
| NIP-70 | Protected Events | `snstr/nip70` | [`examples/nip70/protected-events.ts`](../examples/nip70/protected-events.ts) | PASS (nip70_protected_rejection) |
| NIP-86 | Relay Management API | `snstr/nip86` | [`examples/nip86/relay-management.ts`](../examples/nip86/relay-management.ts) | PASS (nip86_rpc_nip98_auth) |

## All 34 Subpath Exports

| Subpath | Purpose | Primary Exports |
| --- | --- | --- |
| `snstr` | Full canonical universal public surface (all core classes, WebSocket override helpers, and 23 NIP modules) | `createClient`, `NostrClient`, `RelayPool`, `Relay`, `LocalKeySigner`, `generateKeypair`, `useWebSocketImplementation`, `resetWebSocketImplementation`, `isValidAuthUrl` |
| `snstr/crypto` | BIP-340 Schnorr keygen, signing, verification, and SHA-256 helpers | `generateKeypair`, `getPublicKey`, `signEvent`, `verifySignature`, `verifySignatureSync`, `sha256Hex` |
| `snstr/event` | NIP-01 event constructors, hashing, signing, and strict event validation | `createEvent`, `createSignedEvent`, `createTextNote`, `createMetadataEvent`, `createAddressableEvent`, `getEventHash`, `validateEvent` |
| `snstr/validation` | Centralized NIP-01 event, signature, and relay ingress validation | `validateSignedNostrEvent`, `sanitizeUnsignedNostrEvent`, `NostrValidationError` |
| `snstr/types` | Core Nostr TypeScript types, enums, filters, and RelayInterface | `RelayEvent`, `RelayStatus`, `NostrKind`, `NIP20Prefix`, `NostrEvent`, `Filter`, `RelayInterface` |
| `snstr/protocol` | Wire message tuple definitions (EVENT, REQ, CLOSE, OK, EOSE, CLOSED, NOTICE, AUTH) | `NostrClientMessage`, `NostrRelayMessage`, `RelayConnectionOptions` |
| `snstr/signer` | Composable Signer interface and implementations for local, NIP-07, and NIP-46 signing | `LocalKeySigner`, `Nip07Signer`, `Nip46Signer`, `getSignerCapabilities`, `Signer` |
| `snstr/relay` | Single-relay WebSocket client implementing RelayInterface with reconnect and AbortSignal | `Relay` |
| `snstr/pool` | Multi-relay RelayPool with PublishReport, fetchMany/fetchOne, stream, and deduplication | `RelayPool`, `RemoveRelayResult`, `PublishReport`, `SubscriptionHandle`, `FetchOptions` |
| `snstr/client` | Canonical signer-first NostrClient and createClient factory with AsyncDisposable cleanup | `NostrClient`, `createClient`, `NostrClientOptions` |
| `snstr/nip02` | NIP-02 follow lists (kind 3) with structured warning diagnostics | `createContactListEvent`, `parseContactsFromEvent`, `parseContactsFromEventWithWarnings` |
| `snstr/nip04` | NIP-04 legacy AES-256-CBC encrypted DMs (universal, prefer NIP-44/NIP-17 for new apps) | `encrypt`, `decrypt`, `getSharedSecret`, `NIP04DecryptionError` |
| `snstr/nip05` | NIP-05 DNS-based internet identifier lookup and verification | `verifyNIP05`, `lookupNIP05`, `getNIP05PubKey`, `getNIP05Relays` |
| `snstr/nip07` | NIP-07 window.nostr capability checks and browser extension wrappers | `hasNip07Support`, `hasNip44Support`, `getPublicKey`, `signEvent`, `encryptNip44`, `decryptNip44` |
| `snstr/nip07-ambient` | Ambient TypeScript declarations augmenting Window with window.nostr | `Window.nostr augmentation` |
| `snstr/nip09` | NIP-09 event deletion requests (kind 5), target parsing, and matching | `createDeletionRequest`, `parseDeletionTargets`, `isDeletionRequestForEvent` |
| `snstr/nip10` | NIP-10 marked thread reply tags, quote tags, and thread reference parsing | `createReplyTags`, `createQuoteTag`, `parseThreadReferences` |
| `snstr/nip11` | NIP-11 relay information document fetch with caching and custom fetch injection | `fetchRelayInformation`, `supportsNIP11`, `relaySupportsNIPs`, `relayRequiresPayment` |
| `snstr/nip17` | NIP-17 gift-wrapped private direct messages (kind 14 rumor -> kind 13 seal -> kind 1059 wrap) | `createDirectMessage`, `decryptDirectMessage`, `DM_KIND`, `SEAL_KIND`, `GIFT_WRAP_KIND` |
| `snstr/nip19` | NIP-19 bech32 entity codecs (npub, nsec, note, nprofile, nevent, naddr) and URL filters | `encodePublicKey`, `decodePublicKey`, `encodeProfile`, `encodeEvent`, `encodeAddress`, `decode`, `filterEntity`, `isValidRelayUrl` |
| `snstr/nip21` | NIP-21 nostr: URI scheme encoding and decoding (rejects nsec) | `encodeNostrURI`, `decodeNostrURI`, `NOSTR_URI_PREFIX` |
| `snstr/nip29` | NIP-29 relay-based groups, admin/member events, filters, and state reducers | `createGroupJoinRequest`, `parseGroupMetadataEvent`, `reduceGroupMembers`, `buildGroupContentFilters` |
| `snstr/nip42` | NIP-42 relay AUTH challenge signing (kind 22242), validation, and reason parsing | `AUTH_EVENT_KIND`, `createAuthEventTemplate`, `createSignedAuthEvent`, `validateAuthEvent`, `parseAuthRequiredReason` |
| `snstr/nip44` | NIP-44 v2 versioned authenticated encryption (ChaCha20 + HMAC-SHA256 + HKDF + padding) | `encrypt`, `decrypt`, `generateNonce`, `getSharedSecret`, `constantTimeEqual`, `secureWipe` |
| `snstr/nip46` | NIP-46 Nostr Connect remote signer bunker and client (universal browser/Node/Bun) | `NostrRemoteSignerClient`, `NostrRemoteSignerBunker`, `NIP46Method`, `parseConnectionString`, `buildConnectionString` |
| `snstr/nip47` | NIP-47 Nostr Wallet Connect client, wallet service, URI helpers, and notifications | `NostrWalletConnectClient`, `NostrWalletService`, `parseNWCURL`, `generateNWCURL`, `NIP47Method`, `NIP47EncryptionScheme` |
| `snstr/nip50` | NIP-50 full-text search filter construction | `createSearchFilter` |
| `snstr/nip56` | NIP-56 content reporting events (kind 1984) and target parsers | `REPORT_KIND`, `REPORT_TYPES`, `createReportEvent`, `parseReportEvent` |
| `snstr/nip57` | NIP-57 Lightning Zaps, NostrZapClient, receipt validation, bolt11 parsing, and zap splits | `NostrZapClient`, `createZapRequest`, `createZapReceipt`, `validateZapReceipt`, `parseZapSplit`, `calculateZapSplitAmounts` |
| `snstr/nip65` | NIP-65 relay list metadata (kind 10002) read/write relay extraction | `RELAY_LIST_KIND`, `createRelayListEvent`, `parseRelayList`, `getReadRelays`, `getWriteRelays` |
| `snstr/nip66` | NIP-66 relay discovery (kind 30166) and monitor announcements (kind 10166) | `createRelayDiscoveryEvent`, `parseRelayDiscoveryEvent`, `createRelayMonitorAnnouncement`, `parseRelayMonitorAnnouncement` |
| `snstr/nip70` | NIP-70 protected event tag helpers (["-"]) | `PROTECTED_TAG`, `hasProtectedTag`, `withProtectedTag`, `inheritProtectedTag` |
| `snstr/nip86` | NIP-86 relay management JSON-RPC client with NIP-98 HTTP auth | `RelayManagementClient`, `createHttpAuthHeader`, `toRelayManagementHttpUrl`, `RelayManagementError` |
| `snstr/testing` | In-memory/TCP ephemeral NostrRelay with fault controls and relay test hooks | `NostrRelay`, `installPoolTestRelay`, `dispatchRelayMessage` |

## Regenerating & Verifying Guides and Evals

```bash
npm run build           # Compile dist/ ESM + declarations
npm run guides:build    # Bundle offline browser playground + guides/assets/snstr.bundle.mjs + render index.html, GUIDE.md, llms.txt
npm run guides:qa       # Verify exports, 0.x scrub, and run Ardia desktop/mobile + live playground checks
npm run eval:validate   # Offline adversarial grader calibration & scorecard schema validation
npm run eval:run        # Live Hermetic Local Relay Lab (strfry, nostr-rs-relay, chaos-relay, nak, Ardia)
```
