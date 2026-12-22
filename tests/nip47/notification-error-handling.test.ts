/**
 * Tests for NIP-47 notification error handling
 *
 * This test specifically verifies that notification sending failures
 * for one encryption scheme don't prevent other schemes from succeeding.
 */

import { generateKeypair } from "../../src/utils/crypto.js";
import {
  NostrWalletService,
  WalletImplementation,
  NIP47Transaction,
  TransactionType,
} from "../../src/nip47/index.js";
import type { DiagnosticLogger } from "../../src/utils/logger.js";
import {
  NIP47Method,
  NIP47NotificationType,
  NIP47EncryptionScheme,
} from "../../src/nip47/types.js";
import { NostrRelay } from "../../src/testing/index.js";

describe("NIP-47: Notification error handling", () => {
  let relay: NostrRelay;

  beforeAll(async () => {
    relay = new NostrRelay(0);
    await relay.start();
  });

  afterAll(async () => {
    if (relay) {
      await relay.close();
    }
  });

  test("should continue sending notifications even if one encryption scheme fails", async () => {
    const serviceKeys = await generateKeypair();
    const clientKeys = await generateKeypair();

    // Mock wallet implementation
    const mockWallet: WalletImplementation = {
      getInfo: vi.fn().mockResolvedValue({
        alias: "Test Wallet",
        color: "#ff0000",
        pubkey:
          "0000000000000000000000000000000000000000000000000000000000000000",
        network: "bitcoin",
        block_height: 100000,
        block_hash: "00000000000000000000000000000000",
        methods: ["get_info", "pay_invoice"],
        notification_types: ["payment_received"],
      }),
      getBalance: vi.fn().mockResolvedValue(50000000),
      payInvoice: vi.fn().mockResolvedValue({
        preimage: "test_preimage",
        payment_hash: "test_payment_hash",
      }),
      makeInvoice: vi.fn().mockResolvedValue({
        invoice: "lnbc...",
        payment_hash: "test_hash",
      }),
      lookupInvoice: vi.fn().mockResolvedValue({
        type: "incoming" as TransactionType,
        invoice: "lnbc...",
        payment_hash: "test_hash",
        amount: 1000,
        settled_at: Date.now(),
      } as NIP47Transaction),
      listTransactions: vi.fn().mockResolvedValue([]),
      signMessage: vi.fn().mockResolvedValue({
        message: "test",
        signature: "sig",
      }),
    };

    // Create service with both encryption schemes
    const diagnosticErrors: string[] = [];
    const diagnosticInfo: string[] = [];
    const logger: DiagnosticLogger = {
      error: (message) => diagnosticErrors.push(message),
      warn: () => {},
      info: (message) => diagnosticInfo.push(message),
      debug: (message) => diagnosticInfo.push(message),
      trace: () => {},
    };
    const service = new NostrWalletService(
      {
        relays: [relay.url],
        pubkey: serviceKeys.publicKey,
        privkey: serviceKeys.privateKey,
        name: "Test Service",
        methods: [NIP47Method.GET_INFO, NIP47Method.PAY_INVOICE],
        notificationTypes: [NIP47NotificationType.PAYMENT_RECEIVED],
        encryptionSchemes: [
          NIP47EncryptionScheme.NIP04,
          NIP47EncryptionScheme.NIP44_V2,
        ],
        logger,
      },
      mockWallet,
    );

    // Initialize service first
    await service.init();

    // Mock the pool's publish to track calls
    let publishCalls = 0;
    let publishErrors = 0;
    const pool = service["pool"];
    const originalPublish = pool.publish.bind(pool);

    pool.publish = vi.fn(async (relays, event, options) => {
      publishCalls++;

      // Simulate failure for NIP-04 encrypted notifications (kind 23196)
      if (event.kind === 23196) {
        publishErrors++;
        throw new Error("Simulated NIP-04 publish failure");
      }

      // Let NIP-44 notifications succeed
      return originalPublish(relays, event, options);
    });

    // Send notification
    await service.sendNotification(
      clientKeys.publicKey,
      NIP47NotificationType.PAYMENT_RECEIVED,
      {
        payment_hash: "test123",
        amount: 1000,
      },
    );

    // Verify that we attempted to publish both notifications
    expect(publishCalls).toBe(2); // One for each encryption scheme

    // Verify that NIP-04 failed and was logged
    expect(publishErrors).toBe(1);
    expect(diagnosticErrors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Failed to send NIP-04 notification:",
        ),
      ]),
    );

    // Verify that NIP-44 succeeded and was logged
    expect(diagnosticInfo).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Successfully sent NIP-44 notification",
        ),
      ]),
    );

    // Clean up
    await service.disconnect();
  });

  test("should handle all notifications failing gracefully", async () => {
    const serviceKeys = await generateKeypair();
    const clientKeys = await generateKeypair();

    const mockWallet: WalletImplementation = {
      getInfo: vi.fn().mockResolvedValue({
        alias: "Test Wallet",
        color: "#ff0000",
        pubkey:
          "0000000000000000000000000000000000000000000000000000000000000000",
        network: "bitcoin",
        block_height: 100000,
        block_hash: "00000000000000000000000000000000",
        methods: ["get_info"],
        notification_types: ["payment_received"],
      }),
      getBalance: vi.fn().mockResolvedValue(0),
      payInvoice: vi.fn(),
      makeInvoice: vi.fn(),
      lookupInvoice: vi.fn(),
      listTransactions: vi.fn(),
      signMessage: vi.fn(),
    };

    const diagnosticErrors: string[] = [];
    const logger: DiagnosticLogger = {
      error: (message) => diagnosticErrors.push(message),
      warn: () => {},
      info: () => {},
      debug: () => {},
      trace: () => {},
    };
    const service = new NostrWalletService(
      {
        relays: [relay.url],
        pubkey: serviceKeys.publicKey,
        privkey: serviceKeys.privateKey,
        name: "Test Service",
        methods: [NIP47Method.GET_INFO],
        notificationTypes: [NIP47NotificationType.PAYMENT_RECEIVED],
        encryptionSchemes: [
          NIP47EncryptionScheme.NIP04,
          NIP47EncryptionScheme.NIP44_V2,
        ],
        logger,
      },
      mockWallet,
    );

    await service.init();

    // Mock publish to always fail
    service["pool"].publish = vi
      .fn()
      .mockRejectedValue(new Error("Network error"));

    // This should not throw despite all notifications failing
    await expect(
      service.sendNotification(
        clientKeys.publicKey,
        NIP47NotificationType.PAYMENT_RECEIVED,
        { payment_hash: "test", amount: 1000 },
      ),
    ).resolves.toBeUndefined();

    // Verify both failures were logged
    expect(diagnosticErrors).toHaveLength(2);
    expect(diagnosticErrors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Failed to send NIP-04 notification"),
        expect.stringContaining("Failed to send NIP-44 notification"),
      ]),
    );

    await service.disconnect();
  });
});
