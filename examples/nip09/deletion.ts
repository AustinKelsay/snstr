/**
 * SNSTR 1.0 — NIP-09 Event Deletion Requests
 *
 * Demonstrates creating kind 5 deletion requests, parsing targets, and checking
 * whether a deletion request applies to a specific event.
 *
 * Run: npx tsx examples/nip09/deletion.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createDeletionRequest,
  isDeletionRequestForEvent,
  parseDeletionTargets,
} from "snstr/nip09";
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

    // Publish a note we plan to delete
    const noteReport = await client.publishTextNote("Oops, typo in this note");
    const targetEvent = noteReport.event;

    // Build and publish a kind 5 deletion request
    const deletionTemplate = createDeletionRequest(
      {
        ids: [targetEvent.id],
        kinds: [targetEvent.kind],
        content: "Published with a typo",
      },
      keys.publicKey,
    );
    const deletionReport = await client.publish(deletionTemplate);
    const deletionEvent = deletionReport.event;

    console.log("Deletion event ID:", deletionEvent.id);
    console.log("Parsed targets:", parseDeletionTargets(deletionEvent));
    console.log(
      "Matches original note:",
      isDeletionRequestForEvent(deletionEvent, targetEvent),
    );
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
