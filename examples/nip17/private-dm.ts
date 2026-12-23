/**
 * SNSTR 1.0 — NIP-17 Gift-Wrapped Private Direct Messages
 *
 * Demonstrates creating a NIP-17 kind 1059 gift-wrapped DM (using NIP-44 v2
 * encryption and NIP-59 ephemeral sealing), publishing it to a relay, and
 * unwrapping the inner kind 14 rumor as the recipient.
 *
 * Run: npx tsx examples/nip17/private-dm.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createDirectMessage,
  decryptDirectMessage,
  GIFT_WRAP_KIND,
} from "snstr/nip17";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const alice = await generateKeypair();
  const bob = await generateKeypair();

  try {
    await using client = createClient({ relays: [relay.url] });
    await client.connect();

    // Gift wrap uses a random ephemeral sender pubkey for metadata privacy
    const giftWrap = await createDirectMessage(
      "Meet at 19:00 UTC — metadata stays private!",
      alice.privateKey,
      bob.publicKey,
    );
    console.log("Outer gift wrap kind:", giftWrap.kind);
    console.log("Outer pubkey is Alice?:", giftWrap.pubkey === alice.publicKey);

    // Publish the already-signed kind 1059 gift wrap without a client signer
    const report = await client.publish(giftWrap);
    console.log("Published gift wrap:", report.event.id, "ok:", report.ok);
    if (!report.ok) {
      throw new Error("Failed to publish gift wrap to relay");
    }

    // Bob fetches kind 1059 events addressed to his pubkey and decrypts
    const wrapped = await client.fetchMany([
      { kinds: [GIFT_WRAP_KIND], "#p": [bob.publicKey] },
    ]);
    if (wrapped.length === 0) {
      throw new Error("Expected at least one gift wrap event from relay");
    }
    for (const event of wrapped) {
      const rumor = decryptDirectMessage(event, bob.privateKey);
      console.log("Unwrapped rumor kind:", rumor.kind);
      console.log(
        "True sender matches Alice:",
        rumor.pubkey === alice.publicKey,
      );
      console.log("Message:", rumor.content);
    }
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
