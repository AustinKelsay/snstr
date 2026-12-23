// SNSTR 1.0 — Canonical Public Surface
// All modules are universal ESM (Node 22+, browsers, React Native, Bun, Deno).
// Prefer granular subpaths (e.g. `snstr/client`, `snstr/nip44`, `snstr/nip19`) for optimal tree-shaking.

// Canonical client & networking classes
export { NostrClient, createClient } from "./nip01/client.js";
export type {
  NostrClientOptions,
  ClientPublishOptions,
  ClientSubscribeOptions,
  ClientStreamOptions,
  ClientFetchOptions,
  RateLimitConfig,
  ClientRateLimits,
  ClientConnectCallback,
  ClientErrorCallback,
  ClientNoticeCallback,
  ClientOkCallback,
  ClientClosedCallback,
  ClientAuthCallback,
  ClientEventCallbackMap,
} from "./nip01/client.js";
export { Relay } from "./nip01/relay.js";
export {
  useWebSocketImplementation,
  resetWebSocketImplementation,
} from "./utils/websocket.js";
export { RelayPool, RemoveRelayResult } from "./nip01/relayPool.js";
export type {
  RelayPoolOptions,
  PoolPublishOptions,
  PublishReport,
  PoolSubscribeOptions,
  SubscriptionHandle,
  PoolStreamOptions,
  FetchOptions,
} from "./nip01/relayPool.js";

// Core protocol types (explicit allowlist)
export {
  RelayEvent,
  RelayStatus,
  NostrKind,
  WebSocketReadyState,
  RelayErrorType,
  NIP20Prefix,
} from "./types/nostr.js";
export type {
  NostrEvent,
  EventTemplate,
  NostrFilter,
  Filter,
  Subscription,
  RelayReceivedEvent,
  RelayEventCallbacks,
  RelayEventHandler,
  PublishOptions,
  PublishResponse,
  SubscriptionOptions,
  SubscriptionResponse,
  FeeSchedule,
  RelayFees,
  RelayLimitation,
  RelayInfo,
  RelayStats,
  RelayGroup,
  ReconnectionStrategy,
  RelayCapabilities,
  MetricsCollectorOptions,
  RelayMessageStats,
  ProfileMetadata,
  RelayDebugOptions,
  RelayError,
  RelayInterface,
  ValidationOptions,
  EventOfKind,
  MetadataEvent,
  TextNoteEvent,
  RecommendRelayEvent,
  ContactsEvent,
  DirectMessageEvent,
  DeletionEvent,
  RepostEvent,
  ReactionEvent,
  BadgeAwardEvent,
  TaggedEvent,
  TagValues,
  EventTags,
  ParsedOkReason,
} from "./types/nostr.js";
export type {
  NostrClientToServerEventMessage,
  NostrServerToClientEventMessage,
  NostrEventMessage,
  NostrReqMessage,
  NostrCloseMessage,
  NostrOkMessage,
  NostrEoseMessage,
  NostrClosedMessage,
  NostrNoticeMessage,
  NostrRelayAuthMessage,
  NostrClientAuthMessage,
  NostrAuthMessage,
  NostrClientMessage,
  NostrRelayMessage,
  NostrMessage,
  RelayConnectionOptions,
} from "./types/protocol.js";

// Core utilities
export {
  generateKeypair,
  getPublicKey,
  signEvent,
  verifySignature,
  verifySignatureSync,
  sha256Hex,
} from "./utils/crypto.js";

export { getUnixTime } from "./utils/time.js";

export { Logger as ConsoleLogger, LogLevel } from "./utils/logger.js";
export type {
  DiagnosticLogArgument,
  DiagnosticLogger,
  LoggerOptions,
} from "./utils/logger.js";

export {
  createEvent,
  createSignedEvent,
  createTextNote,
  createMetadataEvent,
  createDirectMessage as createNIP04DirectMessage,
  createAddressableEvent,
  getEventHash,
  validateEvent,
  NostrValidationError,
} from "./nip01/event.js";

// NIP-42: Authentication of clients to relays
export {
  AUTH_EVENT_KIND,
  createAuthEventTemplate,
  createSignedAuthEvent,
  isAuthEvent,
  validateAuthEvent,
  parseAuthRequiredReason,
} from "./nip42/index.js";
export type { NIP42ValidationOptions } from "./nip42/index.js";

// NIP-02: Follow List
export {
  createContactListEvent,
  parseContactsFromEvent,
  parseContactsFromEventWithWarnings,
} from "./nip02/index.js";
export type {
  Contact,
  ContactListEvent,
  ParseContactsResult,
  ParseWarning,
  WarningLogger,
} from "./nip02/index.js";

// NIP-04: Encrypted Direct Message (legacy — prefer NIP-44 / NIP-17)
export {
  encrypt as encryptNIP04,
  decrypt as decryptNIP04,
  getSharedSecret as getNIP04SharedSecret,
  NIP04DecryptionError,
} from "./nip04/index.js";

// NIP-11: Relay Information Document
export {
  fetchRelayInformation,
  supportsNIP11,
  relaySupportsNIPs,
  getRelayPaymentInfo,
  relayRequiresPayment,
  useFetchImplementation,
  clearRelayInfoCache,
} from "./nip11/index.js";
export type { FetchRelayInformationOptions } from "./nip11/index.js";

// NIP-44: Versioned Encryption
export {
  encrypt as encryptNIP44,
  decrypt as decryptNIP44,
  generateNonce as generateNIP44Nonce,
  getSharedSecret as getNIP44SharedSecret,
  constantTimeEqual,
  secureWipe as secureWipeNIP44,
} from "./nip44/index.js";

// NIP-17: Private Direct Messages (Gift Wrap)
export {
  createDirectMessage,
  decryptDirectMessage,
  DM_KIND,
  FILE_KIND,
  GIFT_WRAP_KIND,
  REACTION_KIND,
  SEAL_KIND,
  type DirectMessageRumor,
} from "./nip17/index.js";

// NIP-19: bech32-encoded entities
export {
  encodeBech32,
  decodeBech32,
  decode,
  encodePublicKey,
  decodePublicKey,
  encodePrivateKey,
  decodePrivateKey,
  encodeNoteId,
  decodeNoteId,
  encodeProfile,
  decodeProfile,
  encodeEvent,
  decodeEvent,
  encodeAddress,
  decodeAddress,
  Prefix,
  TLVType,
  filterProfile,
  filterEvent,
  filterAddress,
  filterEntity,
  isValidRelayUrl,
} from "./nip19/index.js";
export type {
  ProfileData,
  EventData,
  AddressData,
  HexString,
  Bech32String,
  RelayUrl,
  TLVEntry,
  Bech32Result,
  Bech32BytesResult,
  SimpleBech32Result,
  DecodedEntity,
  Bech32Options,
  SecurityOptions,
} from "./nip19/index.js";

// NIP-21: nostr: URI scheme
export {
  encodeNostrURI,
  decodeNostrURI,
  NOSTR_URI_PREFIX,
} from "./nip21/index.js";

// NIP-05: Mapping Nostr keys to DNS-based internet identifiers
export {
  verifyNIP05,
  lookupNIP05,
  getNIP05PubKey,
  getNIP05Relays,
} from "./nip05/index.js";

// NIP-07: window.nostr capability
export {
  hasNip07Support,
  hasNip04Support,
  hasNip44Support,
  getPublicKey as getNip07PublicKey,
  signEvent as signEventWithNip07,
  encryptNip04 as encryptNip04WithExtension,
  decryptNip04 as decryptNip04WithExtension,
  encryptNip44 as encryptNip44WithExtension,
  decryptNip44 as decryptNip44WithExtension,
} from "./nip07/index.js";
export * from "./nip07/ambient.js";

// NIP-09: Event Deletion Request
export {
  createDeletionRequest,
  parseDeletionTargets,
  isDeletionRequestForEvent,
} from "./nip09/index.js";

// NIP-29: Relay-based Groups
export {
  GROUP_METADATA_KIND,
  GROUP_ADMINS_KIND,
  GROUP_MEMBERS_KIND,
  GROUP_ROLES_KIND,
  PUT_USER_KIND,
  REMOVE_USER_KIND,
  EDIT_METADATA_KIND,
  DELETE_EVENT_KIND,
  CREATE_GROUP_KIND,
  DELETE_GROUP_KIND,
  CREATE_INVITE_KIND,
  JOIN_REQUEST_KIND,
  LEAVE_REQUEST_KIND,
  GroupMembershipStatus,
  createGroupJoinRequest,
  createGroupLeaveRequest,
  createPutUserEvent,
  createRemoveUserEvent,
  createEditGroupMetadataEvent,
  createGroupMetadataEvent,
  createGroupAdminsEvent,
  createGroupMembersEvent,
  createGroupRolesEvent,
  parseGroupMetadataEvent,
  parseGroupAdminsEvent,
  parseGroupMembersEvent,
  parseGroupRolesEvent,
  reduceGroupMembers,
  reduceGroupAdmins,
  reduceGroupMembershipStatus,
  buildGroupMetadataFilters,
  buildGroupMembershipFilters,
  buildGroupContentFilters,
} from "./nip29/index.js";
export type {
  GroupMetadata,
  GroupAdmin,
  GroupRole,
  ParsedGroupMetadataEvent,
  ParsedGroupAdminsEvent,
  ParsedGroupMembersEvent,
  ParsedGroupRolesEvent,
  GroupMetadataOptions,
  GroupMetadataEditOptions,
  GroupMembershipEventOptions,
} from "./nip29/index.js";

// NIP-10: Text Note Threads
export {
  createReplyTags,
  createQuoteTag,
  parseThreadReferences,
} from "./nip10/index.js";
export type { ThreadPointer, ThreadReferences } from "./nip10/index.js";

// Signer abstractions
export {
  LocalKeySigner,
  Nip07Signer,
  Nip46Signer,
  getSignerCapabilities,
} from "./signer/index.js";
export type {
  Signer,
  SignerCapabilities,
  SignerEncryption,
  Nip07Provider,
  RemoteSigner,
} from "./signer/index.js";

// NIP-46: Remote Signing (canonical full facades only)
export {
  NostrRemoteSignerClient,
  NostrRemoteSignerBunker,
  NIP46Method,
} from "./nip46/index.js";
export type {
  NIP46Request,
  NIP46Response,
  NIP46ClientOptions,
  NIP46BunkerOptions,
  NIP46Metadata,
} from "./nip46/index.js";
export { isValidAuthUrl } from "./nip46/utils/auth.js";

// NIP-57: Lightning Zaps
export {
  createZapRequest,
  createZapReceipt,
  validateZapReceipt,
  parseZapSplit,
  calculateZapSplitAmounts,
  ZAP_REQUEST_KIND,
  ZAP_RECEIPT_KIND,
  NostrZapClient,
} from "./nip57/index.js";
export type {
  ZapRelayClient,
  ZapRequestOptions,
  ZapReceiptOptions,
  ZapValidationResult,
  LnurlPayResponse,
  LnurlSuccessAction,
  LnurlInvoiceResponse,
  ZapStats,
  ZapClientOptions,
  ZapInvoiceResult,
  ZapFilterOptions,
} from "./nip57/index.js";
export {
  fetchLnurlPayMetadata,
  supportsNostrZaps,
  decodeLnurl,
  buildZapCallbackUrl,
  extractLnurlMetadata,
  parseBolt11Invoice,
} from "./nip57/utils.js";

// NIP-47: Nostr Wallet Connect
export {
  NostrWalletConnectClient,
  parseNWCURL,
  generateNWCURL,
  NIP47ClientError,
  NostrWalletService,
  NIP47Method,
  NIP47EventKind,
  NIP47NotificationType,
  NIP47ErrorCode,
  TransactionType,
  NIP47EncryptionScheme,
} from "./nip47/index.js";
export type {
  NostrWalletServiceOptions,
  WalletImplementation,
  NIP47Request,
  NIP47Response,
  NIP47Error,
  NIP47Notification,
  NIP47Transaction,
  NIP47ConnectionOptions,
  GetInfoResponseResult,
  PaymentResponseResult,
  MakeInvoiceResponseResult,
} from "./nip47/index.js";

// NIP-50: Search Capability
export { createSearchFilter } from "./nip50/index.js";

// NIP-65: Relay List Metadata
export {
  createRelayListEvent,
  parseRelayList,
  getReadRelays,
  getWriteRelays,
  RELAY_LIST_KIND,
} from "./nip65/index.js";
export type { RelayListEntry, RelayListEvent } from "./nip65/index.js";

// NIP-56: Reporting
export {
  REPORT_KIND,
  REPORT_TYPES,
  createReportEvent,
  getReportTargets,
  parseReportEvent,
} from "./nip56/index.js";
export type {
  ReportType,
  ReportTargetTag,
  ReportTargetInput,
  ParsedReportTarget,
  ParsedReportEvent,
} from "./nip56/index.js";

// NIP-70: Protected Events
export {
  PROTECTED_TAG_NAME,
  PROTECTED_TAG,
  hasProtectedTag,
  withProtectedTag,
  inheritProtectedTag,
} from "./nip70/index.js";

// NIP-86: Relay Management API
export {
  RELAY_MANAGEMENT_CONTENT_TYPE,
  HTTP_AUTH_KIND,
  RelayManagementError,
  RelayManagementClient,
  useRelayManagementFetchImplementation,
  toRelayManagementHttpUrl,
  createHttpAuthEventTemplate,
  createHttpAuthHeader,
} from "./nip86/index.js";
export type {
  RelayManagementRequest,
  RelayManagementResponse,
  RelayManagementPubkeyEntry,
  RelayManagementEventEntry,
  RelayManagementBlockedIpEntry,
  RelayManagementClientOptions,
} from "./nip86/index.js";

// NIP-66: Relay Discovery and Liveness Monitoring
export {
  RELAY_DISCOVERY_KIND,
  RELAY_MONITOR_KIND,
  createRelayDiscoveryEvent,
  parseRelayDiscoveryEvent,
  createRelayMonitorAnnouncement,
  parseRelayMonitorAnnouncement,
} from "./nip66/index.js";
