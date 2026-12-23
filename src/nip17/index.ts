/**
 * NIP-17: Direct Messaging with Gift Wrap
 *
 * Minimal implementation of the NIP-17 direct messaging scheme
 * using NIP-44 encryption and NIP-59 wrapping.
 *
 * @see https://github.com/nostr-protocol/nips/blob/master/17.md
 */
import { NostrEvent } from "../types/nostr.js";
import type { UnsignedEvent } from "../nip01/event.js";
import { calculateEventHash } from "../nip01/serialization.js";
import { sanitizeNostrEvent } from "../nip01/validation.js";
import {
  encrypt as encryptNIP44,
  decrypt as decryptNIP44,
} from "../nip44/index.js";
import {
  generateKeypair,
  getPublicKey,
  verifySignatureSync,
} from "../utils/crypto.js";
import { getSecureRandom } from "../utils/security-validator.js";
import { createSignedEvent } from "../nip01/event.js";

/**
 * Generate a timestamp up to two days in the past.
 * Used to obscure creation time as recommended by the spec.
 */
function randomTimestampInPast(): number {
  const twoDays = 2 * 24 * 60 * 60 * 1000;
  const offset = Math.floor(getSecureRandom() * twoDays);
  return Math.floor((Date.now() - offset) / 1000);
}

/** Constant for reaction message kind (NIP-17) */
export const REACTION_KIND = 7;
/** Constant for text message kind */
export const DM_KIND = 14;
/** Constant for file message kind */
export const FILE_KIND = 15;
/** Kind for seal events */
export const SEAL_KIND = 13;
/** Kind for gift wrap events */
export const GIFT_WRAP_KIND = 1059;

/** Unsigned NIP-59 rumor with computed event ID */
export interface DirectMessageRumor extends UnsignedEvent {
  id: string;
}

/**
 * Create a gift wrapped direct message event for a single receiver.
 *
 * The returned event is a kind 1059 event containing a sealed kind 13 event,
 * which in turn wraps the unsigned kind 14 rumor.
 */
export async function createDirectMessage(
  message: string,
  senderPrivateKey: string,
  receiverPublicKey: string,
): Promise<NostrEvent> {
  const senderPub = getPublicKey(senderPrivateKey);

  const rumorBase: UnsignedEvent = {
    pubkey: senderPub,
    created_at: randomTimestampInPast(),
    kind: DM_KIND,
    tags: [["p", receiverPublicKey]],
    content: message,
  };
  const rumor: DirectMessageRumor = {
    ...rumorBase,
    id: calculateEventHash(rumorBase),
  };

  const sealedContent = encryptNIP44(
    JSON.stringify(rumor),
    senderPrivateKey,
    receiverPublicKey,
  );

  const seal: UnsignedEvent = {
    pubkey: senderPub,
    created_at: randomTimestampInPast(),
    kind: SEAL_KIND,
    content: sealedContent,
    tags: [],
  };

  const signedSeal = await createSignedEvent(seal, senderPrivateKey);

  const ephemeral = await generateKeypair();

  const wrappedContent = encryptNIP44(
    JSON.stringify(signedSeal),
    ephemeral.privateKey,
    receiverPublicKey,
  );

  const wrap: UnsignedEvent = {
    pubkey: ephemeral.publicKey,
    created_at: randomTimestampInPast(),
    kind: GIFT_WRAP_KIND,
    content: wrappedContent,
    tags: [["p", receiverPublicKey]],
  };

  const signedWrap = await createSignedEvent(wrap, ephemeral.privateKey);

  return signedWrap;
}

/**
 * Decrypt a gift wrapped direct message.
 *
 * Returns the inner kind 14 rumor event.
 */
export function decryptDirectMessage(
  giftWrap: NostrEvent,
  receiverPrivateKey: string,
): UnsignedEvent & { id?: string } {
  if (giftWrap.kind !== GIFT_WRAP_KIND) {
    throw new Error("Invalid gift wrap kind");
  }

  const sealJson = decryptNIP44(
    giftWrap.content,
    receiverPrivateKey,
    giftWrap.pubkey,
  );
  const parsedSeal: unknown = JSON.parse(sealJson);
  const seal = sanitizeNostrEvent(parsedSeal);
  if (seal.kind !== SEAL_KIND) {
    throw new Error("Invalid seal kind");
  }
  if (seal.tags.length > 0) {
    throw new Error("Invalid seal tags");
  }
  if (calculateEventHash(seal) !== seal.id) {
    throw new Error("Invalid seal event id");
  }
  const validSeal = verifySignatureSync(seal.id, seal.sig, seal.pubkey);
  if (!validSeal) {
    throw new Error("Invalid seal signature");
  }

  const rumorJson = decryptNIP44(seal.content, receiverPrivateKey, seal.pubkey);
  const rumor: UnsignedEvent & { id?: string } = JSON.parse(rumorJson);
  if (rumor.pubkey !== seal.pubkey) {
    throw new Error("Sender mismatch between seal and rumor");
  }
  if (rumor.id !== undefined && calculateEventHash(rumor) !== rumor.id) {
    throw new Error("Invalid rumor event id");
  }
  if (
    rumor.kind !== DM_KIND &&
    rumor.kind !== FILE_KIND &&
    rumor.kind !== REACTION_KIND
  ) {
    throw new Error("Invalid rumor kind");
  }

  return rumor;
}
