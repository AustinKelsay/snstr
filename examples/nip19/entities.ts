/**
 * SNSTR 1.0 — NIP-19 Bech32 Entities & Relay URL Security Filters
 *
 * Demonstrates encoding/decoding `npub`, `nsec`, `note`, `nprofile`, `nevent`,
 * and `naddr`, universal `decode()`, and filtering unsafe relay hints.
 *
 * Run: npx tsx examples/nip19/entities.ts
 */

import { generateKeypair } from "snstr/crypto";
import { createSignedEvent } from "snstr/event";
import {
  decode,
  decodeAddress,
  decodeEvent,
  decodePrivateKey,
  decodeProfile,
  decodePublicKey,
  encodeAddress,
  encodeEvent,
  encodeNoteId,
  encodePrivateKey,
  encodeProfile,
  encodePublicKey,
  filterProfile,
  isValidRelayUrl,
} from "snstr/nip19";

async function main() {
  const keys = await generateKeypair();
  const sampleEvent = await createSignedEvent(
    {
      pubkey: keys.publicKey,
      kind: 1,
      content: "NIP-19 entity demo",
      tags: [],
      created_at: Math.floor(Date.now() / 1000),
    },
    keys.privateKey,
  );

  // Simple entities
  const npub = encodePublicKey(keys.publicKey);
  const nsec = encodePrivateKey(keys.privateKey);
  const note = encodeNoteId(sampleEvent.id);

  console.log("npub:", npub);
  console.log("npub round-trip:", decodePublicKey(npub) === keys.publicKey);
  console.log("nsec round-trip:", decodePrivateKey(nsec) === keys.privateKey);
  console.log("note decoded via universal decode():", decode(note));

  // TLV entities
  const nprofile = encodeProfile({
    pubkey: keys.publicKey,
    relays: ["wss://relay.damus.io", "wss://nos.lol"],
  });
  const decodedProfile = decodeProfile(nprofile);
  console.log("Decoded nprofile:", decodedProfile);

  // Filter untrusted relay hints before connecting
  const safeProfile = filterProfile({
    pubkey: keys.publicKey,
    relays: ["wss://relay.damus.io", "javascript:alert(1)"],
  });
  console.log("Filtered safe relays:", safeProfile.relays);
  console.log(
    "isValidRelayUrl('wss://relay.damus.io'):",
    isValidRelayUrl("wss://relay.damus.io"),
  );
  console.log(
    "isValidRelayUrl('javascript:alert(1)'):",
    isValidRelayUrl("javascript:alert(1)"),
  );

  const nevent = encodeEvent({
    id: sampleEvent.id,
    author: keys.publicKey,
    kind: 1,
    relays: ["wss://nos.lol"],
  });
  console.log("Decoded nevent:", decodeEvent(nevent));

  const naddr = encodeAddress({
    identifier: "snstr-v1-release",
    pubkey: keys.publicKey,
    kind: 30023,
    relays: ["wss://relay.damus.io"],
  });
  console.log("Decoded naddr:", decodeAddress(naddr));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
