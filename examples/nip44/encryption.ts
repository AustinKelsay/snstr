/**
 * SNSTR 1.0 — NIP-44 Versioned Encryption (v2)
 *
 * Demonstrates ChaCha20 + HMAC-SHA256 authenticated encryption, symmetric
 * conversation key derivation, payload inspection, constant-time comparison,
 * and best-effort key buffer wiping.
 *
 * Run: npx tsx examples/nip44/encryption.ts
 */

import { generateKeypair } from "snstr/crypto";
import {
  constantTimeEqual,
  decodePayload,
  decrypt,
  encrypt,
  getSharedSecret,
  secureWipe,
} from "snstr/nip44";

async function main() {
  const alice = await generateKeypair();
  const bob = await generateKeypair();

  // Conversation key symmetry: getSharedSecret(a, B) === getSharedSecret(b, A)
  const keyAlice = getSharedSecret(alice.privateKey, bob.publicKey);
  const keyBob = getSharedSecret(bob.privateKey, alice.publicKey);
  console.log(
    "Conversation keys match (constant-time):",
    constantTimeEqual(keyAlice, keyBob) === 1,
  );

  // Encrypt & decrypt unicode text
  const plaintext = "SNSTR 1.0 NIP-44 v2 authenticated payload 🔐";
  const payload = encrypt(plaintext, alice.privateKey, bob.publicKey);
  const parts = decodePayload(payload);
  console.log(
    `Payload v${parts.version}: nonce=${parts.nonce.length}B, ciphertext=${parts.ciphertext.length}B, mac=${parts.mac.length}B`,
  );

  const decrypted = decrypt(payload, bob.privateKey, alice.publicKey);
  console.log("Decrypted:", decrypted);

  // Best-effort memory wipe for derived secrets
  secureWipe(keyAlice);
  secureWipe(keyBob);
  console.log(
    "Wiped key sum:",
    keyAlice.reduce((a, b) => a + b, 0),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
