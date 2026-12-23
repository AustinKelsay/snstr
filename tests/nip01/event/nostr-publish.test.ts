import { createClient, type NostrClient } from "../../../src/nip01/client.js";
import {
  NostrEvent,
  RelayEvent,
  RelayEventCallbacks,
  PublishResponse,
  RelayStatus,
  NostrFilter,
} from "../../../src/types/nostr.js";
import { installPoolTestRelay } from "../../../src/testing/index.js";

class MockRelay {
  public publishResults: PublishResponse[] = [];
  public readonly url: string;
  public connected = true;
  public readonly status: RelayStatus = RelayStatus.CONNECTED;

  constructor(url: string, publishResults: PublishResponse[] = []) {
    this.url = url;
    this.publishResults = publishResults.length
      ? publishResults
      : [{ success: true, relay: url }];
  }

  async connect(): Promise<boolean> {
    this.connected = true;
    return true;
  }

  async publish(_event: NostrEvent): Promise<PublishResponse> {
    return this.publishResults.length > 1
      ? this.publishResults.shift()!
      : this.publishResults[0];
  }

  disconnect(): void {
    this.connected = false;
  }

  on<E extends RelayEvent>(
    _event: E,
    _callback: RelayEventCallbacks[E],
  ): void {}
  off<E extends RelayEvent>(
    _event: E,
    _callback: RelayEventCallbacks[E],
  ): void {}
  subscribe(
    _filters: NostrFilter[],
    _onEvent: (event: NostrEvent) => void,
    _onEose?: () => void,
  ): string {
    return "";
  }
  unsubscribe(_subscriptionId: string): void {}
}

function installMockRelays(
  client: NostrClient,
  relays: ReadonlyMap<string, MockRelay>,
): void {
  for (const [url, relay] of relays) {
    client.addRelay(url);
    installPoolTestRelay(client.pool, url, relay);
  }
}

describe("NostrClient publish methods", () => {
  let client: NostrClient;

  beforeEach(() => {
    client = createClient();
  });

  afterEach(async () => {
    await client.close();
  });

  const sampleEvent: NostrEvent = {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    created_at: Math.floor(Date.now() / 1000),
    kind: 1,
    tags: [],
    content: "Test content",
    sig: "c".repeat(128),
  };

  it("aggregates results from multiple relays and succeeds if minSuccess relays accept", async () => {
    const relays = new Map<string, MockRelay>([
      [
        "wss://relay1.com",
        new MockRelay("wss://relay1.com", [
          { success: true, reason: "accepted", relay: "wss://relay1.com" },
        ]),
      ],
      [
        "wss://relay2.com",
        new MockRelay("wss://relay2.com", [
          { success: false, reason: "blocked", relay: "wss://relay2.com" },
        ]),
      ],
    ]);

    installMockRelays(client, relays);
    const report = await client.publish(sampleEvent);

    expect(report.ok).toBe(true);
    expect(report.event).toBe(sampleEvent);
    expect(report.accepted).toEqual(["wss://relay1.com"]);
    expect(report.rejected.get("wss://relay2.com")).toBe("blocked");
    expect(report.results.size).toBe(2);
  });

  it("reports failure when all relays reject", async () => {
    const relays = new Map<string, MockRelay>([
      [
        "wss://relay1.com",
        new MockRelay("wss://relay1.com", [
          { success: false, reason: "reason1", relay: "wss://relay1.com" },
        ]),
      ],
      [
        "wss://relay2.com",
        new MockRelay("wss://relay2.com", [
          { success: false, reason: "reason2", relay: "wss://relay2.com" },
        ]),
      ],
    ]);

    installMockRelays(client, relays);
    const report = await client.publish(sampleEvent);

    expect(report.ok).toBe(false);
    expect(report.accepted).toEqual([]);
    expect(report.rejected.get("wss://relay1.com")).toBe("reason1");
    expect(report.rejected.get("wss://relay2.com")).toBe("reason2");
  });

  it("honors minSuccess threshold", async () => {
    const relays = new Map<string, MockRelay>([
      [
        "wss://relay1.com",
        new MockRelay("wss://relay1.com", [
          { success: true, relay: "wss://relay1.com" },
        ]),
      ],
      [
        "wss://relay2.com",
        new MockRelay("wss://relay2.com", [
          { success: false, reason: "rate-limited", relay: "wss://relay2.com" },
        ]),
      ],
    ]);

    installMockRelays(client, relays);
    const report = await client.publish(sampleEvent, { minSuccess: 2 });

    expect(report.ok).toBe(false);
    expect(report.accepted).toHaveLength(1);
  });
});
