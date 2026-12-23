import { Relay } from "../../src/nip01/relay.js";
import { RelayPool } from "../../src/nip01/relayPool.js";
import {
  createAddressableEvent,
  createEvent,
  createSignedEvent,
} from "../../src/nip01/event.js";
import { fetchRelayInformation } from "../../src/nip11/index.js";
import { createSignedAuthEvent } from "../../src/nip42/index.js";
import {
  NostrKind,
  RelayEvent,
  type NostrEvent,
} from "../../src/types/nostr.js";
import { NostrRelay } from "../../src/testing/index.js";
import { generateKeypair } from "../../src/utils/crypto.js";

async function createTiePair(
  kind: number,
  privateKey: string,
  pubkey: string,
  tags: string[][] = [],
): Promise<{ smaller: NostrEvent; larger: NostrEvent }> {
  const fixedTs = Math.floor(Date.now() / 1000);
  const contentA =
    kind === NostrKind.Metadata
      ? JSON.stringify({ name: "tie-candidate-alpha" })
      : "tie-candidate-alpha";
  const contentB =
    kind === NostrKind.Metadata
      ? JSON.stringify({ name: "tie-candidate-beta" })
      : "tie-candidate-beta";
  const ev1 = await createSignedEvent(
    createEvent({ kind, tags, content: contentA, created_at: fixedTs }, pubkey),
    privateKey,
  );
  const ev2 = await createSignedEvent(
    createEvent({ kind, tags, content: contentB, created_at: fixedTs }, pubkey),
    privateKey,
  );
  return ev1.id < ev2.id
    ? { smaller: ev1, larger: ev2 }
    : { smaller: ev2, larger: ev1 };
}

describe("NostrRelay NIP-01 tie-breaker, NIP-11, NIP-42, and fault hooks", () => {
  test("NIP-01 tie-breaker retains lexicographically smaller id for replaceable events in both arrival orders", async () => {
    const keys = await generateKeypair();
    const { smaller, larger } = await createTiePair(
      NostrKind.Metadata,
      keys.privateKey,
      keys.publicKey,
    );

    // Order 1: larger first, then smaller -> smaller must replace larger
    const relayA = new NostrRelay(0);
    await relayA.start();
    const poolA = new RelayPool([relayA.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 1000 },
    });
    try {
      expect((await poolA.publish([relayA.url], larger)).ok).toBe(true);
      expect((await poolA.publish([relayA.url], smaller)).ok).toBe(true);
      expect(relayA.cache).toHaveLength(1);
      expect(relayA.cache[0].id).toBe(smaller.id);

      const fetched = await poolA.fetchMany(
        [relayA.url],
        [{ kinds: [0], authors: [keys.publicKey] }],
      );
      expect(fetched).toHaveLength(1);
      expect(fetched[0].id).toBe(smaller.id);
    } finally {
      await poolA.close();
      await relayA.close();
    }

    // Order 2: smaller first, then larger -> smaller must stay retained
    const relayB = new NostrRelay(0);
    await relayB.start();
    const poolB = new RelayPool([relayB.url], {
      relayOptions: { autoReconnect: false, connectionTimeout: 1000 },
    });
    try {
      expect((await poolB.publish([relayB.url], smaller)).ok).toBe(true);
      expect((await poolB.publish([relayB.url], larger)).ok).toBe(true);
      expect(relayB.cache).toHaveLength(1);
      expect(relayB.cache[0].id).toBe(smaller.id);
    } finally {
      await poolB.close();
      await relayB.close();
    }
  });

  test("NIP-01 tie-breaker retains lexicographically smaller id for addressable events and sorts equal-timestamp regular events ascending by id", async () => {
    const keys = await generateKeypair();
    const fixedTs = Math.floor(Date.now() / 1000);
    const addr1 = await createSignedEvent(
      {
        ...createAddressableEvent(30023, "slug-tie", "v1", keys.privateKey),
        created_at: fixedTs,
      },
      keys.privateKey,
    );
    const addr2 = await createSignedEvent(
      {
        ...createAddressableEvent(30023, "slug-tie", "v2", keys.privateKey),
        created_at: fixedTs,
      },
      keys.privateKey,
    );
    const [smallerAddr, largerAddr] =
      addr1.id < addr2.id ? [addr1, addr2] : [addr2, addr1];

    const regularTie = await createTiePair(
      NostrKind.ShortNote,
      keys.privateKey,
      keys.publicKey,
    );

    const relay = new NostrRelay(0);
    try {
      relay.store(largerAddr);
      relay.store(smallerAddr);
      relay.store(largerAddr); // re-store larger must not overwrite smaller

      const storedAddressable = relay.cache.filter((e) => e.kind === 30023);
      expect(storedAddressable).toHaveLength(1);
      expect(storedAddressable[0].id).toBe(smallerAddr.id);

      relay.store(regularTie.larger);
      relay.store(regularTie.smaller);
      const storedNotes = relay.cache.filter((e) => e.kind === 1);
      expect(storedNotes.map((e) => e.id)).toEqual([
        regularTie.smaller.id,
        regularTie.larger.id,
      ]);
    } finally {
      await relay.close();
    }
  });

  test("NIP-42 requireAuth challenges on connect, blocks unauthenticated REQ/EVENT, validates AUTH, and allows after auth", async () => {
    const keys = await generateKeypair();
    const relay = new NostrRelay(0, { requireAuth: true });
    await relay.start();

    const client = new Relay(relay.url, {
      autoReconnect: false,
      connectionTimeout: 1000,
    });

    try {
      const challengePromise = new Promise<string>((resolve) => {
        client.on(RelayEvent.Auth, (challenge) => resolve(challenge));
      });
      expect(await client.connect()).toBe(true);
      const challenge = await challengePromise;
      expect(challenge.length).toBeGreaterThan(0);

      // Unauthenticated EVENT is rejected with auth-required:
      const note = await createSignedEvent(
        createEvent(
          {
            kind: 1,
            tags: [],
            content: "requires auth",
            created_at: Math.floor(Date.now() / 1000),
          },
          keys.publicKey,
        ),
        keys.privateKey,
      );
      const rejectedPublish = await client.publish(note, { timeout: 1000 });
      expect(rejectedPublish.success).toBe(false);
      expect(rejectedPublish.reason).toContain("auth-required:");

      // Unauthenticated REQ is rejected with CLOSED auth-required:
      const closedMessage = new Promise<string>((resolve) => {
        client.on(RelayEvent.Closed, (_subId, message) => resolve(message));
      });
      client.subscribe([{ kinds: [1] }], () => {});
      expect(await closedMessage).toContain("auth-required:");

      // Invalid AUTH (wrong challenge) is rejected
      const badAuth = await createSignedAuthEvent(
        "wrong-challenge",
        relay.url,
        keys.privateKey,
      );
      const badAuthRes = await client.authenticate(badAuth, { timeout: 1000 });
      expect(badAuthRes.success).toBe(false);

      // Valid AUTH succeeds
      const goodAuth = await createSignedAuthEvent(
        challenge,
        relay.url,
        keys.privateKey,
      );
      const goodAuthRes = await client.authenticate(goodAuth, {
        timeout: 1000,
      });
      expect(goodAuthRes.success).toBe(true);

      // Authenticated EVENT and REQ now succeed
      const acceptedPublish = await client.publish(note, { timeout: 1000 });
      expect(acceptedPublish.success).toBe(true);

      const received: NostrEvent[] = [];
      await new Promise<void>((resolve) => {
        client.subscribe(
          [{ ids: [note.id] }],
          (ev) => received.push(ev),
          resolve,
        );
      });
      expect(received.map((e) => e.id)).toEqual([note.id]);
    } finally {
      client.disconnect();
      await relay.close();
    }
  });

  test("serves NIP-11 JSON info document over HTTP with Accept: application/nostr+json", async () => {
    const relay = new NostrRelay(0, {
      requireAuth: true,
      relayInfo: {
        name: "SNSTR Custom Test Relay",
        description: "NIP-11 test instance",
      },
    });
    await relay.start();

    try {
      const info = await fetchRelayInformation(relay.url, { useCache: false });
      expect(info).not.toBeNull();
      expect(info?.name).toBe("SNSTR Custom Test Relay");
      expect(info?.description).toBe("NIP-11 test instance");
      expect(info?.supported_nips).toContain(11);
      expect(info?.supported_nips).toContain(42);
      expect(info?.limitation?.auth_required).toBe(true);

      // Plain HTTP GET without NIP-11 Accept header returns 426 Upgrade Required
      const httpUrl = relay.url.replace(/^ws:/, "http:");
      const plainRes = await fetch(httpUrl, {
        headers: { Accept: "text/html" },
      });
      expect(plainRes.status).toBe(426);
    } finally {
      await relay.close();
    }
  });

  test("programmable fault hooks: delayEoseMs, rejectEventsWith, closeSubscriptionsWith, dropOnNextMessage, sendMalformedFrame", async () => {
    const keys = await generateKeypair();
    const relay = new NostrRelay(0, {
      delayEoseMs: 80,
      rejectEventsWith: "rate-limited: slow down",
    });
    await relay.start();
    const client = new Relay(relay.url, {
      autoReconnect: false,
      connectionTimeout: 1000,
    });

    try {
      expect(await client.connect()).toBe(true);

      // 1. delayEoseMs
      const start = Date.now();
      await new Promise<void>((resolve) => {
        const subId = client.subscribe(
          [{ kinds: [1] }],
          () => {},
          () => {
            client.unsubscribe(subId);
            resolve();
          },
        );
      });
      expect(Date.now() - start).toBeGreaterThanOrEqual(65);

      // 2. rejectEventsWith (string)
      const note = await createSignedEvent(
        createEvent(
          {
            kind: 1,
            tags: [],
            content: "fault hook note",
            created_at: Math.floor(Date.now() / 1000),
          },
          keys.publicKey,
        ),
        keys.privateKey,
      );
      const rejected = await client.publish(note, { timeout: 1000 });
      expect(rejected.success).toBe(false);
      expect(rejected.reason).toBe("rate-limited: slow down");

      // 3. closeSubscriptionsWith
      relay.setFaults({
        delayEoseMs: 0,
        rejectEventsWith: undefined,
        closeSubscriptionsWith: "restricted: read denied",
      });
      const closedPromise = new Promise<string>((resolve) => {
        client.on(RelayEvent.Closed, (_subId, reason) => resolve(reason));
      });
      client.subscribe([{ kinds: [1] }], () => {});
      expect(await closedPromise).toBe("restricted: read denied");

      // 4. sendMalformedFrame (imperative)
      relay.clearFaults();
      const errorPromise = new Promise<unknown>((resolve) => {
        client.on(RelayEvent.Error, (_url, err) => resolve(err));
      });
      relay.sendMalformedFrame("{broken-json-frame");
      expect(await errorPromise).toBeInstanceOf(Error);

      // 5. dropOnNextMessage (one-shot disconnect, then clean reconnect)
      relay.setFaults({ dropOnNextMessage: true });
      const disconnected = new Promise<void>((resolve) => {
        client.on(RelayEvent.Disconnect, () => resolve());
      });
      const droppedPublish = await client.publish(note, { timeout: 1000 });
      await disconnected;
      expect(droppedPublish.success).toBe(false);

      // Reconnect after one-shot drop succeeds and publishes cleanly
      expect(await client.connect()).toBe(true);
      const accepted = await client.publish(note, { timeout: 1000 });
      expect(accepted.success).toBe(true);
    } finally {
      client.disconnect();
      await relay.close();
    }
  });

  test("same-ID REQ replacement immediately retires prior subscription and cancels pending delayed EOSE", async () => {
    const relay = new NostrRelay(0, { delayEoseMs: 180 });
    await relay.start();

    const ws = new WebSocket(relay.url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", (err) => reject(err), { once: true });
    });

    const frames: Array<{ elapsed: number; msg: unknown[] }> = [];
    const started = Date.now();
    ws.addEventListener("message", (evt) => {
      frames.push({
        elapsed: Date.now() - started,
        msg: JSON.parse(String(evt.data)),
      });
    });

    try {
      // 1. Replacement refused via closeSubscriptionsWith retires old sub and suppresses its pending EOSE
      ws.send(JSON.stringify(["REQ", "feed", { kinds: [1] }]));
      await new Promise((r) => setTimeout(r, 50));
      relay.setFaults({
        delayEoseMs: 180,
        closeSubscriptionsWith: "restricted: replacement refused",
      });
      ws.send(JSON.stringify(["REQ", "feed", { kinds: [2] }]));
      await new Promise((r) => setTimeout(r, 220));

      expect(relay.subs.size).toBe(0);
      expect(frames.map((f) => f.msg)).toEqual([
        ["CLOSED", "feed", "restricted: replacement refused"],
      ]);

      // 2. Accepted replacement with longer delay cancels prior timer and emits only one EOSE
      frames.length = 0;
      relay.setFaults({ delayEoseMs: 120, closeSubscriptionsWith: undefined });
      ws.send(JSON.stringify(["REQ", "feed", { kinds: [0] }]));
      await new Promise((r) => setTimeout(r, 40));
      relay.setFaults({ delayEoseMs: 260, closeSubscriptionsWith: undefined });
      const replacedAt = Date.now() - started;
      ws.send(JSON.stringify(["REQ", "feed", { kinds: [1] }]));
      await new Promise((r) => setTimeout(r, 340));

      expect(frames.map((f) => f.msg)).toEqual([["EOSE", "feed"]]);
      expect(frames[0].elapsed).toBeGreaterThanOrEqual(replacedAt + 220);
    } finally {
      ws.close();
      await relay.close();
    }
  });
});
