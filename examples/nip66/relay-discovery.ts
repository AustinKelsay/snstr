/**
 * SNSTR 1.0 — NIP-66 Relay Discovery & Liveness Monitoring
 *
 * Demonstrates creating and parsing kind 30166 relay discovery events and
 * kind 10166 relay monitor announcements.
 *
 * Run: npx tsx examples/nip66/relay-discovery.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createRelayDiscoveryEvent,
  createRelayMonitorAnnouncement,
  parseRelayDiscoveryEvent,
  parseRelayMonitorAnnouncement,
} from "snstr/nip66";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const monitor = await generateKeypair();

  try {
    await using client = createClient({
      relays: [relay.url],
      privateKey: monitor.privateKey,
    });
    await client.connect();

    // 1. Announce the relay monitor (kind 10166)
    const announcement = (
      await client.publish(
        createRelayMonitorAnnouncement(
          {
            frequency: 3600,
            checks: ["open", "read", "write", "nip11"],
            timeouts: [{ test: "open", value: 5000 }],
            geohash: "9q8yy",
          },
          monitor.publicKey,
        ),
      )
    ).event;

    // 2. Publish a relay discovery observation (kind 30166)
    const discovery = (
      await client.publish(
        createRelayDiscoveryEvent(
          {
            relay: "wss://relay.example.com",
            network: "clearnet",
            supportedNips: [1, 11, 42, 50, 65],
            requirements: ["!payment"],
            topics: ["nostr", "bitcoin"],
            rttOpen: 42,
            rttRead: 68,
            rttWrite: 75,
          },
          monitor.publicKey,
        ),
      )
    ).event;

    console.log(
      "Parsed monitor announcement:",
      parseRelayMonitorAnnouncement(announcement),
    );
    console.log("Parsed relay discovery:", parseRelayDiscoveryEvent(discovery));
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
