import {
  generateKeypair,
  getPublicKey,
  signEvent,
  verifySignature,
  sha256Hex,
} from "snstr/crypto";
import { createEvent, getEventHash } from "snstr/event";
import { encrypt as encryptNIP04, decrypt as decryptNIP04 } from "snstr/nip04";
import { encrypt as encryptNIP44, decrypt as decryptNIP44 } from "snstr/nip44";

async function main() {
  const alice = await generateKeypair();
  const bob = await generateKeypair();

  console.log("Alice pubkey:", getPublicKey(alice.privateKey));
  console.log("SHA-256('snstr'):", sha256Hex("snstr"));

  // Sign & verify a Nostr Event
  const unsigned = createEvent(
    { kind: 1, content: "Signed with @noble/curves v2", tags: [] },
    alice.publicKey,
  );
  const id = await getEventHash(unsigned);
  const sig = await signEvent(id, alice.privateKey);
  console.log(
    "Signature valid:",
    await verifySignature(id, sig, alice.publicKey),
  );

  // Preferred modern encryption: NIP-44 v2
  const nip44Cipher = encryptNIP44(
    "Secret via NIP-44",
    alice.privateKey,
    bob.publicKey,
  );
  console.log(
    "NIP-44 decrypted:",
    decryptNIP44(nip44Cipher, bob.privateKey, alice.publicKey),
  );

  // Legacy encryption: NIP-04 (universal @noble/ciphers AES-256-CBC)
  const nip04Cipher = encryptNIP04(
    alice.privateKey,
    bob.publicKey,
    "Legacy via NIP-04",
  );
  console.log(
    "NIP-04 decrypted:",
    decryptNIP04(bob.privateKey, alice.publicKey, nip04Cipher),
  );
}

await main();
