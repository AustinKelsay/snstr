/**
 * SNSTR 1.0 — NIP-10 Threads, Replies, and Quotes
 *
 * Demonstrates building marked `e` reply tags, quote tags, and parsing thread
 * references back out of signed events.
 *
 * Run: npx tsx examples/nip10/threads.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createQuoteTag,
  createReplyTags,
  parseThreadReferences,
} from "snstr/nip10";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const alice = await generateKeypair();
  const bob = await generateKeypair();

  try {
    await using aliceClient = createClient({
      relays: [relay.url],
      privateKey: alice.privateKey,
    });
    await using bobClient = createClient({
      relays: [relay.url],
      privateKey: bob.privateKey,
    });
    await aliceClient.connect();
    await bobClient.connect();

    // 1. Alice publishes root note
    const root = (await aliceClient.publishTextNote("SNSTR 1.0 thread root"))
      .event;

    // 2. Bob replies to root
    const replyTags = createReplyTags({
      id: root.id,
      relay: relay.url,
      pubkey: alice.publicKey,
    });
    const reply1 = (
      await bobClient.publishTextNote("First reply!", [
        ...replyTags,
        ["p", alice.publicKey],
      ])
    ).event;

    // 3. Alice replies to Bob's reply and quotes another event
    const nestedTags = [
      ...createReplyTags(
        { id: root.id, relay: relay.url, pubkey: alice.publicKey },
        { id: reply1.id, relay: relay.url, pubkey: bob.publicKey },
      ),
      createQuoteTag({ id: reply1.id, relay: relay.url }),
      ["p", bob.publicKey],
    ];
    const reply2 = (
      await aliceClient.publishTextNote("Nested reply quoting you!", nestedTags)
    ).event;

    console.log("Reply 1 parsed:", parseThreadReferences(reply1));
    console.log("Reply 2 parsed:", parseThreadReferences(reply2));
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
