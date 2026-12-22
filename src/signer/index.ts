import { createEvent, createSignedEvent } from "../nip01/event.js";
import {
  decrypt as decryptNIP04,
  encrypt as encryptNIP04,
} from "../nip04/index.js";
import {
  decrypt as decryptNIP44,
  encrypt as encryptNIP44,
} from "../nip44/index.js";
import { getPublicKey } from "../utils/crypto.js";
import { validatePrivateKey } from "../utils/security-validator.js";
import type { EventTemplate, NostrEvent } from "../types/nostr.js";
import type { Signer, SignerEncryption } from "./types.js";

export type {
  Signer,
  SignerCapabilities,
  SignerEncryption,
  Nip07Provider,
  RemoteSigner,
} from "./types.js";
export {
  getSignerCapabilities,
  Nip07Signer,
  Nip46Signer,
} from "./shared.js";

export class LocalKeySigner implements Signer {
  private readonly privateKey: string;
  private readonly publicKey: string;

  readonly nip04: SignerEncryption;
  readonly nip44: SignerEncryption;

  constructor(privateKey: string) {
    this.privateKey = validatePrivateKey(privateKey);
    this.publicKey = getPublicKey(this.privateKey);

    this.nip04 = {
      encrypt: async (pubkey, plaintext) =>
        encryptNIP04(this.privateKey, pubkey, plaintext),
      decrypt: async (pubkey, ciphertext) =>
        decryptNIP04(this.privateKey, pubkey, ciphertext),
    };

    this.nip44 = {
      encrypt: async (pubkey, plaintext) =>
        encryptNIP44(plaintext, this.privateKey, pubkey),
      decrypt: async (pubkey, ciphertext) =>
        decryptNIP44(ciphertext, this.privateKey, pubkey),
    };
  }

  async getPublicKey(): Promise<string> {
    return this.publicKey;
  }

  async signEvent(event: EventTemplate): Promise<NostrEvent> {
    const unsignedEvent = createEvent(event, this.publicKey);
    return createSignedEvent(unsignedEvent, this.privateKey);
  }
}
