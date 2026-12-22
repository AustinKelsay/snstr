import { createClient, NostrClient } from "../../src/nip01/client.js";
import { Relay } from "../../src/nip01/relay.js";
import {
  LocalKeySigner,
  Nip07Signer,
  Nip46Signer,
} from "../../src/signer/index.js";
import { decrypt as decryptNIP04 } from "../../src/nip04/index.js";
import { NostrRelay } from "../../src/testing/index.js";
import {
  RelayEvent,
  RelayStatus,
  type EventTemplate,
  type NostrEvent,
  type RelayInterface,
} from "../../src/types/nostr.js";
import { generateKeypair } from "../../src/utils/crypto.js";
import { createSignedEvent } from "../../src/nip01/event.js";
import { SecurityValidationError } from "../../src/utils/security-validator.js";

describe("SNSTR 1.0 NostrClient & Relay contracts", () => {
  let relay1: NostrRelay;
  let relay2: NostrRelay;

  beforeEach(async () => {
    relay1 = new NostrRelay(0);
    relay2 = new NostrRelay(0);
    await relay1.start();
    await relay2.start();
  });

  afterEach(async () => {
    await relay1.close();
    await relay2.close();
  });

  test("Relay strictly satisfies RelayInterface and tracks RelayStatus", async () => {
    const relay: RelayInterface = new Relay(relay1.url, {
      autoReconnect: false,
    });

    expect(relay.url).toBe(relay1.url);
    expect(relay.status).toBe(RelayStatus.DISCONNECTED);

    await expect(relay.connect()).resolves.toBe(true);
    expect(relay.status).toBe(RelayStatus.CONNECTED);

    relay.disconnect();
    expect(relay.status).toBe(RelayStatus.CLOSED);
  });

  test("Relay accepts per-instance WebSocket injection without mutating globalThis", async () => {
    const createdUrls: string[] = [];
    class LocalMockWebSocket {
      readyState = 0;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      onmessage: ((msg: { data: string }) => void) | null = null;
      constructor(public url: string) {
        createdUrls.push(url);
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.();
        });
      }
      send(_data: string) {}
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    const relay = new Relay("wss://injected.example.com", {
      autoReconnect: false,
      webSocket: LocalMockWebSocket as unknown as typeof WebSocket,
    });

    await expect(relay.connect()).resolves.toBe(true);
    expect(createdUrls).toEqual(["wss://injected.example.com"]);
    relay.disconnect();
  });

  test("createClient works read-only without any Signer", async () => {
    const author = await generateKeypair();
    const writer = createClient({
      relays: [relay1.url],
      privateKey: author.privateKey,
      relayOptions: { autoReconnect: false },
    });
    const reader = createClient({
      relays: [relay1.url],
      relayOptions: { autoReconnect: false },
    });

    try {
      const report = await writer.publishTextNote("read-only check");
      expect(report.ok).toBe(true);

      await expect(reader.getPublicKey()).rejects.toThrow(/No signer/);
      await expect(reader.publishTextNote("nope")).rejects.toThrow(
        /without a configured Signer/,
      );

      const fetched = await reader.fetchOne([
        { kinds: [1], authors: [author.publicKey] },
      ]);
      expect(fetched?.content).toBe("read-only check");
    } finally {
      await writer.close();
      await reader.close();
    }
  });

  test("NostrClient works uniformly with LocalKeySigner, Nip07Signer, and Nip46Signer", async () => {
    const keys = await generateKeypair();
    const recipient = await generateKeypair();

    // 1. LocalKeySigner: text note, metadata, direct message
    const localClient = new NostrClient({
      relays: [relay1.url, relay2.url],
      signer: new LocalKeySigner(keys.privateKey),
      relayOptions: { autoReconnect: false },
    });

    try {
      expect(await localClient.getPublicKey()).toBe(keys.publicKey);
      const dmReport = await localClient.publishDirectMessage(
        recipient.publicKey,
        "secret hello",
      );
      expect(dmReport.ok).toBe(true);
      expect(
        decryptNIP04(
          recipient.privateKey,
          keys.publicKey,
          dmReport.event.content,
        ),
      ).toBe("secret hello");
    } finally {
      await localClient.close();
    }

    // 2. Nip07Signer via injected extension provider (no subclassing!)
    const extKeys = await generateKeypair();
    const nip07Signer = new Nip07Signer({
      getPublicKey: async () => extKeys.publicKey,
      signEvent: async (template: EventTemplate) =>
        createSignedEvent(
          {
            pubkey: extKeys.publicKey,
            kind: template.kind,
            content: template.content,
            tags: template.tags ?? [],
            created_at: template.created_at ?? Math.floor(Date.now() / 1000),
          },
          extKeys.privateKey,
        ),
    });

    const extClient = createClient({
      relays: [relay1.url],
      signer: nip07Signer,
      relayOptions: { autoReconnect: false },
    });

    try {
      const report = await extClient.publishTextNote("signed via nip07");
      expect(report.ok).toBe(true);
      expect(report.event.pubkey).toBe(extKeys.publicKey);
    } finally {
      await extClient.close();
    }

    // 3. Nip46Signer using canonical getUserPublicKey()
    const remoteKeys = await generateKeypair();
    const nip46Signer = new Nip46Signer({
      getUserPublicKey: async () => remoteKeys.publicKey,
      signEvent: async (template: EventTemplate) =>
        createSignedEvent(
          {
            pubkey: remoteKeys.publicKey,
            kind: template.kind,
            content: template.content,
            tags: template.tags ?? [],
            created_at: template.created_at ?? Math.floor(Date.now() / 1000),
          },
          remoteKeys.privateKey,
        ),
    });

    const remoteClient = createClient({
      relays: [relay1.url],
      signer: nip46Signer,
      relayOptions: { autoReconnect: false },
    });

    try {
      expect(await remoteClient.getPublicKey()).toBe(remoteKeys.publicKey);
      const report = await remoteClient.publishTextNote("signed via nip46");
      expect(report.ok).toBe(true);
      expect(report.event.pubkey).toBe(remoteKeys.publicKey);
    } finally {
      await remoteClient.close();
    }
  });

  test("NostrClient enforces configured rate limits and forwards relay events", async () => {
    const keys = await generateKeypair();
    const connectedRelays: string[] = [];

    const client = createClient({
      relays: [relay1.url],
      privateKey: keys.privateKey,
      relayOptions: { autoReconnect: false },
      rateLimits: {
        publish: { limit: 1, windowMs: 60_000 },
      },
    });

    client.on(RelayEvent.Connect, (url) => connectedRelays.push(url));

    try {
      await client.connect();
      expect(connectedRelays).toContain(relay1.url);

      const first = await client.publishTextNote("first ok");
      expect(first.ok).toBe(true);

      await expect(client.publishTextNote("second blocked")).rejects.toThrow(
        SecurityValidationError,
      );
    } finally {
      await client.close();
    }
  });

  test("NostrClient stream yields live and stored events and supports AsyncDisposable", async () => {
    const keys = await generateKeypair();
    const received: NostrEvent[] = [];

    {
      await using client = createClient({
        relays: [relay1.url],
        privateKey: keys.privateKey,
        relayOptions: { autoReconnect: false },
      });

      await client.publishTextNote("disposable stream note");

      for await (const event of client.stream(
        [{ kinds: [1], authors: [keys.publicKey] }],
        { closeOnEose: true },
      )) {
        received.push(event);
      }
    }

    expect(received).toHaveLength(1);
    expect(received[0].content).toBe("disposable stream note");
  });
});
