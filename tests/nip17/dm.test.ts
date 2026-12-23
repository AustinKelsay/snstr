import {
  createDirectMessage,
  decryptDirectMessage,
  DM_KIND,
  GIFT_WRAP_KIND,
  REACTION_KIND,
  SEAL_KIND,
} from "../../src/nip17/index.js";
import { encrypt as encryptNIP44 } from "../../src/nip44/index.js";
import { createSignedEvent } from "../../src/nip01/event.js";
import { calculateEventHash } from "../../src/nip01/serialization.js";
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
    expect(rumor.id).toMatch(/^[0-9a-f]{64}$/);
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

  test("rejects forged kind 13 seal with mismatched id or invalid signature", async () => {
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

    // 1. Reusing a valid kind-1 note's (id, sig) on a forged kind-13 seal must fail event ID binding
    const publicNote = await createSignedEvent(
      {
        pubkey: alice.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: 1,
        tags: [],
        content: "public note",
      },
      alice.privateKey,
    );

    const reusedIdSeal = {
      id: publicNote.id,
      pubkey: alice.publicKey,
      created_at: publicNote.created_at,
      kind: SEAL_KIND,
      tags: [],
      content: encryptNIP44(
        JSON.stringify(rumor),
        alice.privateKey,
        bob.publicKey,
      ),
      sig: publicNote.sig,
    };

    const wrapReused = await createSignedEvent(
      {
        pubkey: ephemeral.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: GIFT_WRAP_KIND,
        tags: [["p", bob.publicKey]],
        content: encryptNIP44(
          JSON.stringify(reusedIdSeal),
          ephemeral.privateKey,
          bob.publicKey,
        ),
      },
      ephemeral.privateKey,
    );

    expect(() => decryptDirectMessage(wrapReused, bob.privateKey)).toThrow(
      "Invalid seal event id",
    );

    // 2. Valid computed seal id with bogus signature must fail signature check
    const forgedSealBase = {
      pubkey: alice.publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: SEAL_KIND,
      tags: [] as string[][],
      content: encryptNIP44(
        JSON.stringify(rumor),
        alice.privateKey,
        bob.publicKey,
      ),
    };
    const forgedSigSeal = {
      ...forgedSealBase,
      id: calculateEventHash(forgedSealBase),
      sig: "b".repeat(128),
    };

    const wrapBadSig = await createSignedEvent(
      {
        pubkey: ephemeral.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: GIFT_WRAP_KIND,
        tags: [["p", bob.publicKey]],
        content: encryptNIP44(
          JSON.stringify(forgedSigSeal),
          ephemeral.privateKey,
          bob.publicKey,
        ),
      },
      ephemeral.privateKey,
    );

    expect(() => decryptDirectMessage(wrapBadSig, bob.privateKey)).toThrow(
      "Invalid seal signature",
    );
  });

  test("decrypts NIP-17 kind 7 reaction rumors", async () => {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const ephemeral = await generateKeypair();

    const reactionRumor = {
      pubkey: alice.publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: REACTION_KIND,
      tags: [["p", bob.publicKey]],
      content: "+",
    };
    const seal = await createSignedEvent(
      {
        pubkey: alice.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: SEAL_KIND,
        tags: [],
        content: encryptNIP44(
          JSON.stringify(reactionRumor),
          alice.privateKey,
          bob.publicKey,
        ),
      },
      alice.privateKey,
    );
    const wrap = await createSignedEvent(
      {
        pubkey: ephemeral.publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: GIFT_WRAP_KIND,
        tags: [["p", bob.publicKey]],
        content: encryptNIP44(
          JSON.stringify(seal),
          ephemeral.privateKey,
          bob.publicKey,
        ),
      },
      ephemeral.privateKey,
    );

    const unwrapped = decryptDirectMessage(wrap, bob.privateKey);
    expect(unwrapped.kind).toBe(REACTION_KIND);
    expect(unwrapped.content).toBe("+");
  });
});
