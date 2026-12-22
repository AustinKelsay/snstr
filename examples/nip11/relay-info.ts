/**
 * SNSTR 1.0 — NIP-11 Relay Information Document
 *
 * Demonstrates per-call `fetch` injection (no global mutation required) with
 * `fetchRelayInformation`, `supportsNIP11`, and `relaySupportsNIPs`.
 *
 * Run: npx tsx examples/nip11/relay-info.ts
 */

import {
  clearRelayInfoCache,
  fetchRelayInformation,
  relaySupportsNIPs,
  supportsNIP11,
} from "snstr/nip11";

async function main() {
  clearRelayInfoCache();

  // Per-call fetch injection keeps tests & multi-tenant apps isolated
  const mockFetch: typeof fetch = async (input, init) => {
    const accept = new Headers(init?.headers).get("accept");
    console.log("Requested:", input, "Accept:", accept);
    return new Response(
      JSON.stringify({
        name: "SNSTR Demo Relay",
        description: "Local mock NIP-11 relay info document",
        software: "snstr-example",
        version: "1.0.0",
        supported_nips: [1, 2, 9, 11, 42, 50, 70],
        limitation: {
          max_message_length: 16384,
          max_subscriptions: 20,
          auth_required: false,
        },
      }),
      { status: 200, headers: { "content-type": "application/nostr+json" } },
    );
  };

  const relayUrl = "wss://relay.example.com";
  const info = await fetchRelayInformation(relayUrl, {
    fetch: mockFetch,
    useCache: false,
  });
  console.log("Relay info:", info?.name, "NIPs:", info?.supported_nips);

  console.log(
    "Supports NIP-11:",
    await supportsNIP11(relayUrl, { fetch: mockFetch }),
  );
  console.log(
    "Supports NIP-42 & NIP-50:",
    await relaySupportsNIPs(relayUrl, [42, 50], { fetch: mockFetch }),
  );
  console.log(
    "Supports NIP-99:",
    await relaySupportsNIPs(relayUrl, [99], { fetch: mockFetch }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
