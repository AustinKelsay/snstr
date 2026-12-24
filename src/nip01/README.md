# NIP-01: Core Protocol, Client, Pool & Relay (SNSTR 1.0)

> Full interactive guide, inline protocol diagrams, and live browser playground: [`guides/GUIDE.md`](../../guides/GUIDE.md) | [`guides/index.html`](../../guides/index.html) | [`guides/llms.txt`](../../guides/llms.txt)

This directory implements [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md) and the canonical SNSTR 1.0 client stack:

- **`event.ts` (`snstr/event`)**: Event creation, NIP-01 canonical serialization, hashing, signing, and validation.
- **`validation.ts` (`snstr/validation`)**: Strict event and relay ingress validation.
- **`relay.ts` (`snstr/relay`)**: Single-relay WebSocket client implementing `RelayInterface` with per-instance `webSocket`, `AbortSignal`, and automatic reconnection.
- **`relayPool.ts` (`snstr/pool`)**: Multi-relay `RelayPool` with structured `PublishReport`, resilient partial-failure EOSE handling, deduplication, NIP-01 replaceable/addressable tie-breaking, `fetchMany`/`fetchOne`, and `stream`.
- **`client.ts` (`snstr/client`)**: Signer-first `NostrClient` and `createClient()` factory implementing `AsyncDisposable` (`await using`).

## Quick Start (`NostrClient`)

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

const report = await client.publishTextNote("Hello from SNSTR 1.0!", [
  ["t", "snstr"],
]);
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
  { closeOnEose: true },
)) {
  console.log(event.id, event.content);
}
```

## Multi-Relay `RelayPool`

```ts
import { generateKeypair } from "snstr/crypto";
import { createSignedEvent, createTextNote } from "snstr/event";
import { RelayPool } from "snstr/pool";

const keys = await generateKeypair();
const note = await createSignedEvent(
  createTextNote("Hello from RelayPool!", keys.privateKey),
  keys.privateKey,
);

await using pool = new RelayPool(["wss://relay.example.com", "wss://nos.example.org"]);

const report = await pool.publish(
  ["wss://relay.example.com", "wss://nos.example.org"],
  note,
  { minSuccess: 1, timeout: 4000 },
);

const latest = await pool.fetchOne(
  ["wss://relay.example.com"],
  [{ kinds: [1], authors: [keys.publicKey] }],
  { timeout: 4000 },
);
console.log(report.ok, latest?.id);
```

## Working with Events Directly

```ts
import { generateKeypair } from "snstr/crypto";
import { createEvent, createSignedEvent, validateEvent } from "snstr/event";

const keys = await generateKeypair();
const unsigned = createEvent(
  { kind: 1, content: "Hello, world!", tags: [["t", "nostr"]] },
  keys.publicKey,
);
const signed = await createSignedEvent(unsigned, keys.privateKey);
const isValid = await validateEvent(signed);
console.log(signed.id, isValid);
```

## Rate Limiting & Lifecycle

Configure per-client rate limits on `createClient({ rateLimits: { subscribe, publish, fetch } })`. Exceeding a configured limit throws `SecurityValidationError`. Always clean up via `await using` or `await client.close()` / `await pool.close()` so sockets and timers drain cleanly.

## Runnable Examples & Tests

- [`examples/basic-example.ts`](../../examples/basic-example.ts)
- [`examples/nip01/relay-pool.ts`](../../examples/nip01/relay-pool.ts)
- [`examples/nip01/events.ts`](../../examples/nip01/events.ts)
- [`examples/nip01/custom-transport.ts`](../../examples/nip01/custom-transport.ts)

```bash
npx vitest run tests/nip01
```
