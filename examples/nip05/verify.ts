/**
 * SNSTR 1.0 — NIP-05 DNS Identifier Verification
 *
 * Demonstrates `lookupNIP05`, `verifyNIP05`, `getNIP05PubKey`, and `getNIP05Relays`.
 * Uses a local stubbed `fetch` so the example runs deterministically offline;
 * remove the stub to query live `.well-known/nostr.json` endpoints.
 *
 * Run: npx tsx examples/nip05/verify.ts
 */

import { generateKeypair } from "snstr/crypto";
import {
  getNIP05PubKey,
  getNIP05Relays,
  lookupNIP05,
  verifyNIP05,
} from "snstr/nip05";

async function main() {
  const alice = await generateKeypair();
  const originalFetch = globalThis.fetch;

  // Mock https://example.com/.well-known/nostr.json?name=alice for offline execution
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url === "https://example.com/.well-known/nostr.json?name=alice") {
      return new Response(
        JSON.stringify({
          names: { alice: alice.publicKey },
          relays: {
            [alice.publicKey]: ["wss://relay.damus.io", "wss://nos.lol"],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  try {
    const identifier = "alice@example.com";

    const doc = await lookupNIP05(identifier);
    console.log("Lookup response:", doc);

    const resolvedPubkey = await getNIP05PubKey(identifier);
    console.log("Resolved pubkey matches:", resolvedPubkey === alice.publicKey);

    const verified = await verifyNIP05(identifier, alice.publicKey);
    console.log("Verified:", verified);

    const relays = await getNIP05Relays(identifier, alice.publicKey);
    console.log("Advertised relays:", relays);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
