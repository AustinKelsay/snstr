/**
 * SNSTR 1.0 — NIP-57 Lightning Zaps & Zap Splits
 *
 * Demonstrates composing `NostrZapClient` over `NostrClient`, building a
 * signed kind 9734 zap request, checking LNURL zap support with injected
 * `fetch`, and computing zap split payouts.
 *
 * Run: npx tsx examples/nip57/zaps.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  calculateZapSplitAmounts,
  createZapRequest,
  NostrZapClient,
  parseZapSplit,
} from "snstr/nip57";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const sender = await generateKeypair();
  const creator = await generateKeypair();
  const collaborator = await generateKeypair();
  const lnurlServer = await generateKeypair();

  // Mock LNURL-pay endpoint that advertises NIP-57 support
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        callback: "https://lnurl.example.com/zap",
        minSendable: 1000,
        maxSendable: 100_000_000,
        metadata: JSON.stringify([["text/plain", "Creator Zaps"]]),
        commentAllowed: 280,
        tag: "payRequest",
        allowsNostr: true,
        nostrPubkey: lnurlServer.publicKey,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    await using client = createClient({
      relays: [relay.url],
      privateKey: sender.privateKey,
    });
    await client.connect();

    // Publish a note with NIP-57 zap split tags (70% creator, 30% collaborator)
    const note = (
      await client.publishTextNote("Open-source release with zap splits!", [
        ["zap", creator.publicKey, relay.url, "7"],
        ["zap", collaborator.publicKey, relay.url, "3"],
      ])
    ).event;

    const zapClient = new NostrZapClient({
      client,
      defaultRelays: [relay.url],
      fetch: mockFetch,
    });

    const supported = await zapClient.canReceiveZaps(
      creator.publicKey,
      "https://lnurl.example.com/.well-known/lnurlp/creator",
    );
    console.log("Creator LNURL supports NIP-57 zaps:", supported);

    // Build and sign a kind 9734 zap request
    const zapRequestTemplate = createZapRequest(
      {
        recipientPubkey: creator.publicKey,
        eventId: note.id,
        amount: 21_000,
        relays: [relay.url],
        content: "Great release!",
      },
      sender.publicKey,
    );
    const signedZapRequest = await client.sign(zapRequestTemplate);
    console.log("Signed kind 9734 zap request:", signedZapRequest.id);

    // Calculate zap splits for a 100,000 msat (100 sat) zap
    const splits = parseZapSplit(note);
    const payouts = calculateZapSplitAmounts(100_000, splits);
    console.log("Zap split payouts (msats):", payouts);

    // Query receipts via NostrZapClient (0 in this offline demo)
    const stats = await zapClient.getTotalZapsForEvent(note.id, {
      timeout: 300,
    });
    console.log("Event zap stats:", stats);
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
