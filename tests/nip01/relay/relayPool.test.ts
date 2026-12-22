import {
  RelayPool,
  RemoveRelayResult,
  type PublishReport,
} from "../../../src/nip01/relayPool.js";
import { NostrRelay } from "../../../src/testing/index.js";
import { generateKeypair } from "../../../src/utils/crypto.js";
import {
  createAddressableEvent,
  createSignedEvent,
  createTextNote,
} from "../../../src/nip01/event.js";
import { NostrKind, type NostrEvent } from "../../../src/types/nostr.js";

describe("RelayPool (v1.0 canonical coordinator)", () => {
  let relay1: NostrRelay;
  let relay2: NostrRelay;
  let pool: RelayPool;

  beforeEach(async () => {
    relay1 = new NostrRelay(0);
    relay2 = new NostrRelay(0);
    await relay1.start();
    await relay2.start();
    pool = new RelayPool([relay1.url, relay2.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 1000 },
    });
  });

  afterEach(async () => {
    await pool.close();
    await relay1.close();
    await relay2.close();
  });

  test("normalizes URLs and deduplicates relays via RelayRegistry", () => {
    const r1 = pool.addRelay("WSS://Relay.Example.COM/");
    const r2 = pool.addRelay("wss://relay.example.com");
    expect(r1).toBe(r2);
    expect(r1.url).toBe("wss://relay.example.com");

    expect(pool.removeRelay("wss://relay.example.com/")).toBe(
      RemoveRelayResult.Removed,
    );
    expect(pool.removeRelay("wss://relay.example.com")).toBe(
      RemoveRelayResult.NotFound,
    );
    expect(pool.removeRelay("http://not-websocket.com")).toBe(
      RemoveRelayResult.InvalidUrl,
    );
  });

  test("publish returns structured PublishReport and succeeds on partial relay outage", async () => {
    const keys = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("hello pool v1", keys.privateKey),
      keys.privateKey,
    );

    const deadRelay = "ws://127.0.0.1:1";
    const report: PublishReport = await pool.publish(
      [relay1.url, deadRelay, relay2.url],
      note,
      { timeout: 1000, minSuccess: 2 },
    );

    expect(report.ok).toBe(true);
    expect(report.event.id).toBe(note.id);
    expect(report.accepted.sort()).toEqual([relay1.url, relay2.url].sort());
    expect(report.failed.has(deadRelay)).toBe(true);
    expect(report.results.get(relay1.url)?.success).toBe(true);
  });

  test("subscribe deduplicates cross-relay events and tolerates failing relays", async () => {
    const keys = await generateKeypair();
    const note = await createSignedEvent(
      createTextNote("dedup me", keys.privateKey),
      keys.privateKey,
    );
    await pool.publish([relay1.url, relay2.url], note);

    const received: NostrEvent[] = [];
    const errors: Array<{ relay: string; error: Error }> = [];
    let eoseCalled = 0;

    const handle = await pool.subscribe(
      [relay1.url, "ws://127.0.0.1:1", relay2.url],
      [{ kinds: [1], authors: [keys.publicKey] }],
      {
        onEvent: (event) => received.push(event),
        onEose: () => {
          eoseCalled++;
        },
        onError: (relay, error) => errors.push({ relay, error }),
      },
    );

    await new Promise((r) => setTimeout(r, 150));
    handle.close();
    await handle.closed;

    expect(received).toHaveLength(1);
    expect(received[0].id).toBe(note.id);
    expect(eoseCalled).toBe(1);
    expect(errors.some((e) => e.relay === "ws://127.0.0.1:1")).toBe(true);
  });

  test("stream yields deduplicated events as AsyncIterable and closes on EOSE", async () => {
    const keys = await generateKeypair();
    const ev1 = await createSignedEvent(
      createTextNote("stream 1", keys.privateKey),
      keys.privateKey,
    );
    const ev2 = await createSignedEvent(
      createTextNote("stream 2", keys.privateKey),
      keys.privateKey,
    );
    await pool.publish([relay1.url, relay2.url], ev1);
    await pool.publish([relay1.url, relay2.url], ev2);

    const streamed: NostrEvent[] = [];
    for await (const event of pool.stream(
      [relay1.url, relay2.url],
      [{ kinds: [1], authors: [keys.publicKey] }],
      { closeOnEose: true },
    )) {
      streamed.push(event);
    }

    expect(streamed.map((e) => e.id).sort()).toEqual([ev1.id, ev2.id].sort());
  });

  test("fetchMany resolves replaceable/addressable winners and sorts deterministically", async () => {
    const keys = await generateKeypair();
    const now = Math.floor(Date.now() / 1000);
    const olderProfile = await createSignedEvent(
      {
        pubkey: keys.publicKey,
        kind: NostrKind.Metadata,
        created_at: now - 100,
        tags: [],
        content: JSON.stringify({ name: "old" }),
      },
      keys.privateKey,
    );
    const newerProfile = await createSignedEvent(
      {
        pubkey: keys.publicKey,
        kind: NostrKind.Metadata,
        created_at: now - 50,
        tags: [],
        content: JSON.stringify({ name: "new" }),
      },
      keys.privateKey,
    );

    const addrOld = await createSignedEvent(
      {
        ...createAddressableEvent(30023, "post-1", "v1", keys.privateKey),
        created_at: now - 80,
      },
      keys.privateKey,
    );
    const addrNew = await createSignedEvent(
      {
        ...createAddressableEvent(30023, "post-1", "v2", keys.privateKey),
        created_at: now - 20,
      },
      keys.privateKey,
    );

    const r1 = await pool.publish([relay1.url], olderProfile);
    const r2 = await pool.publish([relay2.url], newerProfile);
    const r3 = await pool.publish([relay1.url], addrOld);
    const r4 = await pool.publish([relay2.url], addrNew);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(r4.ok).toBe(true);

    const profiles = await pool.fetchMany(
      [relay1.url, relay2.url],
      [{ kinds: [0], authors: [keys.publicKey] }],
    );
    expect(profiles).toHaveLength(1);
    expect(profiles[0].id).toBe(newerProfile.id);

    const latestAddr = await pool.fetchOne(
      [relay1.url, relay2.url],
      [{ kinds: [30023], authors: [keys.publicKey], "#d": ["post-1"] }],
    );
    expect(latestAddr?.id).toBe(addrNew.id);
  });

  test("subscribe and fetchMany respect AbortSignal cancellation", async () => {
    const controller = new AbortController();
    controller.abort();

    const fetched = await pool.fetchMany([relay1.url], [{ kinds: [1] }], {
      signal: controller.signal,
    });
    expect(fetched).toEqual([]);

    const handle = await pool.subscribe([relay1.url], [{ kinds: [1] }], {
      signal: controller.signal,
      onEvent: () => {},
    });
    await expect(handle.closed).resolves.toBeUndefined();
    expect(handle.relays).toEqual([]);
  });
});
