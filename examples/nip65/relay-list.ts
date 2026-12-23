/**
 * SNSTR 1.0 — NIP-65 Relay List Metadata
 *
 * Demonstrates creating a kind 10002 relay list event, publishing it via
 * `NostrClient`, and extracting read/write relay sets.
 *
 * Run: npx tsx examples/nip65/relay-list.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createRelayListEvent,
  getReadRelays,
  getWriteRelays,
  parseRelayList,
  RELAY_LIST_KIND,
  type RelayListEvent,
} from "snstr/nip65";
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

    const template = createRelayListEvent([
      { url: "wss://relay.damus.io", read: true, write: true },
      { url: "wss://nos.lol", read: true, write: false },
      { url: "wss://outbox.example.com", read: false, write: true },
    ]);

    const published = (await client.publish(template)).event;
    console.log("Published kind 10002 event:", published.id);

    const fetched = await client.fetchOne([
      { kinds: [RELAY_LIST_KIND], authors: [keys.publicKey] },
    ]);
    if (fetched) {
      const relayListEvent = fetched as RelayListEvent;
      console.log("Parsed entries:", parseRelayList(relayListEvent));
      console.log("Read relays:", getReadRelays(relayListEvent));
      console.log("Write relays:", getWriteRelays(relayListEvent));
    }
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
