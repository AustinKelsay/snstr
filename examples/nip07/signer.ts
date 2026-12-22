/**
 * SNSTR 1.0 — NIP-07 Browser Extension Signer Composition
 *
 * Demonstrates wrapping a NIP-07 provider (`window.nostr` in browsers, or an
 * injected `Nip07Provider` in tests/Node) with `Nip07Signer` and passing it
 * directly into `createClient()`.
 *
 * Run: npx tsx examples/nip07/signer.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { createSignedEvent } from "snstr/event";
import { decrypt as nip44Decrypt, encrypt as nip44Encrypt } from "snstr/nip44";
import {
  getSignerCapabilities,
  Nip07Signer,
  type Nip07Provider,
} from "snstr/signer";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const keys = await generateKeypair();
  const peer = await generateKeypair();

  // Simulated browser extension implementing the NIP-07 interface.
  // In a browser, simply do: `new Nip07Signer()` (uses `window.nostr`).
  const extensionProvider: Nip07Provider = {
    async getPublicKey() {
      return keys.publicKey;
    },
    async signEvent(template) {
      return createSignedEvent(
        {
          pubkey: keys.publicKey,
          kind: template.kind,
          content: template.content,
          tags: template.tags ?? [],
          created_at: template.created_at ?? Math.floor(Date.now() / 1000),
        },
        keys.privateKey,
      );
    },
    nip44: {
      async encrypt(pubkey, plaintext) {
        return nip44Encrypt(plaintext, keys.privateKey, pubkey);
      },
      async decrypt(pubkey, ciphertext) {
        return nip44Decrypt(ciphertext, keys.privateKey, pubkey);
      },
    },
  };

  try {
    const signer = new Nip07Signer(extensionProvider);
    console.log("Signer capabilities:", getSignerCapabilities(signer));

    await using client = createClient({
      relays: [relay.url],
      signer,
    });
    await client.connect();

    const report = await client.publishTextNote("Signed via Nip07Signer!");
    console.log("Published event ID:", report.event.id, "ok:", report.ok);

    const encrypted = await signer.nip44!.encrypt(
      peer.publicKey,
      "Extension secret",
    );
    const decrypted = nip44Decrypt(encrypted, peer.privateKey, keys.publicKey);
    console.log("NIP-44 round-trip via signer:", decrypted);
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
