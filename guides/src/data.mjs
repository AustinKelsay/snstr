/**
 * Single source of truth for SNSTR 1.0 guides (`index.html`, `GUIDE.md`, `llms.txt`).
 * Cross-checked against `package.json`, `examples/`, and `evals/` during `guides:build` and `guides:qa`.
 */

export const SUBPATH_DOCS = {
  ".": {
    importPath: "snstr",
    summary: "Full canonical universal public surface (all core classes, WebSocket override helpers, and 23 NIP modules)",
    keyExports: ["createClient", "NostrClient", "RelayPool", "Relay", "LocalKeySigner", "generateKeypair", "useWebSocketImplementation", "resetWebSocketImplementation", "isValidAuthUrl"],
  },
  "./crypto": {
    importPath: "snstr/crypto",
    summary: "BIP-340 Schnorr keygen, signing, verification, and SHA-256 helpers",
    keyExports: ["generateKeypair", "getPublicKey", "signEvent", "verifySignature", "verifySignatureSync", "sha256Hex"],
  },
  "./event": {
    importPath: "snstr/event",
    summary: "NIP-01 event constructors, hashing, signing, and strict event validation",
    keyExports: ["createEvent", "createSignedEvent", "createTextNote", "createMetadataEvent", "createAddressableEvent", "getEventHash", "validateEvent"],
  },
  "./validation": {
    importPath: "snstr/validation",
    summary: "Centralized NIP-01 event, signature, and relay ingress validation",
    keyExports: ["validateSignedNostrEvent", "sanitizeUnsignedNostrEvent", "NostrValidationError"],
  },
  "./types": {
    importPath: "snstr/types",
    summary: "Core Nostr TypeScript types, enums, filters, and RelayInterface",
    keyExports: ["RelayEvent", "RelayStatus", "NostrKind", "NIP20Prefix", "NostrEvent", "Filter", "RelayInterface"],
  },
  "./protocol": {
    importPath: "snstr/protocol",
    summary: "Wire message tuple definitions (EVENT, REQ, CLOSE, OK, EOSE, CLOSED, NOTICE, AUTH)",
    keyExports: ["NostrClientMessage", "NostrRelayMessage", "RelayConnectionOptions"],
  },
  "./signer": {
    importPath: "snstr/signer",
    summary: "Composable Signer interface and implementations for local, NIP-07, and NIP-46 signing",
    keyExports: ["LocalKeySigner", "Nip07Signer", "Nip46Signer", "getSignerCapabilities", "Signer"],
  },
  "./relay": {
    importPath: "snstr/relay",
    summary: "Single-relay WebSocket client implementing RelayInterface with reconnect and AbortSignal",
    keyExports: ["Relay"],
  },
  "./pool": {
    importPath: "snstr/pool",
    summary: "Multi-relay RelayPool with PublishReport, fetchMany/fetchOne, stream, and deduplication",
    keyExports: ["RelayPool", "RemoveRelayResult", "PublishReport", "SubscriptionHandle", "FetchOptions"],
  },
  "./client": {
    importPath: "snstr/client",
    summary: "Canonical signer-first NostrClient and createClient factory with AsyncDisposable cleanup",
    keyExports: ["NostrClient", "createClient", "NostrClientOptions"],
  },
  "./nip02": {
    importPath: "snstr/nip02",
    summary: "NIP-02 follow lists (kind 3) with structured warning diagnostics",
    keyExports: ["createContactListEvent", "parseContactsFromEvent", "parseContactsFromEventWithWarnings"],
  },
  "./nip04": {
    importPath: "snstr/nip04",
    summary: "NIP-04 legacy AES-256-CBC encrypted DMs (universal, prefer NIP-44/NIP-17 for new apps)",
    keyExports: ["encrypt", "decrypt", "getSharedSecret", "NIP04DecryptionError"],
  },
  "./nip05": {
    importPath: "snstr/nip05",
    summary: "NIP-05 DNS-based internet identifier lookup and verification",
    keyExports: ["verifyNIP05", "lookupNIP05", "getNIP05PubKey", "getNIP05Relays"],
  },
  "./nip07": {
    importPath: "snstr/nip07",
    summary: "NIP-07 window.nostr capability checks and browser extension wrappers",
    keyExports: ["hasNip07Support", "hasNip44Support", "getPublicKey", "signEvent", "encryptNip44", "decryptNip44"],
  },
  "./nip07-ambient": {
    importPath: "snstr/nip07-ambient",
    summary: "Ambient TypeScript declarations augmenting Window with window.nostr",
    keyExports: ["Window.nostr augmentation"],
  },
  "./nip09": {
    importPath: "snstr/nip09",
    summary: "NIP-09 event deletion requests (kind 5), target parsing, and matching",
    keyExports: ["createDeletionRequest", "parseDeletionTargets", "isDeletionRequestForEvent"],
  },
  "./nip10": {
    importPath: "snstr/nip10",
    summary: "NIP-10 marked thread reply tags, quote tags, and thread reference parsing",
    keyExports: ["createReplyTags", "createQuoteTag", "parseThreadReferences"],
  },
  "./nip11": {
    importPath: "snstr/nip11",
    summary: "NIP-11 relay information document fetch with caching and custom fetch injection",
    keyExports: ["fetchRelayInformation", "supportsNIP11", "relaySupportsNIPs", "relayRequiresPayment"],
  },
  "./nip17": {
    importPath: "snstr/nip17",
    summary: "NIP-17 gift-wrapped private direct messages (kind 14 rumor -> kind 13 seal -> kind 1059 wrap)",
    keyExports: ["createDirectMessage", "decryptDirectMessage", "DM_KIND", "SEAL_KIND", "GIFT_WRAP_KIND"],
  },
  "./nip19": {
    importPath: "snstr/nip19",
    summary: "NIP-19 bech32 entity codecs (npub, nsec, note, nprofile, nevent, naddr) and URL filters",
    keyExports: ["encodePublicKey", "decodePublicKey", "encodeProfile", "encodeEvent", "encodeAddress", "decode", "filterEntity", "isValidRelayUrl"],
  },
  "./nip21": {
    importPath: "snstr/nip21",
    summary: "NIP-21 nostr: URI scheme encoding and decoding (rejects nsec)",
    keyExports: ["encodeNostrURI", "decodeNostrURI", "NOSTR_URI_PREFIX"],
  },
  "./nip29": {
    importPath: "snstr/nip29",
    summary: "NIP-29 relay-based groups, admin/member events, filters, and state reducers",
    keyExports: ["createGroupJoinRequest", "parseGroupMetadataEvent", "reduceGroupMembers", "buildGroupContentFilters"],
  },
  "./nip42": {
    importPath: "snstr/nip42",
    summary: "NIP-42 relay AUTH challenge signing (kind 22242), validation, and reason parsing",
    keyExports: ["AUTH_EVENT_KIND", "createAuthEventTemplate", "createSignedAuthEvent", "validateAuthEvent", "parseAuthRequiredReason"],
  },
  "./nip44": {
    importPath: "snstr/nip44",
    summary: "NIP-44 v2 versioned authenticated encryption (ChaCha20 + HMAC-SHA256 + HKDF + padding)",
    keyExports: ["encrypt", "decrypt", "generateNonce", "getSharedSecret", "constantTimeEqual", "secureWipe"],
  },
  "./nip46": {
    importPath: "snstr/nip46",
    summary: "NIP-46 Nostr Connect remote signer bunker and client (universal browser/Node/Bun)",
    keyExports: ["NostrRemoteSignerClient", "NostrRemoteSignerBunker", "NIP46Method", "parseConnectionString", "buildConnectionString"],
  },
  "./nip47": {
    importPath: "snstr/nip47",
    summary: "NIP-47 Nostr Wallet Connect client, wallet service, URI helpers, and notifications",
    keyExports: ["NostrWalletConnectClient", "NostrWalletService", "parseNWCURL", "generateNWCURL", "NIP47Method", "NIP47EncryptionScheme"],
  },
  "./nip50": {
    importPath: "snstr/nip50",
    summary: "NIP-50 full-text search filter construction",
    keyExports: ["createSearchFilter"],
  },
  "./nip56": {
    importPath: "snstr/nip56",
    summary: "NIP-56 content reporting events (kind 1984) and target parsers",
    keyExports: ["REPORT_KIND", "REPORT_TYPES", "createReportEvent", "parseReportEvent"],
  },
  "./nip57": {
    importPath: "snstr/nip57",
    summary: "NIP-57 Lightning Zaps, NostrZapClient, receipt validation, bolt11 parsing, and zap splits",
    keyExports: ["NostrZapClient", "createZapRequest", "createZapReceipt", "validateZapReceipt", "parseZapSplit", "calculateZapSplitAmounts"],
  },
  "./nip65": {
    importPath: "snstr/nip65",
    summary: "NIP-65 relay list metadata (kind 10002) read/write relay extraction",
    keyExports: ["RELAY_LIST_KIND", "createRelayListEvent", "parseRelayList", "getReadRelays", "getWriteRelays"],
  },
  "./nip66": {
    importPath: "snstr/nip66",
    summary: "NIP-66 relay discovery (kind 30166) and monitor announcements (kind 10166)",
    keyExports: ["createRelayDiscoveryEvent", "parseRelayDiscoveryEvent", "createRelayMonitorAnnouncement", "parseRelayMonitorAnnouncement"],
  },
  "./nip70": {
    importPath: "snstr/nip70",
    summary: "NIP-70 protected event tag helpers ([\"-\"])",
    keyExports: ["PROTECTED_TAG", "hasProtectedTag", "withProtectedTag", "inheritProtectedTag"],
  },
  "./nip86": {
    importPath: "snstr/nip86",
    summary: "NIP-86 relay management JSON-RPC client with NIP-98 HTTP auth",
    keyExports: ["RelayManagementClient", "createHttpAuthHeader", "toRelayManagementHttpUrl", "RelayManagementError"],
  },
  "./testing": {
    importPath: "snstr/testing",
    summary: "In-memory/TCP ephemeral NostrRelay with fault controls and relay test hooks",
    keyExports: ["NostrRelay", "installPoolTestRelay", "dispatchRelayMessage"],
  },
};

export const NIP_MATRIX = [
  {
    nip: "NIP-01",
    number: 1,
    title: "Basic Protocol Flow",
    category: "core",
    subpath: "snstr/client, snstr/pool, snstr/relay, snstr/event",
    symbols: ["createClient", "RelayPool", "Relay", "createSignedEvent", "validateEvent"],
    example: "examples/basic-example.ts",
    evalGates: ["nip01_mixed_relays_tiebreak", "mixed_5_relay_publish_partition", "browser_ardia_esm_webcrypto_ws"],
    summary: "Events, Schnorr signing, Relay/RelayPool/NostrClient stack, and canonical replaceable/addressable tie-breaking.",
  },
  {
    nip: "NIP-02",
    number: 2,
    title: "Follow List",
    category: "social",
    subpath: "snstr/nip02",
    symbols: ["createContactListEvent", "parseContactsFromEvent", "parseContactsFromEventWithWarnings"],
    example: "examples/nip02/contacts.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Kind 3 contact list creation and resilient parsing with structured WarningLogger diagnostics.",
  },
  {
    nip: "NIP-04",
    number: 4,
    title: "Legacy Encrypted DM",
    category: "crypto",
    subpath: "snstr/nip04",
    symbols: ["encrypt", "decrypt", "getSharedSecret", "NIP04DecryptionError"],
    example: "examples/nip04/direct-message.ts",
    evalGates: ["nip17_44_04_nak_interop"],
    summary: "Synchronous universal AES-256-CBC interop for legacy kind 4 DMs (prefer NIP-44/NIP-17 for new apps).",
  },
  {
    nip: "NIP-05",
    number: 5,
    title: "DNS Internet Identifiers",
    category: "identity",
    subpath: "snstr/nip05",
    symbols: ["verifyNIP05", "lookupNIP05", "getNIP05PubKey", "getNIP05Relays"],
    example: "examples/nip05/verify.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Maps name@domain identifiers to hex pubkeys and relay hints via .well-known/nostr.json.",
  },
  {
    nip: "NIP-07",
    number: 7,
    title: "Browser Extension Signer",
    category: "signing-payments",
    subpath: "snstr/nip07, snstr/signer",
    symbols: ["Nip07Signer", "hasNip07Support", "hasNip44Support", "signEvent"],
    example: "examples/nip07/signer.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Wraps window.nostr (or an injected Nip07Provider) as a first-class Signer for NostrClient.",
  },
  {
    nip: "NIP-09",
    number: 9,
    title: "Event Deletion Request",
    category: "core",
    subpath: "snstr/nip09",
    symbols: ["createDeletionRequest", "parseDeletionTargets", "isDeletionRequestForEvent"],
    example: "examples/nip09/deletion.ts",
    evalGates: ["nip09_deletion"],
    summary: "Kind 5 deletion requests targeting event IDs, addressable coordinates, and kinds.",
  },
  {
    nip: "NIP-10",
    number: 10,
    title: "Text Note Threads",
    category: "social",
    subpath: "snstr/nip10",
    symbols: ["createReplyTags", "createQuoteTag", "parseThreadReferences"],
    example: "examples/nip10/threads.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Marked root/reply/mention e-tags and thread reference parsing with positional fallback.",
  },
  {
    nip: "NIP-11",
    number: 11,
    title: "Relay Information Document",
    category: "relay",
    subpath: "snstr/nip11",
    symbols: ["fetchRelayInformation", "supportsNIP11", "relaySupportsNIPs", "relayRequiresPayment"],
    example: "examples/nip11/relay-info.ts",
    evalGates: ["nip11_relay_info"],
    summary: "Fetches relay capability JSON with Accept: application/nostr+json, caching, and injectable fetch.",
  },
  {
    nip: "NIP-17",
    number: 17,
    title: "Private Direct Messages",
    category: "crypto",
    subpath: "snstr/nip17",
    symbols: ["createDirectMessage", "decryptDirectMessage", "GIFT_WRAP_KIND", "SEAL_KIND", "DM_KIND"],
    example: "examples/nip17/private-dm.ts",
    evalGates: ["nip17_44_04_nak_interop"],
    summary: "Metadata-private gift-wrapped DMs combining kind 14 rumor, kind 13 seal, and kind 1059 ephemeral wrap.",
  },
  {
    nip: "NIP-19",
    number: 19,
    title: "bech32-Encoded Entities",
    category: "identity",
    subpath: "snstr/nip19",
    symbols: ["encodePublicKey", "encodeProfile", "encodeEvent", "encodeAddress", "decode", "filterEntity"],
    example: "examples/nip19/entities.ts",
    evalGates: ["nip19_21_nak_crosscheck"],
    summary: "Encodes/decodes npub, nsec, note, nprofile, nevent, and naddr with relay URL safety filters.",
  },
  {
    nip: "NIP-21",
    number: 21,
    title: "nostr: URI Scheme",
    category: "identity",
    subpath: "snstr/nip21",
    symbols: ["encodeNostrURI", "decodeNostrURI", "NOSTR_URI_PREFIX"],
    example: "examples/nip21/nostr-uri.ts",
    evalGates: ["nip19_21_nak_crosscheck"],
    summary: "Wraps and unwraps shareable NIP-19 entities as nostr: URIs while rejecting nsec secrets.",
  },
  {
    nip: "NIP-29",
    number: 29,
    title: "Relay-Based Groups",
    category: "social",
    subpath: "snstr/nip29",
    symbols: ["createGroupJoinRequest", "parseGroupMetadataEvent", "reduceGroupMembers", "buildGroupContentFilters"],
    example: "examples/nip29/groups.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Group metadata, membership/admin events, filter builders, and deterministic membership reducers.",
  },
  {
    nip: "NIP-42",
    number: 42,
    title: "Relay Authentication",
    category: "relay",
    subpath: "snstr/nip42",
    symbols: ["createSignedAuthEvent", "validateAuthEvent", "parseAuthRequiredReason", "AUTH_EVENT_KIND"],
    example: "examples/nip42/auth.ts",
    evalGates: ["nip42_auth_challenge_retry"],
    summary: "Handles AUTH challenges via kind 22242 signed proofs and client.authenticate(url, challenge).",
  },
  {
    nip: "NIP-44",
    number: 44,
    title: "Versioned Encryption (v2)",
    category: "crypto",
    subpath: "snstr/nip44",
    symbols: ["encrypt", "decrypt", "generateNonce", "getSharedSecret", "constantTimeEqual"],
    example: "examples/nip44/encryption.ts",
    evalGates: ["nip17_44_04_nak_interop", "crypto_throughput_sanity"],
    summary: "Authenticated ChaCha20 + HMAC-SHA256 + HKDF encryption with length-hiding padding.",
  },
  {
    nip: "NIP-46",
    number: 46,
    title: "Remote Signing (Bunker)",
    category: "signing-payments",
    subpath: "snstr/nip46, snstr/signer",
    symbols: ["NostrRemoteSignerClient", "NostrRemoteSignerBunker", "Nip46Signer", "NIP46Method"],
    example: "examples/nip46/remote-signing.ts",
    evalGates: ["nip46_remote_signer_real_relay"],
    summary: "Universal remote signer bunker and client over kind 24133 with Nip46Signer composition.",
  },
  {
    nip: "NIP-47",
    number: 47,
    title: "Nostr Wallet Connect",
    category: "signing-payments",
    subpath: "snstr/nip47",
    symbols: ["NostrWalletConnectClient", "NostrWalletService", "parseNWCURL", "generateNWCURL"],
    example: "examples/nip47/wallet-connect.ts",
    evalGates: ["nip47_nwc_real_relay"],
    summary: "Encrypted Lightning wallet RPC client and service with NIP-44 v2 support and payment notifications.",
  },
  {
    nip: "NIP-50",
    number: 50,
    title: "Search Capability",
    category: "relay",
    subpath: "snstr/nip50",
    symbols: ["createSearchFilter"],
    example: "examples/nip50/search.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Typed search filter helper for relays supporting full-text query filters.",
  },
  {
    nip: "NIP-56",
    number: 56,
    title: "Reporting",
    category: "social",
    subpath: "snstr/nip56",
    symbols: ["createReportEvent", "parseReportEvent", "getReportTargets", "REPORT_KIND"],
    example: "examples/nip56/reporting.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Kind 1984 moderation report builders and parsers for accounts, events, and blobs.",
  },
  {
    nip: "NIP-57",
    number: 57,
    title: "Lightning Zaps",
    category: "signing-payments",
    subpath: "snstr/nip57",
    symbols: ["NostrZapClient", "createZapRequest", "validateZapReceipt", "parseZapSplit", "calculateZapSplitAmounts"],
    example: "examples/nip57/zaps.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Kind 9734/9735 zap requests, bolt11 description-hash verification, anonymous zaps, and splits.",
  },
  {
    nip: "NIP-65",
    number: 65,
    title: "Relay List Metadata",
    category: "relay",
    subpath: "snstr/nip65",
    symbols: ["createRelayListEvent", "parseRelayList", "getReadRelays", "getWriteRelays"],
    example: "examples/nip65/relay-list.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Kind 10002 outbox-model read and write relay list creation and extraction.",
  },
  {
    nip: "NIP-66",
    number: 66,
    title: "Relay Discovery & Monitoring",
    category: "relay",
    subpath: "snstr/nip66",
    symbols: ["createRelayDiscoveryEvent", "parseRelayDiscoveryEvent", "createRelayMonitorAnnouncement"],
    example: "examples/nip66/relay-discovery.ts",
    evalGates: ["examples_execute_clean"],
    summary: "Kind 30166 relay liveness discovery observations and kind 10166 monitor announcements.",
  },
  {
    nip: "NIP-70",
    number: 70,
    title: "Protected Events",
    category: "core",
    subpath: "snstr/nip70",
    symbols: ["PROTECTED_TAG", "hasProtectedTag", "withProtectedTag", "inheritProtectedTag"],
    example: "examples/nip70/protected-events.ts",
    evalGates: ["nip70_protected_rejection"],
    summary: "Marks events with [\"-\"] so compliant relays only accept publication from the authenticated author.",
  },
  {
    nip: "NIP-86",
    number: 86,
    title: "Relay Management API",
    category: "relay",
    subpath: "snstr/nip86",
    symbols: ["RelayManagementClient", "createHttpAuthHeader", "toRelayManagementHttpUrl"],
    example: "examples/nip86/relay-management.ts",
    evalGates: ["nip86_rpc_nip98_auth"],
    summary: "JSON-RPC relay administration over HTTP authenticated with NIP-98 kind 27235 headers.",
  },
];

export const RECIPES = [
  {
    id: "agent-cli",
    title: "AI Agent / CLI Workflow",
    subtitle: "Clean exit, structured PublishReport, bounded fetchMany, and AsyncDisposable",
    description:
      "Use createClient() with LocalKeySigner and `await using` so Node 22+ and Bun scripts drain sockets cleanly and exit with code 0 without leaked handles. Always inspect report.ok, report.accepted, report.rejected, and report.failed instead of assuming publish throws on partial outages.",
    code: `import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { LocalKeySigner } from "snstr/signer";

const { privateKey, publicKey } = await generateKeypair();

await using client = createClient({
  relays: ["wss://relay.example.com", "wss://nos.example.org"],
  signer: new LocalKeySigner(privateKey),
  relayOptions: { autoReconnect: false, connectionTimeout: 3000 },
});

const report = await client.publishTextNote("Agent heartbeat from SNSTR 1.0", [
  ["t", "agent"],
], { minSuccess: 1, timeout: 4000 });

console.log({
  ok: report.ok,
  accepted: report.accepted,
  rejected: Object.fromEntries(report.rejected),
  failed: Array.from(report.failed.keys()),
});

const notes = await client.fetchMany(
  [{ kinds: [1], authors: [publicKey], limit: 10 }],
  { timeout: 5000, eoseTimeoutMs: 1500, limit: 10 },
);

for await (const event of client.stream(
  [{ kinds: [1], authors: [publicKey], limit: 5 }],
  { closeOnEose: true, eoseTimeoutMs: 1500 },
)) {
  console.log(event.id, event.content);
}`,
  },
  {
    id: "nextjs-nip07",
    title: "Next.js / Browser with NIP-07",
    subtitle: "Universal ESM with read-only SSR fallback and window.nostr signing",
    description:
      "SNSTR 1.0 contains zero Node built-ins in its universal runtime graph, so it imports identically in React Client Components, Edge handlers, and browsers. Start read-only during render, then attach Nip07Signer once the user connects their browser extension.",
    code: `import { createClient } from "snstr/client";
import { hasNip07Support } from "snstr/nip07";
import { Nip07Signer, getSignerCapabilities } from "snstr/signer";

export async function publishWithBrowserExtension(content: string) {
  if (!hasNip07Support()) {
    throw new Error("No NIP-07 extension detected on window.nostr");
  }

  const signer = new Nip07Signer();
  const caps = getSignerCapabilities(signer);
  console.log("Extension capabilities:", caps);

  await using client = createClient({
    relays: ["wss://relay.example.com"],
    signer,
  });

  const report = await client.publishTextNote(content);
  if (!report.ok) {
    throw new Error(\`Publish rejected or failed on all relays\`);
  }
  return report.event;
}`,
  },
  {
    id: "testing-vs-lab",
    title: "Testing: snstr/testing vs Local strfry Lab",
    subtitle: "Fast unit/integration tests in-process vs real relay binaries for protocol proof",
    description:
      "Use NostrRelay from snstr/testing for millisecond unit and fault-injection tests (including requireAuth and rejectEventsWith). Run `npm run eval:run` when you want end-to-end verification against real strfry, nostr-rs-relay, Go chaos-relay, nak CLI, and headless Ardia.",
    code: `import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { NostrRelay } from "snstr/testing";

const healthy = new NostrRelay(0);
const rateLimited = new NostrRelay(0, {
  rejectEventsWith: "rate-limited: slow down",
});
await Promise.all([healthy.start(), rateLimited.start()]);

try {
  const keys = await generateKeypair();
  await using client = createClient({
    relays: [healthy.url, rateLimited.url],
    privateKey: keys.privateKey,
    relayOptions: { autoReconnect: false },
  });

  const report = await client.publishTextNote("Fault partition check", [], {
    minSuccess: 1,
  });
  console.log("ok:", report.ok);
  console.log("accepted:", report.accepted);
  console.log("rejected:", Object.fromEntries(report.rejected));
} finally {
  await Promise.all([healthy.close(), rateLimited.close()]);
}`,
  },
  {
    id: "migration-0x-to-1x",
    title: "0.6.x to 1.0 Migration",
    subtitle: "Drop init ceremonies, replace Nostr/querySync with NostrClient/fetchMany",
    description:
      "SNSTR 1.0 removes all 0.x compatibility aliases (ADR 0003) and crypto initialization ceremonies. Move directly to createClient(), RelayPool.fetchMany/fetchOne, NostrRemoteSignerClient, NostrZapClient, and granular subpath imports.",
    code: `import { createClient } from "snstr/client";
import { generateKeypair } from "snstr/crypto";
import { encrypt as encryptNIP44, decrypt as decryptNIP44 } from "snstr/nip44";
import { NostrRemoteSignerClient } from "snstr/nip46";
import { NostrZapClient } from "snstr/nip57";
import { LocalKeySigner } from "snstr/signer";

// All @noble/* v2 cryptography works synchronously out of the box in v1.0.0
const alice = await generateKeypair();
const bob = await generateKeypair();
const ciphertext = encryptNIP44("Hello Bob", alice.privateKey, bob.publicKey);
const plaintext = decryptNIP44(ciphertext, bob.privateKey, alice.publicKey);

await using client = createClient({
  relays: ["wss://relay.example.com"],
  signer: new LocalKeySigner(alice.privateKey),
});

// Fetch deduplicated, NIP-01 sorted events
const notes = await client.fetchMany([{ kinds: [1], limit: 5 }]);

// Compose NostrZapClient over NostrClient
const zapClient = new NostrZapClient({ client });

// Use the canonical NIP-46 remote signer client
const remoteSigner = new NostrRemoteSignerClient({
  relays: ["wss://relay.example.com"],
});
void [plaintext, notes, zapClient, remoteSigner];`,
  },
];

export const MIGRATION_TABLE = [
  { removed: "Nostr (new Nostr(...))", replacement: "NostrClient / createClient (snstr/client)" },
  { removed: "Nip07Nostr", replacement: "createClient({ signer: new Nip07Signer() })" },
  { removed: "pool.querySync(...) / pool.get(...)", replacement: "pool.fetchMany(...) / pool.fetchOne(...) (snstr/pool)" },
  { removed: "pool.publish(...) -> Promise<PublishResponse>[]", replacement: "pool.publish(...) -> Promise<PublishReport>" },
  { removed: "initializeCrypto / initializeNIP04Crypto / initializeNIP17Crypto", replacement: "Removed (all @noble/* v2 crypto works synchronously out of the box)" },
  { removed: "SimpleNIP46Client / SimpleNIP46Bunker", replacement: "NostrRemoteSignerClient / NostrRemoteSignerBunker (snstr/nip46)" },
  { removed: "client.getPublicKey() (NIP-46)", replacement: "client.getUserPublicKey() (or Nip46Signer.getPublicKey())" },
  { removed: "ZapClient", replacement: "NostrZapClient ({ client: nostrClient }) (snstr/nip57)" },
  { removed: "nwcClient.getNostrClient()", replacement: "nwcClient.getRelayPool() (snstr/nip47)" },
  { removed: "nip19.validateRelayUrl", replacement: "isValidRelayUrl (snstr/nip19)" },
  { removed: "RelayInformation", replacement: "RelayInfo (snstr/types)" },
];

export const GOTCHAS = [
  {
    title: "PublishReport does not throw on partial outages",
    detail:
      "pool.publish() and client.publishTextNote() return a PublishReport ({ event, ok, accepted, rejected, failed, results }). `ok` is true when `accepted.length >= minSuccess` (default 1). Inspect `rejected` (OK=false from relay) separately from `failed` (network/timeout errors).",
  },
  {
    title: "fetchMany() deduplicates, resolves replaceable events, and applies limit post-merge",
    detail:
      "Pass `limit` inside each filter to bound relay work AND pass `{ limit, timeout, eoseTimeoutMs }` in FetchOptions to bound merged output. Replaceable (0, 3, 10000-19999) and addressable (30000-39999) winners follow strict NIP-01 tie-breaking: newest `created_at`, then lexicographically smallest `id`.",
  },
  {
    title: "Argument order differs between NIP-44 and NIP-04",
    detail:
      "NIP-44 uses `encryptNIP44(plaintext, senderPrivkey, recipientPubkey)` and `decryptNIP44(ciphertext, recipientPrivkey, senderPubkey)`. Legacy NIP-04 uses `encryptNIP04(senderPrivkey, recipientPubkey, plaintext)` and `decryptNIP04(recipientPrivkey, senderPubkey, ciphertext)`.",
  },
  {
    title: "createTextNote() returns an unsigned event; signEvent() takes an eventId hex",
    detail:
      "Use `client.publishTextNote(content, tags)` to sign and publish in one call. For standalone signing, pass an unsigned event to `createSignedEvent(unsignedEvent, privateKey)` (not `signEvent`, which signs a 64-char event hash).",
  },
  {
    title: "NIP-46 connect() returns ack/secret, not the user pubkey",
    detail:
      "After `await remoteClient.connect(bunkerUri)`, call `await remoteClient.getUserPublicKey()` or wrap `remoteClient` in `new Nip46Signer(remoteClient)` and pass it to `createClient({ signer })`.",
  },
  {
    title: "Always close clients/pools (or use await using) for clean exit",
    detail:
      "NostrClient and RelayPool implement AsyncDisposable (`await using`). Calling `await client.close()` or `await pool.close()` drains sockets and timers so Node 22+ and Bun exit naturally with code 0.",
  },
];
