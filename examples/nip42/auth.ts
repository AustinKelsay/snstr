/**
 * SNSTR 1.0 — NIP-42 Relay Authentication
 *
 * Demonstrates end-to-end NIP-42 authentication:
 * - Listening for `RelayEvent.Auth` challenges on `NostrClient`
 * - Responding via `client.authenticate(relayUrl, challenge)`
 * - Validating the signed kind 22242 event on the relay side with `validateAuthEvent()`
 *
 * Run: npx tsx examples/nip42/auth.ts
 */

import { RelayEvent, type NostrEvent } from "snstr";
import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { parseAuthRequiredReason, validateAuthEvent } from "snstr/nip42";

async function main() {
  const keys = await generateKeypair();
  const relayUrl = "wss://auth.example.com";
  const challenge = "challenge-snstr-v1-demo";

  // In-memory mock relay socket implementing NIP-42 AUTH challenge + verification
  class AuthChallengeWebSocket {
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;
    onmessage: ((msg: { data: string }) => void) | null = null;

    constructor(public url: string) {
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
        // Send NIP-42 AUTH challenge right after connect
        this.onmessage?.({ data: JSON.stringify(["AUTH", challenge]) });
      });
    }

    send(raw: string) {
      const frame = JSON.parse(raw) as unknown[];
      if (frame[0] === "AUTH" && frame[1]) {
        const authEvent = frame[1] as NostrEvent;
        void validateAuthEvent(authEvent, {
          challenge,
          relayUrl,
          validateSignatures: true,
        }).then((valid) => {
          this.onmessage?.({
            data: JSON.stringify([
              "OK",
              authEvent.id,
              valid,
              valid ? "" : "auth-required: invalid NIP-42 proof",
            ]),
          });
        });
      }
    }

    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  await using client = createClient({
    relays: [relayUrl],
    privateKey: keys.privateKey,
    relayOptions: { autoReconnect: false },
    webSocket: AuthChallengeWebSocket as unknown as typeof WebSocket,
  });

  const authDone = new Promise<void>((resolve, reject) => {
    client.on(RelayEvent.Auth, (url, receivedChallenge) => {
      console.log(`Received AUTH challenge from ${url}: ${receivedChallenge}`);
      void client
        .authenticate(url, receivedChallenge)
        .then((res) => {
          console.log("AUTH response:", res);
          resolve();
        })
        .catch(reject);
    });
  });

  await client.connect();
  await authDone;

  // Helper for parsing auth-required CLOSED/OK reasons
  const parsedReason = parseAuthRequiredReason(
    "auth-required: we only accept events from authenticated users",
  );
  console.log("Parsed auth-required reason:", parsedReason);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
