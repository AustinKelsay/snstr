import type { EventTemplate, NostrEvent } from "../types/nostr.js";
import { getUnixTime } from "../utils/time.js";
import * as nip07 from "../nip07/index.js";
import type {
  Nip07Provider,
  RemoteSigner,
  Signer,
  SignerCapabilities,
  SignerEncryption,
} from "./types.js";

function normalizeEventTemplate(event: EventTemplate): {
  kind: number;
  content: string;
  created_at: number;
  tags: string[][];
} {
  return {
    kind: event.kind,
    content: event.content,
    created_at: event.created_at ?? getUnixTime(),
    tags: event.tags ?? [],
  };
}

export function getSignerCapabilities(signer: Signer): SignerCapabilities {
  return {
    supportsNip04: !!signer.nip04,
    supportsNip44: !!signer.nip44,
  };
}

export class Nip07Signer implements Signer {
  private publicKey?: string;
  private readonly provider?: Nip07Provider;

  constructor(provider?: Nip07Provider) {
    this.provider = provider;
    if (!provider && !nip07.hasNip07Support()) {
      throw new Error("NIP-07 extension not available");
    }
  }

  get nip04(): SignerEncryption | undefined {
    if (this.provider) {
      return this.provider.nip04;
    }
    if (!nip07.hasNip04Support()) {
      return undefined;
    }

    return {
      encrypt: (pubkey, plaintext) => nip07.encryptNip04(pubkey, plaintext),
      decrypt: (pubkey, ciphertext) => nip07.decryptNip04(pubkey, ciphertext),
    };
  }

  get nip44(): SignerEncryption | undefined {
    if (this.provider) {
      return this.provider.nip44;
    }
    if (!nip07.hasNip44Support()) {
      return undefined;
    }

    return {
      encrypt: (pubkey, plaintext) => nip07.encryptNip44(pubkey, plaintext),
      decrypt: (pubkey, ciphertext) => nip07.decryptNip44(pubkey, ciphertext),
    };
  }

  async getPublicKey(): Promise<string> {
    if (!this.publicKey) {
      this.publicKey = this.provider
        ? await this.provider.getPublicKey()
        : await nip07.getPublicKey();
    }

    return this.publicKey;
  }

  async signEvent(event: EventTemplate): Promise<NostrEvent> {
    const normalized = normalizeEventTemplate(event);
    return this.provider
      ? this.provider.signEvent(normalized)
      : nip07.signEvent(normalized);
  }
}

export class Nip46Signer implements Signer {
  constructor(private readonly remoteSigner: RemoteSigner) {}

  get nip04(): SignerEncryption | undefined {
    if (
      !this.remoteSigner.nip04Encrypt ||
      !this.remoteSigner.nip04Decrypt
    ) {
      return undefined;
    }

    return {
      encrypt: (pubkey, plaintext) =>
        this.remoteSigner.nip04Encrypt!(pubkey, plaintext),
      decrypt: (pubkey, ciphertext) =>
        this.remoteSigner.nip04Decrypt!(pubkey, ciphertext),
    };
  }

  get nip44(): SignerEncryption | undefined {
    if (
      !this.remoteSigner.nip44Encrypt ||
      !this.remoteSigner.nip44Decrypt
    ) {
      return undefined;
    }

    return {
      encrypt: (pubkey, plaintext) =>
        this.remoteSigner.nip44Encrypt!(pubkey, plaintext),
      decrypt: (pubkey, ciphertext) =>
        this.remoteSigner.nip44Decrypt!(pubkey, ciphertext),
    };
  }

  async getPublicKey(): Promise<string> {
    if (typeof this.remoteSigner.getUserPublicKey === "function") {
      return this.remoteSigner.getUserPublicKey();
    }
    if (typeof this.remoteSigner.getPublicKey === "function") {
      return this.remoteSigner.getPublicKey();
    }
    throw new Error("Remote signer does not implement getUserPublicKey()");
  }

  async signEvent(event: EventTemplate): Promise<NostrEvent> {
    return this.remoteSigner.signEvent(normalizeEventTemplate(event));
  }
}
