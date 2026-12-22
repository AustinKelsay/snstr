/**
 * SNSTR 1.0 — NIP-86 Relay Management API (JSON-RPC + NIP-98 HTTP Auth)
 *
 * Demonstrates `RelayManagementClient` configured with a `LocalKeySigner` and
 * per-instance `fetch` injection, automatically signing kind 27235 HTTP auth
 * headers for each management RPC call.
 *
 * Run: npx tsx examples/nip86/relay-management.ts
 */

import { generateKeypair } from "snstr/crypto";
import {
  createHttpAuthHeader,
  RELAY_MANAGEMENT_CONTENT_TYPE,
  RelayManagementClient,
  toRelayManagementHttpUrl,
} from "snstr/nip86";
import { LocalKeySigner } from "snstr/signer";

async function main() {
  const adminKeys = await generateKeypair();
  const badActor = await generateKeypair();
  const signer = new LocalKeySigner(adminKeys.privateKey);

  const banned: Array<{ pubkey: string; reason?: string }> = [];

  // Per-instance mock HTTP transport implementing NIP-86 JSON-RPC
  const mockFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization");
    if (!auth?.startsWith("Nostr ")) {
      return new Response("Unauthorized", { status: 401 });
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      method: string;
      params: unknown[];
    };

    switch (body.method) {
      case "supportedmethods":
        return new Response(
          JSON.stringify({
            result: ["supportedmethods", "banpubkey", "listbannedpubkeys"],
          }),
          {
            status: 200,
            headers: { "content-type": RELAY_MANAGEMENT_CONTENT_TYPE },
          },
        );
      case "banpubkey": {
        const [pubkey, reason] = body.params as [string, string | undefined];
        banned.push({ pubkey, reason });
        return new Response(JSON.stringify({ result: true }), {
          status: 200,
          headers: { "content-type": RELAY_MANAGEMENT_CONTENT_TYPE },
        });
      }
      case "listbannedpubkeys":
        return new Response(JSON.stringify({ result: banned }), {
          status: 200,
          headers: { "content-type": RELAY_MANAGEMENT_CONTENT_TYPE },
        });
      default:
        return new Response(
          JSON.stringify({ error: `Unsupported method: ${body.method}` }),
          {
            status: 200,
            headers: { "content-type": RELAY_MANAGEMENT_CONTENT_TYPE },
          },
        );
    }
  };

  const relayUrl = "wss://relay.example.com";
  console.log("Management HTTP endpoint:", toRelayManagementHttpUrl(relayUrl));

  // Direct NIP-98 Authorization header helper
  const authHeader = await createHttpAuthHeader(
    signer,
    toRelayManagementHttpUrl(relayUrl),
    "POST",
    '{"method":"supportedmethods","params":[]}',
  );
  console.log(
    "Generated NIP-98 header prefix:",
    authHeader.slice(0, 24) + "...",
  );

  // High-level NIP-86 RPC client
  const admin = new RelayManagementClient(relayUrl, {
    signer,
    fetch: mockFetch,
  });

  console.log("Supported methods:", await admin.supportedMethods());
  console.log(
    "Ban pubkey:",
    await admin.banPubkey(badActor.publicKey, "Spamming relay"),
  );
  console.log("Banned list:", await admin.listBannedPubkeys());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
