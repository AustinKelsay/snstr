import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import {
  createContactListEvent,
  parseContactsFromEventWithWarnings,
} from "snstr/nip02";
import { NostrRelay } from "snstr/testing";

async function main() {
  const relay = new NostrRelay(0);
  await relay.start();

  try {
    const alice = await generateKeypair();
    const bob = await generateKeypair();
    const carol = await generateKeypair();

    await using client = createClient({
      relays: [relay.url],
      privateKey: alice.privateKey,
      relayOptions: { autoReconnect: false },
    });

    const contactTemplate = createContactListEvent([
      { pubkey: bob.publicKey, relayUrl: relay.url, petname: "bob" },
      { pubkey: carol.publicKey, relayUrl: relay.url, petname: "carol" },
    ]);

    const report = await client.publish(contactTemplate);
    const { contacts, warnings } = parseContactsFromEventWithWarnings(
      report.event,
    );
    console.log(
      "Published contacts:",
      contacts.length,
      "warnings:",
      warnings.length,
    );
  } finally {
    await relay.close();
  }
}

await main();
