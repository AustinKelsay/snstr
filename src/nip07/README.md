# NIP-07: Browser Extension Provider (`window.nostr`)

> Full browser guide and recipes: [`guides/GUIDE.md`](../../guides/GUIDE.md) | [`guides/llms.txt`](../../guides/llms.txt)

This module implements [NIP-07](https://github.com/nostr-protocol/nips/blob/master/07.md) browser extension helpers (`snstr/nip07`), ambient `Window.nostr` types (`snstr/nip07-ambient`), and pairs with `Nip07Signer` (`snstr/signer`) so `NostrClient` signs directly through browser extensions without exposing private keys.

## Composing `Nip07Signer` with `createClient`

```ts
import { createClient } from "snstr/client";
import { hasNip07Support } from "snstr/nip07";
import { getSignerCapabilities, Nip07Signer } from "snstr/signer";

if (!hasNip07Support()) {
  throw new Error("No NIP-07 extension detected on window.nostr");
}

const signer = new Nip07Signer();
console.log("Capabilities:", getSignerCapabilities(signer));

await using client = createClient({
  relays: ["wss://relay.example.com"],
  signer,
});

const report = await client.publishTextNote("Signed via NIP-07 extension!");
console.log(report.ok, report.event.id);
```

## Low-Level Extension Helpers (`snstr/nip07`)

```ts
import {
  decryptNip44,
  encryptNip44,
  getPublicKey,
  hasNip07Support,
  hasNip44Support,
  signEvent,
} from "snstr/nip07";

if (hasNip07Support()) {
  const pubkey = await getPublicKey();
  const signed = await signEvent({
    kind: 1,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: "Hello from window.nostr!",
  });
  console.log(pubkey, signed.id);

  if (hasNip44Support()) {
    const cipher = await encryptNip44(pubkey, "Secret note to self");
    const plain = await decryptNip44(pubkey, cipher);
    console.log(plain);
  }
}
```

## Notes

- Browser extensions do not inject `window.nostr` on `file://` pages; serve over `http://localhost` or `https://`.
- For tests or custom providers, pass a `Nip07Provider` instance into `new Nip07Signer(provider)`.

## Runnable Example & Tests

- [`examples/nip07/signer.ts`](../../examples/nip07/signer.ts)

```bash
npx vitest run tests/nip07
```
