/**
 * SNSTR 1.0 — NIP-46 Remote Signing (Nostr Connect / Bunker)
 *
 * Runs a complete in-process NIP-46 session over `NostrRelay`:
 * 1. Starts `NostrRemoteSignerBunker` holding the user's signing keys
 * 2. Connects `NostrRemoteSignerClient` using the bunker's `bunker://` URI
 * 3. Wraps the client in `Nip46Signer` and passes it straight into `createClient()`
 *    so `publishTextNote()` signs remotely without ever touching the private key
 *
 * Run: npx tsx examples/nip46/remote-signing.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { NostrRemoteSignerBunker, NostrRemoteSignerClient } from "snstr/nip46";
import { Nip46Signer } from "snstr/signer";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const userKeys = await generateKeypair();
  const signerKeys = await generateKeypair();
  const peerKeys = await generateKeypair();

  const bunker = new NostrRemoteSignerBunker({
    userPubkey: userKeys.publicKey,
    signerPubkey: signerKeys.publicKey,
    relays: [relay.url],
    secret: crypto.randomUUID(),
    defaultPermissions: [
      "get_public_key",
      "sign_event:1",
      "nip44_encrypt",
      "nip44_decrypt",
      "ping",
    ],
  });
  bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);

  const remoteClient = new NostrRemoteSignerClient({
    relays: [relay.url],
    timeout: 5000,
  });

  try {
    await bunker.start();
    await remoteClient.connect(bunker.getConnectionString());
    console.log("Ping:", await remoteClient.ping());

    // Compose the NIP-46 client into a standard SNSTR 1.0 Signer + NostrClient
    const signer = new Nip46Signer(remoteClient);
    await using nostr = createClient({
      relays: [relay.url],
      signer,
    });
    await nostr.connect();

    console.log(
      "Remote pubkey matches user:",
      (await nostr.getPublicKey()) === userKeys.publicKey,
    );

    const report = await nostr.publishTextNote(
      "Signed remotely via NIP-46 Bunker!",
    );
    console.log(
      "Published note ID:",
      report.event.id,
      "author:",
      report.event.pubkey,
    );

    const encrypted = await signer.nip44!.encrypt(
      peerKeys.publicKey,
      "Remote NIP-44 secret",
    );
    const decrypted = await signer.nip44!.decrypt(
      peerKeys.publicKey,
      encrypted,
    );
    console.log("Remote NIP-44 round-trip:", decrypted);
  } finally {
    try {
      await remoteClient.disconnect();
    } finally {
      try {
        await bunker.stop();
      } finally {
        await relay.close();
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
