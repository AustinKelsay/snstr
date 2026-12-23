/**
 * SNSTR 1.0 — NIP-56 Content Reporting
 *
 * Demonstrates creating kind 1984 report events targeting pubkeys and events,
 * publishing via `NostrClient`, and parsing targets back out.
 *
 * Run: npx tsx examples/nip56/reporting.ts
 */

import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createReportEvent,
  getReportTargets,
  parseReportEvent,
} from "snstr/nip56";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  const reporter = await generateKeypair();
  const spammer = await generateKeypair();

  try {
    await using spammerClient = createClient({
      relays: [relay.url],
      privateKey: spammer.privateKey,
    });
    await using reporterClient = createClient({
      relays: [relay.url],
      privateKey: reporter.privateKey,
    });
    await spammerClient.connect();
    await reporterClient.connect();

    const spamNote = (
      await spammerClient.publishTextNote("BUY FREE COINS NOW!!!")
    ).event;

    const reportTemplate = createReportEvent(
      [
        { type: "p", value: spammer.publicKey, reportType: "spam" },
        {
          type: "e",
          value: spamNote.id,
          pubkey: spammer.publicKey,
          reportType: "spam",
        },
      ],
      "Automated spam flood",
    );

    const published = (await reporterClient.publish(reportTemplate)).event;
    console.log("Published report kind:", published.kind, "id:", published.id);
    console.log("Targets:", getReportTargets(published));
    console.log("Full parsed report:", parseReportEvent(published));
  } finally {
    await relay.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
