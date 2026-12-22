import { createClient, type NostrClient } from "../../src/nip01/client.js";
import { createSignedEvent } from "../../src/nip01/event.js";
import { generateKeypair } from "../../src/utils/crypto.js";
import { NostrRelay } from "../../src/testing/index.js";
import { createSearchFilter } from "../../src/nip50/index.js";
import { Filter } from "../../src/types/nostr.js";

describe("NIP-50 Search Filter", () => {
  let relay: NostrRelay;
  let client: NostrClient;
  let keys: { privateKey: string; publicKey: string };

  beforeAll(async () => {
    relay = new NostrRelay(0);
    await relay.start();

    keys = await generateKeypair();
    client = createClient({
      relays: [relay.url],
      privateKey: keys.privateKey,
      relayOptions: { autoReconnect: false },
    });
    await client.connect();
  });

  afterAll(async () => {
    await client.close();
    await relay.close();
  });

  test("search field should be usable in Filter type", () => {
    const filter: Filter = { search: "nostr" };
    expect(filter.search).toBe("nostr");
  });

  test("should return events matching search query", async () => {
    const event1 = await createSignedEvent(
      {
        pubkey: keys.publicKey,
        kind: 1,
        content: "hello nostr world",
        tags: [],
        created_at: Math.floor(Date.now() / 1000),
      },
      keys.privateKey,
    );

    const event2 = await createSignedEvent(
      {
        pubkey: keys.publicKey,
        kind: 1,
        content: "another note",
        tags: [],
        created_at: Math.floor(Date.now() / 1000),
      },
      keys.privateKey,
    );

    await client.publish(event1);
    await client.publish(event2);

    const events = await client.fetchMany([createSearchFilter("nostr")]);
    expect(events.length).toBe(1);
    expect(events[0].id).toBe(event1.id);
  });

  test("search should be case insensitive", async () => {
    const event = await createSignedEvent(
      {
        pubkey: keys.publicKey,
        kind: 1,
        content: "Case Insensitive Search",
        tags: [],
        created_at: Math.floor(Date.now() / 1000),
      },
      keys.privateKey,
    );

    await client.publish(event);

    const events = await client.fetchMany([createSearchFilter("search")]);
    expect(events.some((e) => e.id === event.id)).toBe(true);
  });
});
