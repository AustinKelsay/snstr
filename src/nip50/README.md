# NIP-50: Search Capability

> Full guide and examples: [`guides/GUIDE.md`](../../guides/GUIDE.md) | [`examples/nip50/search.ts`](../../examples/nip50/search.ts)

This module implements [NIP-50](https://github.com/nostr-protocol/nips/blob/master/50.md) (`snstr/nip50`), adding typed `search` query filters via `createSearchFilter()`.

## Basic Usage

```ts
import { createClient } from "snstr/client";
import { fetchRelayInformation } from "snstr/nip11";
import { createSearchFilter } from "snstr/nip50";

const relayUrl = "wss://relay.example.com";
const info = await fetchRelayInformation(relayUrl);

if (info?.supported_nips?.includes(50)) {
  await using client = createClient({ relays: [relayUrl] });
  const filter = createSearchFilter("nostr apps", {
    kinds: [1],
    limit: 20,
  });
  const results = await client.fetchMany([filter], { timeout: 5000 });
  console.log(`Matched ${results.length} event(s)`);
}
```

## Testing with `NostrRelay` (`snstr/testing`)

```ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { createSearchFilter } from "snstr/nip50";
import { NostrRelay } from "snstr/testing";

const relay = new NostrRelay(0);
await relay.start();

try {
  const keys = await generateKeypair();
  await using client = createClient({
    relays: [relay.url],
    privateKey: keys.privateKey,
  });
  await client.publishTextNote("Building decentralized apps with SNSTR 1.0");

  const results = await client.fetchMany([createSearchFilter("SNSTR", { kinds: [1] })]);
  console.log("Matched:", results.map((e) => e.content));
} finally {
  await relay.close();
}
```

## Runnable Example & Tests

- [`examples/nip50/search.ts`](../../examples/nip50/search.ts)

```bash
npx vitest run tests/nip50
```
