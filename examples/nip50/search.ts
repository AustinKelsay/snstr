/**
 * SNSTR 1.0 — NIP-50 Relay Search Filters
 *
 * Demonstrates constructing NIP-50 search filters with `createSearchFilter()`
 * and querying with `NostrClient.fetchMany()`.
 *
 * Run: npx tsx examples/nip50/search.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { createSearchFilter } from "snstr/nip50";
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

    await client.publishTextNote("Building decentralized apps with SNSTR 1.0");
    await client.publishTextNote("Lightning zaps and Nostr Wallet Connect");

    const filter = createSearchFilter("SNSTR", {
      kinds: [1],
      authors: [keys.publicKey],
      limit: 10,
    });
    console.log("Constructed NIP-50 filter:", filter);

    const results = await client.fetchMany([filter]);
    console.log(`Matched ${results.length} event(s):`);
    for (const ev of results) {
      console.log(" -", ev.content);
    }
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
