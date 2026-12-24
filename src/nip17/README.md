# NIP-17: Private Direct Messages (Gift Wrap)

> See the interactive gift-wrap playground & onion diagram in [`guides/index.html`](../../guides/index.html) and [`guides/GUIDE.md`](../../guides/GUIDE.md).

This module implements [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) using NIP-44 v2 encryption and NIP-59 gift wrapping (`snstr/nip17`). All crypto runs synchronously and universally with zero initialization steps.

## Overview

- Builds an unsigned `kind 14` rumor (`DM_KIND`) for the message content
- Encrypts and wraps the rumor into a signed `kind 13` seal (`SEAL_KIND`) using the sender's key and a randomized timestamp
- Encrypts and wraps the seal into a signed `kind 1059` gift wrap (`GIFT_WRAP_KIND`) using a random ephemeral key
- `decryptDirectMessage()` verifies the seal signature and checks `rumor.pubkey === seal.pubkey` to prevent sender spoofing

## Basic Usage

```ts
import { generateKeypair } from "snstr/crypto";
import { createDirectMessage, decryptDirectMessage } from "snstr/nip17";

const alice = await generateKeypair();
const bob = await generateKeypair();

const wrapped = await createDirectMessage("hello", alice.privateKey, bob.publicKey);
const rumor = decryptDirectMessage(wrapped, bob.privateKey);
console.log(rumor.kind, rumor.pubkey === alice.publicKey, rumor.content);
```

## Runnable Example & Tests

- [`examples/nip17/private-dm.ts`](../../examples/nip17/private-dm.ts)

```bash
npx vitest run tests/nip17
```
