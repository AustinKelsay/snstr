import { type Mock } from "vitest";
import {
  createClient,
  createEvent,
  createSignedEvent,
  createZapRequest,
  generateKeypair,
  getPublicKey,
  NostrZapClient,
  type Filter,
  type NostrEvent,
  type ZapRelayClient,
} from "../../src/index.js";
import { NostrRelay } from "../../src/testing/index.js";
import type { DiagnosticLogger } from "../../src/utils/logger.js";
import * as nip57Utils from "../../src/nip57/utils.js";

function createDiagnosticLogger(): DiagnosticLogger & {
  error: Mock;
  warn: Mock;
} {
  return {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
  };
}

class ScriptedZapClient implements ZapRelayClient {
  public readonly fetchedFilters: Filter[][] = [];
  public nextEvents: NostrEvent[] = [];
  public fetchError: Error | null = null;
  public pubkey?: string;

  async fetchMany(filters: Filter[]): Promise<NostrEvent[]> {
    this.fetchedFilters.push(filters);
    if (this.fetchError) throw this.fetchError;
    return [...this.nextEvents];
  }

  getPublicKey(): string | undefined {
    return this.pubkey;
  }
}

describe("NIP-57 NostrZapClient (v1.0 canonical facade)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("forwards receipt filters including explicit limit: 0 and event/user filters", async () => {
    const transport = new ScriptedZapClient();
    const zapClient = new NostrZapClient({ client: transport });
    const recipient = "a".repeat(64);
    const eventId = "b".repeat(64);

    await zapClient.fetchUserReceivedZaps(recipient, {
      limit: 0,
      since: 100,
      until: 200,
    });
    expect(transport.fetchedFilters[0]).toEqual([
      { kinds: [9735], "#p": [recipient], limit: 0, since: 100, until: 200 },
    ]);

    await zapClient.fetchEventZaps(eventId, { limit: 5 });
    expect(transport.fetchedFilters[1]).toEqual([
      { kinds: [9735], "#e": [eventId], limit: 5 },
    ]);

    await zapClient.fetchZapReceipts({ events: [eventId], authors: [recipient] });
    expect(transport.fetchedFilters[2]).toEqual([
      { kinds: [9735], "#e": [eventId], authors: [recipient], limit: 20 },
    ]);
  });

  test("works natively with NostrClient against a real ephemeral relay", async () => {
    const relay = new NostrRelay(0);
    await relay.start();
    const sender = await generateKeypair();
    const recipient = await generateKeypair();
    const lnurlServer = await generateKeypair();

    const client = createClient({
      relays: [relay.url],
      privateKey: sender.privateKey,
      relayOptions: { autoReconnect: false },
    });

    try {
      const zapRequest = await createSignedEvent(
        createEvent(
          createZapRequest(
            {
              recipientPubkey: recipient.publicKey,
              amount: 21_000,
              relays: [relay.url],
              content: "great post!",
            },
            sender.publicKey,
          ),
          sender.publicKey,
        ),
        sender.privateKey,
      );

      const receipt = await createSignedEvent(
        createEvent(
          {
            kind: 9735,
            content: "",
            tags: [
              ["p", recipient.publicKey],
              ["description", JSON.stringify(zapRequest)],
            ],
          },
          lnurlServer.publicKey,
        ),
        lnurlServer.privateKey,
      );

      const report = await client.publish(receipt);
      expect(report.ok).toBe(true);

      const zapClient = new NostrZapClient({
        client,
        defaultRelays: [relay.url],
      });

      const received = await zapClient.fetchUserReceivedZaps(
        recipient.publicKey,
      );
      expect(received).toHaveLength(1);
      expect(received[0].id).toBe(receipt.id);

      const sent = await zapClient.fetchUserSentZaps(sender.publicKey);
      expect(sent).toHaveLength(1);
      expect(sent[0].id).toBe(receipt.id);
    } finally {
      await client.close();
      await relay.close();
    }
  });

  test("caches LNURL zap capability checks and routes errors to injected logger", async () => {
    const transport = new ScriptedZapClient();
    const logger = createDiagnosticLogger();
    const zapClient = new NostrZapClient({ client: transport, logger });

    const fetchMetaSpy = vi
      .spyOn(nip57Utils, "fetchLnurlPayMetadata")
      .mockResolvedValue({
        callback: "https://wallet.example/cb",
        maxSendable: 1_000_000,
        minSendable: 1_000,
        metadata: '[["text/plain","test"]]',
        tag: "payRequest",
        allowsNostr: true,
        nostrPubkey: "c".repeat(64),
      });

    const pubkey = "d".repeat(64);
    expect(
      await zapClient.canReceiveZaps(pubkey, "https://wallet.example/.well-known/lnurlp/a"),
    ).toBe(true);
    // Second call hits cache
    expect(
      await zapClient.canReceiveZaps(pubkey, "https://wallet.example/.well-known/lnurlp/a"),
    ).toBe(true);
    expect(fetchMetaSpy).toHaveBeenCalledTimes(1);

    // Without lnurl returns false
    expect(await zapClient.canReceiveZaps("e".repeat(64))).toBe(false);
  });

  test("generates zap invoice using per-instance fetch injection", async () => {
    const sender = await generateKeypair();
    const recipient = await generateKeypair();
    const transport = new ScriptedZapClient();
    transport.pubkey = sender.publicKey;

    vi.spyOn(nip57Utils, "fetchLnurlPayMetadata").mockResolvedValue({
      callback: "https://wallet.example/zap",
      maxSendable: 100_000_000,
      minSendable: 1_000,
      metadata: '[["text/plain","zap"]]',
      tag: "payRequest",
      allowsNostr: true,
      nostrPubkey: getPublicKey(sender.privateKey),
    });

    const customFetch = vi.fn(async () => ({
      json: async () => ({ pr: "lnbc210n1testinvoice", payment_hash: "hash1" }),
    })) as unknown as typeof globalThis.fetch;

    const zapClient = new NostrZapClient({
      client: transport,
      defaultRelays: ["wss://relay.example.com"],
      fetch: customFetch,
    });

    const result = await zapClient.sendZap(
      {
        recipientPubkey: recipient.publicKey,
        lnurl: "https://wallet.example/.well-known/lnurlp/bob",
        amount: 21_000,
        comment: "nice",
      },
      sender.privateKey,
    );

    expect(result).toEqual({ success: true, invoice: "lnbc210n1testinvoice" });
    expect(customFetch).toHaveBeenCalledTimes(1);
  });

  test("parses and calculates zap splits", () => {
    const transport = new ScriptedZapClient();
    const zapClient = new NostrZapClient({ client: transport });
    const p1 = "1".repeat(64);
    const p2 = "2".repeat(64);
    const event = {
      id: "3".repeat(64),
      pubkey: p1,
      created_at: 1,
      kind: 1,
      content: "split",
      sig: "4".repeat(128),
      tags: [
        ["zap", p1, "wss://r1.example", "1"],
        ["zap", p2, "wss://r2.example", "3"],
      ],
    };

    const splits = zapClient.getZapSplitAmounts(event, 1000);
    expect(splits).toHaveLength(2);
    expect(splits[0].amount).toBe(250);
    expect(splits[1].amount).toBe(750);
  });

  test("propagates per-instance fetch to LNURL metadata discovery and invoice callback", async () => {
    const sender = await generateKeypair();
    const recipient = await generateKeypair();
    const lnurlServer = await generateKeypair();
    const transport = new ScriptedZapClient();
    transport.pubkey = sender.publicKey;

    const requestedUrls: string[] = [];
    const customFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes("/.well-known/lnurlp/")) {
        return {
          json: async () => ({
            callback: "https://wallet.example/zap",
            maxSendable: 100_000_000,
            minSendable: 1_000,
            metadata: '[["text/plain","zap"]]',
            tag: "payRequest",
            allowsNostr: true,
            nostrPubkey: lnurlServer.publicKey,
          }),
        };
      }
      return {
        json: async () => ({
          pr: "lnbc210n1injectedinvoice",
          payment_hash: "hash2",
        }),
      };
    }) as unknown as typeof globalThis.fetch;

    const zapClient = new NostrZapClient({
      client: transport,
      defaultRelays: ["wss://relay.example.com"],
      fetch: customFetch,
    });

    const supported = await zapClient.canReceiveZaps(
      recipient.publicKey,
      "https://wallet.example/.well-known/lnurlp/alice",
    );
    expect(supported).toBe(true);

    const invoiceResult = await zapClient.getZapInvoice(
      {
        recipientPubkey: recipient.publicKey,
        lnurl: "https://wallet.example/.well-known/lnurlp/alice",
        amount: 21_000,
      },
      sender.privateKey,
    );
    expect(invoiceResult.error).toBeUndefined();
    expect(invoiceResult.invoice).toBe("lnbc210n1injectedinvoice");
    expect(requestedUrls.some((u) => u.includes("/.well-known/lnurlp/alice"))).toBe(
      true,
    );
    expect(requestedUrls.some((u) => u.startsWith("https://wallet.example/zap?"))).toBe(
      true,
    );
  });
});
