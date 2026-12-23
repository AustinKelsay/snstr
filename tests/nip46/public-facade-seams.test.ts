import {
  generateKeypair,
  NostrRemoteSignerBunker,
  NostrRemoteSignerClient,
} from "../../src/index.js";
import {
  NIP46ConnectionError,
  NIP46DecryptionError,
  NIP46EncryptionError,
  NIP46SigningError,
} from "../../src/nip46/types.js";
import { NostrRelay } from "../../src/testing/index.js";

vi.setConfig({ testTimeout: 30000 });

describe("NIP-46 canonical public facade seams", () => {
  let relay: NostrRelay;
  let relayUrl: string;

  beforeEach(async () => {
    relay = new NostrRelay(0);
    await relay.start();
    relayUrl = relay.url;
  });

  afterEach(async () => {
    await relay.close();
  });

  test("client preserves success and reconnect behavior with bunker", async () => {
    const userKeys = await generateKeypair();
    const signerKeys = await generateKeypair();
    const bunker = new NostrRemoteSignerBunker({
      relays: [relayUrl],
      userPubkey: userKeys.publicKey,
      signerPubkey: signerKeys.publicKey,
      defaultPermissions: ["get_public_key", "ping"],
    });
    bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);

    const client = new NostrRemoteSignerClient({
      relays: [relayUrl],
      timeout: 2000,
    });

    try {
      await bunker.start();
      const connectionString = bunker.getConnectionString();

      await expect(client.connect(connectionString)).resolves.toBe("ack");
      await expect(client.getUserPublicKey()).resolves.toBe(userKeys.publicKey);
      await expect(client.ping()).resolves.toBe("pong");

      await client.disconnect();
      await expect(client.ping()).rejects.toBeInstanceOf(NIP46ConnectionError);

      await expect(client.connect(connectionString)).resolves.toBe("ack");
      await expect(client.ping()).resolves.toBe("pong");
    } finally {
      await client.disconnect();
      await bunker.stop();
    }
  });

  test("client cleans up a rejected connect before retrying", async () => {
    const userKeys = await generateKeypair();
    const signerKeys = await generateKeypair();
    const bunker = new NostrRemoteSignerBunker({
      relays: [relayUrl],
      userPubkey: userKeys.publicKey,
      signerPubkey: signerKeys.publicKey,
      secret: "expected-secret",
      defaultPermissions: ["get_public_key", "ping"],
    });
    bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);
    const client = new NostrRemoteSignerClient({
      relays: [relayUrl],
      timeout: 2000,
    });

    try {
      await bunker.start();
      const connectionString = bunker.getConnectionString();
      await expect(
        client.connect(
          connectionString.replace("expected-secret", "rejected-secret"),
        ),
      ).rejects.toThrow(/invalid secret/i);
      await expect(client.ping()).rejects.toBeInstanceOf(NIP46ConnectionError);

      await expect(client.connect(connectionString)).resolves.toBe("ack");
      await expect(client.ping()).resolves.toBe("pong");
    } finally {
      await client.disconnect();
      await bunker.stop();
    }
  });

  test("client surfaces typed errors on unauthorized signing, encryption, and decryption", async () => {
    const userKeys = await generateKeypair();
    const signerKeys = await generateKeypair();
    const thirdParty = await generateKeypair();
    const bunker = new NostrRemoteSignerBunker({
      relays: [relayUrl],
      userPubkey: userKeys.publicKey,
      signerPubkey: signerKeys.publicKey,
      defaultPermissions: ["get_public_key", "ping"],
    });
    bunker.setPrivateKeys(userKeys.privateKey, signerKeys.privateKey);

    const client = new NostrRemoteSignerClient({
      relays: [relayUrl],
      timeout: 2000,
    });

    try {
      await bunker.start();
      await client.connect(bunker.getConnectionString());

      await expect(
        client.signEvent({
          kind: 1,
          content: "blocked",
          created_at: Math.floor(Date.now() / 1000),
          tags: [],
        }),
      ).rejects.toBeInstanceOf(NIP46SigningError);

      await expect(
        client.nip44Encrypt(thirdParty.publicKey, "secret"),
      ).rejects.toBeInstanceOf(NIP46EncryptionError);

      await expect(
        client.nip44Decrypt(thirdParty.publicKey, "ciphertext"),
      ).rejects.toBeInstanceOf(NIP46DecryptionError);
    } finally {
      await client.disconnect();
      await bunker.stop();
    }
  });
});
