/**
 * SNSTR 1.0 — NIP-47 Nostr Wallet Connect (NWC)
 *
 * Runs a complete in-process NWC wallet service + client over `NostrRelay`:
 * - Advertises capabilities via kind 13194 with NIP-44 v2 encryption
 * - Connects via a generated `nostr+walletconnect://` URI
 * - Calls `getInfo`, `getBalance`, `makeInvoice`, `payInvoice`, and receives
 *   an encrypted `payment_received` notification
 *
 * Run: npx tsx examples/nip47/wallet-connect.ts
 */

import { generateKeypair } from "snstr/crypto";
import {
  generateNWCURL,
  NIP47EncryptionScheme,
  NIP47Method,
  NIP47NotificationType,
  NostrWalletConnectClient,
  NostrWalletService,
  parseNWCURL,
  TransactionType,
  type NIP47Transaction,
  type WalletImplementation,
} from "snstr/nip47";
import { NostrRelay } from "snstr/testing";

function createMockWallet(pubkey: string): WalletImplementation {
  let balanceMsats = 500_000_000;
  const transactions: NIP47Transaction[] = [];

  return {
    async getInfo() {
      return {
        alias: "SNSTR Demo Wallet",
        network: "regtest",
        pubkey,
        methods: [
          NIP47Method.GET_INFO,
          NIP47Method.GET_BALANCE,
          NIP47Method.MAKE_INVOICE,
          NIP47Method.PAY_INVOICE,
          NIP47Method.LOOKUP_INVOICE,
          NIP47Method.LIST_TRANSACTIONS,
        ],
        notifications: [NIP47NotificationType.PAYMENT_RECEIVED],
        encryption: [NIP47EncryptionScheme.NIP44_V2],
      };
    },
    async getBalance() {
      return balanceMsats;
    },
    async makeInvoice(amount, description) {
      const now = Math.floor(Date.now() / 1000);
      const paymentHash = "a".repeat(64);
      const invoice = `lnbc${Math.floor(amount / 1000)}n1snstrdemo`;
      transactions.push({
        type: TransactionType.INCOMING,
        invoice,
        description,
        payment_hash: paymentHash,
        amount,
        fees_paid: 0,
        created_at: now,
      });
      return {
        invoice,
        payment_hash: paymentHash,
        amount,
        created_at: now,
        expires_at: now + 3600,
      };
    },
    async payInvoice(invoice, amount = 21_000) {
      balanceMsats -= amount;
      return {
        preimage: "b".repeat(64),
        payment_hash: "c".repeat(64),
        amount,
        fees_paid: 100,
      };
    },
    async lookupInvoice(params) {
      const found = transactions.find(
        (tx) =>
          (params.payment_hash && tx.payment_hash === params.payment_hash) ||
          (params.invoice && tx.invoice === params.invoice),
      );
      if (!found) {
        throw new Error("Invoice not found");
      }
      return found;
    },
    async listTransactions() {
      return transactions;
    },
  };
}

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const serviceKeys = await generateKeypair();
  const clientKeys = await generateKeypair();

  const service = new NostrWalletService(
    {
      relays: [relay.url],
      pubkey: serviceKeys.publicKey,
      privkey: serviceKeys.privateKey,
      name: "SNSTR Demo Wallet",
      methods: [
        NIP47Method.GET_INFO,
        NIP47Method.GET_BALANCE,
        NIP47Method.MAKE_INVOICE,
        NIP47Method.PAY_INVOICE,
        NIP47Method.LOOKUP_INVOICE,
        NIP47Method.LIST_TRANSACTIONS,
      ],
      notificationTypes: [NIP47NotificationType.PAYMENT_RECEIVED],
      authorizedClients: [clientKeys.publicKey],
      encryptionSchemes: [NIP47EncryptionScheme.NIP44_V2],
    },
    createMockWallet(serviceKeys.publicKey),
  );

  const nwcUrl = generateNWCURL({
    pubkey: serviceKeys.publicKey,
    secret: clientKeys.privateKey,
    relays: [relay.url],
  });
  console.log("NWC URI:", nwcUrl.replace(/secret=[^&]+/, "secret=<redacted>"));

  const client = new NostrWalletConnectClient({
    ...parseNWCURL(nwcUrl),
    preferredEncryption: NIP47EncryptionScheme.NIP44_V2,
  });

  try {
    await service.init();
    await client.init();

    const info = await client.getInfo();
    console.log("Wallet alias:", info?.alias, "methods:", info?.methods.length);

    console.log("Initial balance (msats):", await client.getBalance());

    const invoice = await client.makeInvoice(21_000, "Coffee tip");
    console.log("Created invoice:", invoice?.invoice);

    const payment = await client.payInvoice(invoice!.invoice, 21_000);
    console.log(
      "Paid invoice, preimage:",
      payment?.preimage.slice(0, 16) + "...",
    );
    console.log("Updated balance (msats):", await client.getBalance());

    // Push a NIP-44 encrypted notification from wallet service to client
    const notificationReceived = new Promise<void>((resolve) => {
      client.onNotification(NIP47NotificationType.PAYMENT_RECEIVED, (notif) => {
        console.log(
          "Received notification:",
          notif.notification_type,
          notif.notification,
        );
        resolve();
      });
    });

    await service.sendNotification(
      clientKeys.publicKey,
      NIP47NotificationType.PAYMENT_RECEIVED,
      { amount: 21_000, payment_hash: invoice!.payment_hash },
    );
    await notificationReceived;
  } finally {
    await client.disconnect();
    await service.disconnect();
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
