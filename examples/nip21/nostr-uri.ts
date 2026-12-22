/**
 * SNSTR 1.0 — NIP-21 `nostr:` URI Scheme
 *
 * Demonstrates encoding NIP-19 entities into `nostr:` URIs and decoding them
 * back while rejecting secret (`nsec`) URIs.
 *
 * Run: npx tsx examples/nip21/nostr-uri.ts
 */

import { generateKeypair } from "snstr/crypto";
import { encodePrivateKey, encodeProfile, encodePublicKey } from "snstr/nip19";
import { decodeNostrURI, encodeNostrURI } from "snstr/nip21";

async function main() {
  const keys = await generateKeypair();

  const npubUri = encodeNostrURI(encodePublicKey(keys.publicKey));
  console.log("npub URI:", npubUri);
  console.log("Decoded npub URI:", decodeNostrURI(npubUri));

  const profileUri = encodeNostrURI(
    encodeProfile({
      pubkey: keys.publicKey,
      relays: ["wss://relay.damus.io"],
    }),
  );
  console.log("nprofile URI:", profileUri);
  console.log("Decoded nprofile URI:", decodeNostrURI(profileUri));

  // NIP-21 explicitly forbids encoding private keys (nsec)
  try {
    encodeNostrURI(encodePrivateKey(keys.privateKey));
  } catch (err) {
    console.log("Correctly rejected nsec URI:", (err as Error).message);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
