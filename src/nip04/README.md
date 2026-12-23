# NIP-04: Encrypted Direct Messages (Legacy)

> Prefer [NIP-44](../nip44/README.md) (`snstr/nip44`) and [NIP-17](../nip17/README.md) (`snstr/nip17`) for new applications. See [`guides/GUIDE.md`](../../guides/GUIDE.md) and [`guides/llms.txt`](../../guides/llms.txt).

SNSTR 1.0 implements [NIP-04](https://github.com/nostr-protocol/nips/blob/master/04.md) using `@noble/curves` v2 and `@noble/ciphers` v2 synchronously with **zero Node built-ins** and **zero initialization ceremonies** across Node 22+, Bun, Deno, browsers, and React Native.

## Basic Usage

Note the NIP-04 argument order: `(privateKey, publicKey, messageOrCiphertext)`.

```ts
import { generateKeypair } from "snstr/crypto";
import { decrypt, encrypt, getSharedSecret, NIP04DecryptionError } from "snstr/nip04";

const alice = await generateKeypair();
const bob = await generateKeypair();

const encrypted = encrypt(alice.privateKey, bob.publicKey, "Hello Bob!");
const decrypted = decrypt(bob.privateKey, alice.publicKey, encrypted);
const sharedSecret = getSharedSecret(alice.privateKey, bob.publicKey);

try {
  decrypt(bob.privateKey, alice.publicKey, "invalid-payload");
} catch (error) {
  if (error instanceof NIP04DecryptionError) {
    console.error("Decryption failed:", error.message);
  }
}
void [decrypted, sharedSecret];
```

## Migrating to NIP-44

For new applications, use authenticated NIP-44 v2 (`encrypt(plaintext, senderPrivkey, recipientPubkey)`):

```ts
import { generateKeypair } from "snstr/crypto";
import { decrypt, encrypt } from "snstr/nip44";

const alice = await generateKeypair();
const bob = await generateKeypair();
const encrypted = encrypt("Hello Bob!", alice.privateKey, bob.publicKey);
const decrypted = decrypt(encrypted, bob.privateKey, alice.publicKey);
console.log(decrypted);
```

## Runnable Example & Tests

- [`examples/nip04/direct-message.ts`](../../examples/nip04/direct-message.ts)

```bash
npx vitest run tests/nip04
```
