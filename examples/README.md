# SNSTR 1.0 Examples

Focused, self-contained examples covering the core SNSTR 1.0 client stack and all 23 supported NIPs. Most networked examples spin up an in-process `NostrRelay` (`snstr/testing`) so they run offline with zero external dependencies.

## Running Examples

Build the library once so package self-imports (`snstr`, `snstr/nip44`, `snstr/testing`, etc.) resolve, then run any example with `tsx`:

```bash
npm run build
npx tsx examples/basic-example.ts
npx tsx examples/nip46/remote-signing.ts
npx tsx examples/nip47/wallet-connect.ts
```

Typecheck every example:

```bash
npm run build:examples
```

## Directory

| Example | Topic |
| --- | --- |
| `basic-example.ts` | `createClient`, `LocalKeySigner`, publish/fetch/stream, `AsyncDisposable` |
| `crypto-demo.ts` | Keys, Schnorr signing/verification, NIP-04 & NIP-44 encryption |
| `nip01/relay-pool.ts` | `RelayPool`, `PublishReport`, partial outages, `fetchMany`/`stream`, `AbortSignal` |
| `nip01/events.ts` | Regular, replaceable, and addressable events + validation |
| `nip01/custom-transport.ts` | Per-instance `webSocket` injection & client rate limits |
| `nip02/contacts.ts` | Follow lists & warning diagnostics |
| `nip04/direct-message.ts` | Legacy NIP-04 direct messages |
| `nip05/verify.ts` | NIP-05 DNS identifier verification |
| `nip07/signer.ts` | `Nip07Signer` + `createClient` composition |
| `nip09/deletion.ts` | Event deletion requests |
| `nip10/threads.ts` | Reply/quote tags & thread reference parsing |
| `nip11/relay-info.ts` | Relay info documents with per-call `fetch` injection |
| `nip17/private-dm.ts` | Gift-wrapped private direct messages (NIP-17 + NIP-44) |
| `nip19/entities.ts` | `npub`/`nsec`/`note`/`nprofile`/`nevent`/`naddr` + security filters |
| `nip21/nostr-uri.ts` | `nostr:` URI encoding & decoding |
| `nip29/groups.ts` | Relay-based group events & membership reducers |
| `nip42/auth.ts` | NIP-42 relay authentication via `client.authenticate()` |
| `nip44/encryption.ts` | NIP-44 v2 versioned encryption |
| `nip46/remote-signing.ts` | `NostrRemoteSignerBunker`, `NostrRemoteSignerClient`, and `Nip46Signer` |
| `nip47/wallet-connect.ts` | `NostrWalletService` & `NostrWalletConnectClient` (NIP-44 + notifications) |
| `nip50/search.ts` | Relay search filters |
| `nip56/reporting.ts` | Content reporting events |
| `nip57/zaps.ts` | `NostrZapClient`, zap requests/receipts, and zap splits |
| `nip65/relay-list.ts` | Relay list metadata (read/write relays) |
| `nip66/relay-discovery.ts` | Relay discovery & liveness monitor announcements |
| `nip70/protected-events.ts` | Protected `["-"]` events |
| `nip86/relay-management.ts` | `RelayManagementClient` with `Signer` & NIP-98 HTTP auth |
