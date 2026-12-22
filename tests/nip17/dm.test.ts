import {
  createDirectMessage,
  decryptDirectMessage,
  DM_KIND,
  GIFT_WRAP_KIND,
  SEAL_KIND,
} from "../../src/nip17/index.js";
import { encrypt as encryptNIP44 } from "../../src/nip44/index.js";
import { createSignedEvent } from "../../src/nip01/event.js";
import { generateKeypair } from "../../src/utils/crypto.js";

/**
 * Tests for NIP-17 direct messaging
 */

describe("NIP-17 Gift Wrap", () => {
  test("should create and decrypt a direct message", async () => {
    const alice = await generateKeypair();
    const bob = await generateKeypair();

    const wrap = await createDirectMessage(
      "hello",
      alice.privateKey,
      bob.publicKey,
    );
    expect(wrap.kind).toBe(GIFT_WRAP_KIND);

    const rumor = decryptDirectMessage(wrap, bob.privateKey);
    expect(rumor.kind).toBe(DM_KIND);
    expect(rumor.content).toBe("hello");
    expect(rumor.tags).toContainEqual(["p", bob.publicKey]);
  });

  test("should fail to decrypt with wrong key", async () => {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const eve = await generateKeypair();

    const wrap = await createDirectMessage(
      "secret",
      alice.privateKey,
      bob.publicKey,
    );
    expect(() => decryptDirectMessage(wrap, eve.privateKey)).toThrow();
  });

  test("rejects forged kind 13 seal with invalid signature", async () => {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const ephemeral = await generateKeypair();

    const rumor = {
      pubkey: alice.publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: DM_KIND,
      tags: [["p", bob.publicKey]],
      content: "forged message",
    };

    // Build a kind 13 seal with a bogus signature
    const forgedSeal = {
      id: "a".repeat(64),
      pubkey: alice.publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: SEAL_KIND,
      tags: [],
      content: encryptNIP44(
        JSON.stringify(rumor),
        alice.privateKey,
        bob.publicKey,
      ),
      sig: "b".repeat(128),
    };

    const wrap = await createSignedEvent(
      {
        pubkey: ephemeral.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: GIFT_WRAP_KIND,
        tags: [["p", bob.publicKey]],
        content: encryptNIP44(
          JSON.stringify(forgedSeal),
          ephemeral.privateKey,
          bob.publicKey,
        ),
      },
      ephemeral.privateKey,
    );

    expect(() => decryptDirectMessage(wrap, bob.privateKey)).toThrow(
      "Invalid seal signature",
    );
  });
});
