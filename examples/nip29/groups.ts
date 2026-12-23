/**
 * SNSTR 1.0 — NIP-29 Relay-Based Groups
 *
 * Demonstrates creating group metadata, membership, and moderation events,
 * parsing them, reducing membership state, and building NIP-29 filter sets.
 *
 * Run: npx tsx examples/nip29/groups.ts
 */

import { generateKeypair } from "snstr/crypto";
import { createSignedEvent } from "snstr/event";
import {
  buildGroupMembershipFilters,
  buildGroupMetadataFilters,
  createGroupJoinRequest,
  createGroupMembersEvent,
  createGroupMetadataEvent,
  createPutUserEvent,
  parseGroupMetadataEvent,
  reduceGroupMembers,
  reduceGroupMembershipStatus,
} from "snstr/nip29";

async function main() {
  const relayAdmin = await generateKeypair();
  const alice = await generateKeypair();
  const bob = await generateKeypair();
  const groupId = "snstr-builders";
  const now = Math.floor(Date.now() / 1000);

  // 1. Group metadata event (kind 39000)
  const metadataUnsigned = createGroupMetadataEvent(
    groupId,
    relayAdmin.privateKey,
    {
      name: "SNSTR Builders",
      about: "Discussing SNSTR 1.0 and Nostr tooling",
      private: false,
      restricted: true,
    },
  );
  const metadataEvent = await createSignedEvent(
    metadataUnsigned,
    relayAdmin.privateKey,
  );
  console.log("Parsed group metadata:", parseGroupMetadataEvent(metadataEvent));

  // 2. Alice requests to join (kind 9021), then admin admits Alice & Bob (kind 9000 + kind 39002)
  const joinReq = await createSignedEvent(
    createGroupJoinRequest(groupId, alice.privateKey, {
      content: "Hey! Would love to join.",
      created_at: now - 20,
    }),
    alice.privateKey,
  );

  const putAlice = await createSignedEvent(
    createPutUserEvent(groupId, alice.publicKey, relayAdmin.privateKey, {
      roles: ["member"],
      created_at: now - 10,
    }),
    relayAdmin.privateKey,
  );

  const membersSnapshot = await createSignedEvent(
    {
      ...createGroupMembersEvent(groupId, relayAdmin.privateKey, [
        alice.publicKey,
        bob.publicKey,
      ]),
      created_at: now,
    },
    relayAdmin.privateKey,
  );

  const timeline = [joinReq, putAlice, membersSnapshot];
  console.log("Reduced members:", reduceGroupMembers(timeline, groupId));
  console.log(
    "Alice membership status:",
    reduceGroupMembershipStatus(timeline, alice.publicKey, groupId),
  );
  console.log("Metadata filters:", buildGroupMetadataFilters(groupId));
  console.log(
    "Membership filters:",
    buildGroupMembershipFilters(groupId, alice.publicKey),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
