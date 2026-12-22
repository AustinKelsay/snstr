// Install the Node WebSocket implementation before loading Relay/Nostr modules.
// The browser/React Native entry intentionally relies on the platform global.


// Export canonical client & networking classes
export { NostrClient, createClient } from "./nip01/client.js";
export type {
  NostrClientOptions,
  ClientPublishOptions,
  ClientSubscribeOptions,
  ClientStreamOptions,
  ClientFetchOptions,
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
// Temporary transitional export until Milestone 4 completes protocol migrations
export { Nostr } from "./nip01/nostr.js";

// Export types from nip01/nostr.ts (Callback types and configuration)
export type {
  NostrConnectCallback,
  NostrErrorCallback,
  NostrNoticeCallback,
  NostrOkCallback,
  NostrClosedCallback,
  NostrAuthCallback,
  NostrEventCallback,
  RateLimitConfig,
  NostrRateLimits,
  NostrOptions,
} from "./nip01/nostr.js";

// Export types
// Explicit allowlist instead of a star export so the public type surface stays intentional (ADR 0003).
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
  RelayInformation,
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

// Export utilities
export {
  generateKeypair,
  getPublicKey,
  signEvent,
  verifySignature,
  verifySignatureSync,
} from "./utils/crypto.js";

export { getUnixTime } from "./utils/time.js";

// Export the shared diagnostic implementation under an unambiguous public name.
export { Logger as ConsoleLogger, LogLevel } from "./utils/logger.js";
export type {
  DiagnosticLogArgument,
  DiagnosticLogger,
  LoggerOptions,
} from "./utils/logger.js";

export {
  createEvent,
  createAddressableEvent,
  getEventHash,
} from "./nip01/event.js";

// Export NIP-42 utilities
export {
  AUTH_EVENT_KIND,
  createAuthEventTemplate,
  createSignedAuthEvent,
  isAuthEvent,
  validateAuthEvent,
  parseAuthRequiredReason,
} from "./nip42/index.js";
export type { NIP42ValidationOptions } from "./nip42/index.js";

// Export NIP-02 utilities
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
  Logger,
  WarningLogger,
} from "./nip02/index.js";

// Export NIP-04 utilities
export {
  encrypt as encryptNIP04,
  decrypt as decryptNIP04,
  getSharedSecret as getNIP04SharedSecret,
  NIP04DecryptionError,
} from "./nip04/index.js";

// Export NIP-11 utilities
export {
  fetchRelayInformation,
  supportsNIP11,
  relaySupportsNIPs,
  getRelayPaymentInfo,
  relayRequiresPayment,
  useFetchImplementation,
  clearRelayInfoCache,
} from "./nip11/index.js";
export { fetchRelayInformation as getRelayInfo } from "./nip11/index.js";

// NIP-11 relay-information types are the canonical `types/nostr` declarations exported above.

// Export NIP-44 utilities
export {
  encrypt as encryptNIP44,
  decrypt as decryptNIP44,
  generateNonce as generateNIP44Nonce,
  getSharedSecret as getNIP44SharedSecret,
  constantTimeEqual as constantTimeEqual,
  secureWipe as secureWipeNIP44,
} from "./nip44/index.js";

// Export NIP-17 utilities
export {
  createDirectMessage,
  decryptDirectMessage,
  DM_KIND,
  FILE_KIND,
  GIFT_WRAP_KIND,
  SEAL_KIND,
} from "./nip17/index.js";

// Export NIP-19 utilities
export {
  // Core encoding/decoding functions
  encodeBech32,
  decodeBech32,
  decode,

  // Public key (npub)
  encodePublicKey,
  decodePublicKey,

  // Private key (nsec)
  encodePrivateKey,
  decodePrivateKey,

  // Note ID (note)
  encodeNoteId,
  decodeNoteId,

  // Profile (nprofile)
  encodeProfile,
  decodeProfile,

  // Event (nevent)
  encodeEvent,
  decodeEvent,

  // Address (naddr)
  encodeAddress,
  decodeAddress,

  // Enums
  Prefix,
  TLVType,

  // Security helpers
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

// Export NIP-21 utilities
export { encodeNostrURI, decodeNostrURI, NOSTR_URI_PREFIX } from "./nip21/index.js";

// Export NIP-05 utilities
export {
  verifyNIP05,
  lookupNIP05,
  getNIP05PubKey,
  getNIP05Relays,
} from "./nip05/index.js";

// Export NIP-07 utilities
export {
  hasNip07Support,
  hasNip04Support,
  hasNip44Support,
  hasNip04Support as hasNip07Nip04Support,
  hasNip44Support as hasNip07Nip44Support,
  getPublicKey as getNip07PublicKey,
  signEvent as signEventWithNip07,
  encryptNip04 as encryptNip04WithExtension,
  decryptNip04 as decryptNip04WithExtension,
  encryptNip44 as encryptNip44WithExtension,
  decryptNip44 as decryptNip44WithExtension,
} from "./nip07/index.js";
export * from "./nip07/ambient.js";

// Export NIP-09 utilities
export {
  createDeletionRequest,
  parseDeletionTargets,
  isDeletionRequestForEvent,
} from "./nip09/index.js";

// Export NIP-29 utilities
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

// Export NIP-10 utilities
export {
  createReplyTags,
  createQuoteTag,
  parseThreadReferences,
} from "./nip10/index.js";
export type { ThreadPointer, ThreadReferences } from "./nip10/index.js";

// Export signer utilities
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
  RemoteSigner,
} from "./signer/index.js";

// Export NIP-07 adapter
export { Nip07Nostr } from "./nip07/adapter.js";

// Export NIP-46 utilities
export {
  SimpleNIP46Client,
  SimpleNIP46Bunker,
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
} from "./nip57/index.js";
export type {
  ZapRequestOptions,
  ZapReceiptOptions,
  ZapValidationResult,
  LnurlPayResponse,
  LnurlSuccessAction,
  LnurlInvoiceResponse,
  ZapStats,
} from "./nip57/index.js";

export { NostrZapClient, ZapClient } from "./nip57/index.js";
export type {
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
  // Client implementation
  NostrWalletConnectClient,
  parseNWCURL,
  generateNWCURL,

  // Service implementation
  NostrWalletService,

  // Types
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
  NIP47Logger,
  NIP47LogArgument,
  GetInfoResponseResult,
  PaymentResponseResult,
  MakeInvoiceResponseResult,
} from "./nip47/index.js";

// NIP-50 search utilities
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

// NIP-56 reporting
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

// NIP-70 protected events
export {
  PROTECTED_TAG_NAME,
  PROTECTED_TAG,
  hasProtectedTag,
  withProtectedTag,
  inheritProtectedTag,
} from "./nip70/index.js";

// NIP-86 relay management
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


