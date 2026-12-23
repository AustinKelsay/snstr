import { createClient, type NostrClient } from "../src/nip01/client.js";
import { NostrEvent, RelayEvent } from "../src/types/nostr.js";
import { generateKeypair } from "../src/utils/crypto.js";
import { startEphemeralRelay, stopEphemeralRelay } from "./utils/test-helpers.js";

describe("NostrClient Integration", () => {
  let client: NostrClient;
  let privateKey: string;
  let publicKey: string;
  let relayUrl: string;

  beforeAll(async () => {
    relayUrl = await startEphemeralRelay();
  });

  afterAll(async () => {
    await stopEphemeralRelay();
  });

  beforeEach(async () => {
    const keypair = await generateKeypair();
    privateKey = keypair.privateKey;
    publicKey = keypair.publicKey;

    client = createClient({
      relays: [relayUrl],
      privateKey,
      relayOptions: { autoReconnect: false },
    });
  });

  afterEach(async () => {
    await client.close();
  });

  describe("Connection Management", () => {
    it("should connect and disconnect from relays", async () => {
      const results = await client.connect();
      expect(results.get(relayUrl)).toBe(true);
      await client.close();
    });

    it("should handle connection timeouts gracefully", async () => {
      const timeoutClient = createClient({
        relays: ["ws://10.255.255.255:8080"],
        privateKey,
        relayOptions: { connectionTimeout: 300, autoReconnect: false },
      });

      let errorCount = 0;
      timeoutClient.on(RelayEvent.Error, () => {
        errorCount++;
      });

      const results = await timeoutClient.connect();
      expect(Array.from(results.values()).every((ok) => !ok)).toBe(true);
      expect(errorCount).toBeGreaterThan(0);

      await timeoutClient.close();
    });
  });

  describe("Event Publishing", () => {
    it("should publish text note events", async () => {
      await client.connect();

      const report = await client.publishTextNote("Hello, Nostr!", [
        ["t", "test"],
      ]);
      expect(report.ok).toBe(true);
      expect(report.event.id).toBeDefined();
      expect(report.event.sig).toBeDefined();
      expect(report.event.pubkey).toBe(publicKey);
    });
  });

  describe("Event Subscription", () => {
    it("should receive events matching filters", async () => {
      await client.connect();

      const content = "Test note for subscription";
      await client.publishTextNote(content, [["t", "test"]]);

      const events: NostrEvent[] = [];
      let eose = false;
      const sub = await client.subscribe(
        [{ authors: [publicKey], kinds: [1], limit: 10 }],
        {
          onEvent: (event) => events.push(event),
          onEose: () => {
            eose = true;
          },
        },
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      sub.close();

      expect(eose).toBe(true);
      expect(events.length).toBeGreaterThan(0);
      expect(events[0].pubkey).toBe(publicKey);
      expect(events[0].content).toBe(content);
    });

    it("should handle multiple concurrent subscriptions", async () => {
      await client.connect();

      await client.publishTextNote("Test note 1", [["t", "test"]]);
      await client.publishTextNote("Test note 2", [["t", "different"]]);

      const events1: NostrEvent[] = [];
      const events2: NostrEvent[] = [];

      const sub1 = await client.subscribe(
        [{ authors: [publicKey], kinds: [1], "#t": ["test"], limit: 10 }],
        { onEvent: (event) => events1.push(event) },
      );

      const sub2 = await client.subscribe(
        [{ authors: [publicKey], kinds: [1], "#t": ["different"], limit: 10 }],
        { onEvent: (event) => events2.push(event) },
      );

      await new Promise((resolve) => setTimeout(resolve, 150));

      sub1.close();
      sub2.close();

      expect(events1.length).toBe(1);
      expect(events2.length).toBe(1);
    });
  });
});
