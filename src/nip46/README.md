# NIP-46: Nostr Remote Signing Protocol (Bunker)

> Full sequence diagram, live guide, and LLM reference: [`guides/GUIDE.md`](../../guides/GUIDE.md) | [`guides/index.html`](../../guides/index.html) | [`guides/llms.txt`](../../guides/llms.txt)

This directory implements [NIP-46](https://github.com/nostr-protocol/nips/blob/master/46.md) (`snstr/nip46`) with full universal ESM parity (Node 22+, Bun, Deno, modern browsers, React Native) and zero Node built-ins.

## Canonical v1.0.0 Classes

- **`NostrRemoteSignerBunker`** (`snstr/nip46`): Holds the user's private key, enforces granular permissions, rate limits, replay-attack protection, and optional auth challenges.
- **`NostrRemoteSignerClient`** (`snstr/nip46`): Connects to a bunker via `bunker://` URI over Nostr relays (`kind 24133`) using NIP-44 v2 encryption.
- **`Nip46Signer`** (`snstr/signer`): Adapts `NostrRemoteSignerClient` into SNSTR's standard `Signer` interface so `createClient({ signer })` signs events and encrypts remotely without touching private keys.

## Quick Start (Bunker + Client + `Nip46Signer`)

```ts
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { NostrRemoteSignerBunker, NostrRemoteSignerClient } from "snstr/nip46";
import { Nip46Signer } from "snstr/signer";

const userKeys = await generateKeypair();
const signerKeys = await generateKeypair();
const relays = ["wss://relay.example.com"];

const bunker = new NostrRemoteSignerBunker({
  userPubkey: userKeys.publicKey,
  signerPubkey: signerKeys.publicKey,
  relays,
  secret: crypto.randomUUID(),
  defaultPermissions: ["get_public_key", "sign_event:1"],
});
bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);

const remoteClient = new NostrRemoteSignerClient({ relays, timeout: 10000 });
try {
  await bunker.start();
  // The URI contains the connection secret. Share it only with the intended client.
  await remoteClient.connect(bunker.getConnectionString());
  const userPubkey = await remoteClient.getUserPublicKey();

  await using nostr = createClient({
    relays,
    signer: new Nip46Signer(remoteClient),
  });
  const report = await nostr.publishTextNote("Signed remotely via NIP-46!");
  console.log(userPubkey, report.ok, report.event.id);
} finally {
  try {
    await remoteClient.disconnect();
  } finally {
    await bunker.stop();
  }
}
```

## Validation & Security Helpers (`snstr/nip46`)

- `isValidNip46Pubkey`, `isValidNip46PrivateKey`, `isValidNip46EventId`, `isValidNip46Signature`, `isValidNip46EventContent`, `isValidNip46RelayUrl`
- `isValidAuthUrl` and `authDomainWhitelist` option on `NostrRemoteSignerClient` (configure an explicit domain allowlist in production when handling auth challenges)
- `pool?: RelayPool` injection supported on both client and bunker

## Runnable Example & Tests

- [`examples/nip46/remote-signing.ts`](../../examples/nip46/remote-signing.ts)

```bash
npx vitest run tests/nip46
```
