import { createClient, generateKeypair, LocalKeySigner } from "snstr";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  try {
    const keys = await generateKeypair();

    await using client = createClient({
      relays: [relay.url],
      signer: new LocalKeySigner(keys.privateKey),
      relayOptions: { autoReconnect: false },
    });

    // Publish profile metadata and a text note
    await client.publishMetadata({
      name: "snstr-v1-demo",
      about: "Running SNSTR 1.0!",
    });

    const report = await client.publishTextNote("Hello from SNSTR 1.0!", [
      ["t", "snstr"],
    ]);
    console.log("Published note:", {
      ok: report.ok,
      id: report.event.id,
      accepted: report.accepted,
    });

    // Fetch deduplicated, NIP-01 ordered events
    const notes = await client.fetchMany([
      { kinds: [1], authors: [keys.publicKey], limit: 10 },
    ]);
    console.log(`Fetched ${notes.length} note(s):`, notes[0]?.content);

    // Stream events with AsyncIterable
    for await (const event of client.stream(
      [{ kinds: [0, 1], authors: [keys.publicKey] }],
      { closeOnEose: true },
    )) {
      console.log(`Streamed kind ${event.kind}:`, event.id.slice(0, 12));
    }
  } finally {
    await relay.close();
  }
}

await main();
