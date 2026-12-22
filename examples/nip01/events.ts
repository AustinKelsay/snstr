import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createAddressableEvent,
  createSignedEvent,
  validateEvent,
} from "snstr/event";
import { NostrKind } from "snstr/types";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  try {
    const keys = await generateKeypair();
    await using client = createClient({
      relays: [relay.url],
      privateKey: keys.privateKey,
      relayOptions: { autoReconnect: false },
    });

    const now = Math.floor(Date.now() / 1000);

    // Replaceable event (kind 0): newer created_at wins
    await client.publish({
      kind: NostrKind.Metadata,
      content: JSON.stringify({ name: "v1" }),
      tags: [],
      created_at: now - 10,
    });
    await client.publish({
      kind: NostrKind.Metadata,
      content: JSON.stringify({ name: "v2" }),
      tags: [],
      created_at: now,
    });

    // Addressable event (kind 30023 with d-tag)
    const article = await createSignedEvent(
      createAddressableEvent(
        30023,
        "hello-world",
        "# SNSTR 1.0\nClean, modular Nostr.",
        keys.privateKey,
        [["title", "Hello World"]],
      ),
      keys.privateKey,
    );
    console.log("Valid article event:", await validateEvent(article));
    await client.publish(article);

    const latestProfile = await client.fetchOne([
      { kinds: [0], authors: [keys.publicKey] },
    ]);
    const latestArticle = await client.fetchOne([
      { kinds: [30023], authors: [keys.publicKey], "#d": ["hello-world"] },
    ]);

    console.log("Latest profile:", latestProfile?.content);
    console.log("Latest article:", latestArticle?.content.split("\n")[0]);
  } finally {
    await relay.close();
  }
}

await main();
