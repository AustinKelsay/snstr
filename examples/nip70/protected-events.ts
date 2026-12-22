/**
 * SNSTR 1.0 — NIP-70 Protected Events
 *
 * Demonstrates adding the `["-"]` protected tag with `withProtectedTag()`,
 * detecting it with `hasProtectedTag()`, and propagating it to replies via
 * `inheritProtectedTag()`.
 *
 * Run: npx tsx examples/nip70/protected-events.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  hasProtectedTag,
  inheritProtectedTag,
  withProtectedTag,
} from "snstr/nip70";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const keys = await generateKeypair();

  try {
    await using client = createClient({
      relays: [relay.url],
      privateKey: keys.privateKey,
    });
    await client.connect();

    // Mark an event as protected so relays should reject unauthorized republishing
    const protectedTags = withProtectedTag([["t", "members-only"]]);
    const parent = (
      await client.publishTextNote("Protected community update", protectedTags)
    ).event;
    console.log("Parent has protected tag:", hasProtectedTag(parent));

    // Propagate protection automatically onto a reply
    const replyTags = inheritProtectedTag(parent, [
      ["e", parent.id, "", "root"],
    ]);
    const reply = (await client.publishTextNote("Protected reply", replyTags))
      .event;
    console.log("Reply tags:", reply.tags);
    console.log("Reply inherited protected tag:", hasProtectedTag(reply));
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
