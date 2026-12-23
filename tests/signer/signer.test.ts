import { verifySignature, generateKeypair } from "../../src/utils/crypto.js";
import {
  LocalKeySigner,
  Nip07Signer,
  Nip46Signer,
  getSignerCapabilities,
} from "../../src/signer/index.js";

describe("Signer utilities", () => {
  const globalWithWindow = global as typeof globalThis & { window?: unknown };
  const originalWindow = globalWithWindow.window;

  afterEach(() => {
    globalWithWindow.window = originalWindow;
  });

  test("LocalKeySigner signs events and exposes NIP-04/NIP-44 support", async () => {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const signer = new LocalKeySigner(alice.privateKey);

    const signedEvent = await signer.signEvent({
      kind: 1,
      content: "hello",
      tags: [["t", "flotilla"]],
    });

    expect(signedEvent.pubkey).toBe(alice.publicKey);
    await expect(
      verifySignature(signedEvent.id, signedEvent.sig, signedEvent.pubkey),
    ).resolves.toBe(true);
    expect(getSignerCapabilities(signer)).toEqual({
      supportsNip04: true,
      supportsNip44: true,
    });

    const ciphertext04 = await signer.nip04.encrypt(bob.publicKey, "secret");
    const bobSigner = new LocalKeySigner(bob.privateKey);
    await expect(
      bobSigner.nip04.decrypt(alice.publicKey, ciphertext04),
    ).resolves.toBe("secret");

    const ciphertext44 = await signer.nip44.encrypt(bob.publicKey, "secret-44");
    await expect(
      bobSigner.nip44.decrypt(alice.publicKey, ciphertext44),
    ).resolves.toBe("secret-44");
  });

  test("LocalKeySigner rejects malformed private keys", () => {
    expect(() => new LocalKeySigner("not-a-private-key")).toThrow(
      "Private key must be exactly 64 characters",
    );
  });

  test("Nip07Signer uses the extension surface and detects capabilities", async () => {
    globalWithWindow.window = {
      nostr: {
        getPublicKey: vi.fn().mockResolvedValue("pubkey-from-extension"),
        signEvent: vi.fn().mockImplementation(async (event) => ({
          ...event,
          id: "event-id",
          pubkey: "pubkey-from-extension",
          sig: "signature",
          tags: event.tags || [],
        })),
        nip04: {
          encrypt: vi.fn().mockResolvedValue("nip04-ciphertext"),
          decrypt: vi.fn().mockResolvedValue("nip04-plaintext"),
        },
      },
    } as unknown as Window & typeof globalThis;

    const signer = new Nip07Signer();

    await expect(signer.getPublicKey()).resolves.toBe("pubkey-from-extension");
    await expect(
      signer.signEvent({
        kind: 1,
        content: "hello from extension",
      }),
    ).resolves.toMatchObject({
      pubkey: "pubkey-from-extension",
      content: "hello from extension",
    });

    expect(getSignerCapabilities(signer)).toEqual({
      supportsNip04: true,
      supportsNip44: false,
    });
  });

  test("Nip46Signer reflects remote signer capabilities", async () => {
    const signer = new Nip46Signer({
      getUserPublicKey: vi.fn().mockResolvedValue("remote-pubkey"),
      signEvent: vi.fn().mockImplementation(async (event) => ({
        ...event,
        id: "remote-id",
        pubkey: "remote-pubkey",
        sig: "remote-sig",
        tags: event.tags || [],
      })),
      nip44Encrypt: vi.fn().mockResolvedValue("ciphertext"),
      nip44Decrypt: vi.fn().mockResolvedValue("plaintext"),
    });

    expect(getSignerCapabilities(signer)).toEqual({
      supportsNip04: false,
      supportsNip44: true,
    });

    await expect(signer.getPublicKey()).resolves.toBe("remote-pubkey");
    await expect(
      signer.signEvent({
        kind: 1,
        content: "remote note",
      }),
    ).resolves.toMatchObject({
      pubkey: "remote-pubkey",
      content: "remote note",
    });
  });
});
