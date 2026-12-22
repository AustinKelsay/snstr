import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { Relay } from "snstr/relay";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relayServer = new NostrRelay(0);
  await relayServer.start();

  try {
    // Per-instance WebSocket injection (no global mutation)
    const singleRelay = new Relay(relayServer.url, {
      autoReconnect: false,
      webSocket: globalThis.WebSocket,
    });
    await singleRelay.connect();
    console.log("Relay connected with status:", singleRelay.status);
    singleRelay.disconnect();

    // Per-client rate limiting
    const keys = await generateKeypair();
    await using client = createClient({
      relays: [relayServer.url],
      privateKey: keys.privateKey,
      relayOptions: { autoReconnect: false },
      rateLimits: {
        publish: { limit: 2, windowMs: 60_000 },
      },
    });

    await client.publishTextNote("Note 1");
    await client.publishTextNote("Note 2");

    try {
      await client.publishTextNote("Note 3 (rate limited)");
    } catch (error) {
      console.log("Rate limiter caught:", (error as Error).message);
    }
  } finally {
    await relayServer.close();
  }
}

await main();
