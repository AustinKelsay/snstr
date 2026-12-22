import {
  createSignedEvent,
  createTextNote,
  validateEvent,
  NostrValidationError,
} from "../../../src/nip01/event.js";
import {
  sanitizeNostrEvent,
  validateRelayIngressEvent,
  validateSignedNostrEvent,
  verifySignedNostrEvent,
} from "../../../src/nip01/validation.js";
import { NostrEvent } from "../../../src/types/nostr.js";
import { getPublicKey } from "../../../src/utils/crypto.js";

describe("Nostr Event validation module", () => {
  const privateKey =
    "1111111111111111111111111111111111111111111111111111111111111111";
  const publicKey = getPublicKey(privateKey);

  async function signedTextNote(content = "central validation") {
    return createSignedEvent(createTextNote(content, privateKey), privateKey);
  }

  it("sanitizes unknown input into a Nostr Event", async () => {
    const signed = await signedTextNote();
    const sanitized = sanitizeNostrEvent({ ...signed });

    expect(sanitized).toEqual(signed);
  });

  it("rejects malformed event shape before signature verification", () => {
    const run = () =>
      sanitizeNostrEvent({
        id: "a".repeat(64),
        created_at: Math.floor(Date.now() / 1000),
        kind: 1,
        tags: [],
        content: "missing pubkey",
        sig: "b".repeat(128),
      });
    expect(run).toThrow(NostrValidationError);
    expect(run).toThrow("Invalid or missing pubkey: must be a string");
  });

  it("rejects non-finite created_at values during shape validation", () => {
    const run = () =>
      sanitizeNostrEvent({
        id: "a".repeat(64),
        pubkey: publicKey,
        created_at: Number.NaN,
        kind: 1,
        tags: [],
        content: "non-finite timestamp",
        sig: "b".repeat(128),
      });
    expect(run).toThrow(NostrValidationError);
    expect(run).toThrow("Invalid created_at timestamp");
  });

  it("rejects non-finite created_at values before drift enforcement", async () => {
    const signedLikeEvent = {
      id: "a".repeat(64),
      pubkey: publicKey,
      created_at: Number.NaN,
      kind: 1,
      tags: [],
      content: "non-finite timestamp",
      sig: "b".repeat(128),
    };

    await expect(
      validateSignedNostrEvent(signedLikeEvent, {
        validateFields: false,
        validateIds: false,
        validateSignatures: false,
        maxFutureTimestampDrift: 60,
      }),
    ).rejects.toMatchObject({
      name: "NostrValidationError",
      message: "Invalid created_at timestamp",
      field: "created_at",
    });
  });

  it("verifies a valid signed Nostr Event", async () => {
    const signed = await signedTextNote();

    await expect(validateSignedNostrEvent(signed)).resolves.toEqual(signed);
    await expect(verifySignedNostrEvent(signed)).resolves.toBe(true);
  });

  it("rejects an event whose id does not match its content", async () => {
    const signed = await signedTextNote();
    const tampered: NostrEvent = {
      ...signed,
      content: "different content",
    };

    await expect(validateSignedNostrEvent(tampered)).rejects.toMatchObject({
      name: "NostrValidationError",
      message: "Event ID does not match content hash",
      field: "id",
    });
    await expect(verifySignedNostrEvent(tampered)).resolves.toBe(false);
  });

  it("rejects an event with an invalid signature", async () => {
    const signed = await signedTextNote();
    const tampered: NostrEvent = {
      ...signed,
      sig: "0".repeat(128),
    };

    await expect(validateSignedNostrEvent(tampered)).rejects.toMatchObject({
      name: "NostrValidationError",
      message: "Invalid signature",
      field: "sig",
    });
    await expect(verifySignedNostrEvent(tampered)).resolves.toBe(false);
  });

  it("can explicitly skip id and signature checks for opt-in encrypted event paths", async () => {
    const encryptedRequest: NostrEvent = {
      id: "a".repeat(64),
      pubkey: publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: 24133,
      tags: [["p", publicKey]],
      content: "encrypted request",
      sig: "b".repeat(128),
    };

    await expect(
      validateSignedNostrEvent(encryptedRequest, {
        skipIdAndSignatureValidationForKinds: [24133],
      }),
    ).resolves.toEqual(encryptedRequest);
    await expect(validateSignedNostrEvent(encryptedRequest)).rejects.toThrow(
      NostrValidationError,
    );
  });

  it("still rejects malformed id and signature shapes when hash and signature checks are skipped", async () => {
    const encryptedRequest: NostrEvent = {
      id: "g".repeat(64),
      pubkey: publicKey,
      created_at: Math.floor(Date.now() / 1000),
      kind: 24133,
      tags: [["p", publicKey]],
      content: "encrypted request",
      sig: "z".repeat(128),
    };

    await expect(
      validateSignedNostrEvent(encryptedRequest, {
        skipIdAndSignatureValidationForKinds: [24133],
      }),
    ).rejects.toMatchObject({
      name: "NostrValidationError",
      message: "Invalid or missing event ID: must be a 64-character hex string",
      field: "id",
    });
  });

  it("requires lowercase NIP-46 p tags even when relay tag reference checks are disabled", async () => {
    const encryptedRequest = await createSignedEvent(
      {
        pubkey: publicKey,
        created_at: Math.floor(Date.now() / 1000),
        kind: 24133,
        tags: [["p", publicKey.toUpperCase()]],
        content: "encrypted request",
      },
      privateKey,
    );

    await expect(
      validateRelayIngressEvent(encryptedRequest, {
        validateRelayTagReferences: false,
      }),
    ).rejects.toMatchObject({
      name: "NostrValidationError",
      message: "NIP-46 Relay ingress events must include at least one p tag",
      field: "tags",
    });
  });

  it("keeps the existing public validateEvent interface compatible", async () => {
    const signed = await signedTextNote("public compatibility");

    await expect(validateEvent(signed)).resolves.toBe(true);
  });

  it("keeps disabled id and signature checks compatible with existing shape validation", async () => {
    const signed = await signedTextNote("shape compatibility");
    const eventWithOpaqueIdAndSig: NostrEvent = {
      ...signed,
      id: "a".repeat(64),
      sig: "b".repeat(128),
    };

    await expect(
      validateEvent(eventWithOpaqueIdAndSig, {
        validateIds: false,
        validateSignatures: false,
      }),
    ).resolves.toBe(true);
  });
});
