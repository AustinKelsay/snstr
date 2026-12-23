/**
 * SNSTR 1.0 — NIP-04 Legacy Direct Messages
 *
 * Demonstrates synchronous universal NIP-04 AES-256-CBC encryption and
 * `client.publishDirectMessage()` over an in-process relay.
 *
 * Note: NIP-04 leaks metadata and is malleable. Prefer NIP-44 (`snstr/nip44`)
 * and NIP-17 (`snstr/nip17`) for new applications.
 *
 * Run: npx tsx examples/nip04/direct-message.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { decrypt, encrypt } from "snstr/nip04";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const alice = await generateKeypair();
  const bob = await generateKeypair();

  try {
    // Direct synchronous encrypt/decrypt
    const payload = encrypt(alice.privateKey, bob.publicKey, "Legacy DM check");
    const decoded = decrypt(bob.privateKey, alice.publicKey, payload);
    console.log("Ciphertext:", payload);
    console.log("Decrypted:", decoded);

    // End-to-end kind 4 DM via NostrClient + LocalKeySigner
    await using client = createClient({
      relays: [relay.url],
      privateKey: alice.privateKey,
    });
    await client.connect();

    const report = await client.publishDirectMessage(
      bob.publicKey,
      "Hello Bob over kind 4 (consider NIP-17 for new apps!)",
    );
    console.log("Published kind 4 event:", report.event.id, "ok:", report.ok);

    const events = await client.fetchMany([
      { kinds: [4], authors: [alice.publicKey], "#p": [bob.publicKey] },
    ]);
    const received = events[0];
    if (received) {
      console.log(
        "Bob decrypted from relay:",
        decrypt(bob.privateKey, received.pubkey, received.content),
      );
    }
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
