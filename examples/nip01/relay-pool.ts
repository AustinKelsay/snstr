import { RelayPool } from "snstr/pool";
import { generateKeypair } from "snstr/crypto";
import { createSignedEvent, createTextNote } from "snstr/event";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay1 = new NostrRelay(0);
  const relay2 = new NostrRelay(0);
  await Promise.all([relay1.start(), relay2.start()]);

  try {
    const keys = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("Multi-relay resilient publish!", keys.privateKey),
      keys.privateKey,
    );

    await using pool = new RelayPool([relay1.url, relay2.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 1000 },
    });

    // Publish tolerates partial relay outages and returns a structured PublishReport
    const report = await pool.publish(
      [relay1.url, "ws://127.0.0.1:1", relay2.url],
      note,
      { minSuccess: 2 },
    );
    console.log("Publish report:", {
      ok: report.ok,
      accepted: report.accepted,
      failedRelays: Array.from(report.failed.keys()),
    });

    // Deduplicated fetch across relays with AbortSignal support
    const controller = new AbortController();
    const events = await pool.fetchMany(
      [relay1.url, relay2.url],
      [{ kinds: [1], authors: [keys.publicKey] }],
      { signal: controller.signal },
    );
    console.log("Deduplicated events:", events.length);
  } finally {
    await Promise.all([relay1.close(), relay2.close()]);
  }
}

await main();
