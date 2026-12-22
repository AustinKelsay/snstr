import {
  NostrRemoteSignerClient,
  NostrRemoteSignerBunker,
} from "../../src/nip46/index.js";
import { NostrRelay } from "../../src/testing/index.js";
import { generateKeypair } from "../../src/utils/crypto.js";

export interface TestSetup {
  relay: NostrRelay;
  relayUrl: string;
  userKeypair: { publicKey: string; privateKey: string };
  signerKeypair: { publicKey: string; privateKey: string };
  client?: NostrRemoteSignerClient;
  bunker?: NostrRemoteSignerBunker;
}

export class TestManager {
  private setups: TestSetup[] = [];
  private usedPorts: Set<number> = new Set();

  async createTestSetup(preferredPort?: number): Promise<TestSetup> {
    const port =
      preferredPort && !this.usedPorts.has(preferredPort) ? preferredPort : 0;

    const relay = new NostrRelay(port);
    await relay.start();

    const relayUrl = new URL(relay.url);
    const actualPort = parseInt(relayUrl.port);
    if (!isNaN(actualPort)) {
      this.usedPorts.add(actualPort);
    }

    const setup: TestSetup = {
      relay,
      relayUrl: relay.url,
      userKeypair: await generateKeypair(),
      signerKeypair: await generateKeypair(),
    };

    this.setups.push(setup);
    return setup;
  }

  async createConnectedPair(setup: TestSetup): Promise<{
    client: NostrRemoteSignerClient;
    bunker: NostrRemoteSignerBunker;
  }> {
    const bunker = new NostrRemoteSignerBunker({
      relays: [setup.relayUrl],
      userPubkey: setup.userKeypair.publicKey,
      signerPubkey: setup.signerKeypair.publicKey,
      defaultPermissions: [
        "get_public_key",
        "ping",
        "sign_event",
        "nip04_encrypt",
        "nip04_decrypt",
        "nip44_encrypt",
        "nip44_decrypt",
      ],
    });

    bunker.setSignerPrivateKey(setup.signerKeypair.privateKey);
    bunker.setUserPrivateKey(setup.userKeypair.privateKey);

    const client = new NostrRemoteSignerClient({
      relays: [setup.relayUrl],
      timeout: 2000,
    });

    await bunker.start();

    const connectionString = bunker.getConnectionString();
    await client.connect(connectionString);

    setup.client = client;
    setup.bunker = bunker;

    return { client, bunker };
  }

  async cleanup(): Promise<void> {
    // Clean up all setups in parallel for better performance
    await Promise.all(
      this.setups.map(async (setup) => {
        try {
          // Disconnect client first
          if (setup.client) {
            try {
              await setup.client.disconnect();
            } catch (e) {
              // Ignore disconnect errors during cleanup
            }
          }

          // Stop bunker
          if (setup.bunker) {
            try {
              await setup.bunker.stop();
            } catch (e) {
              // Ignore stop errors during cleanup
            }
          }

          // Stop relay
          if (setup.relay) {
            try {
              await setup.relay.close();
            } catch (e) {
              // Ignore relay stop errors during cleanup
            }
          }
        } catch (e) {
          // Ignore all cleanup errors
        }
      }),
    );

    // Clear setups
    this.setups = [];

    // Reduce cleanup delay from 100ms to 25ms
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// Global test manager for automatic cleanup
export const globalTestManager = new TestManager();

// Setup global cleanup
if (typeof afterAll !== "undefined") {
  afterAll(async () => {
    await globalTestManager.cleanup();
  });
}
