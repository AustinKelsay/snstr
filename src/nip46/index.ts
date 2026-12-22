/**
 * NIP-46 Remote Signing Protocol
 *
 * This implementation provides a way to manage private keys remotely
 * and sign events from different clients. The protocol establishes a secure
 * connection between clients and a "bunker" which holds the private keys.
 *
 * Reference: https://github.com/nostr-protocol/nips/blob/master/46.md
 *
 * Two implementations are provided:
 *
 * 1. NostrRemoteSignerClient/NostrRemoteSignerBunker (production Public Facade):
 *    - Full-featured implementation with all NIP-46 capabilities
 *    - Supports auth challenges via URL
 *    - Handles permissions for specific event kinds
 *    - Supports both NIP-04 and NIP-44 encryption
 *    - Connection metadata for better UX
 *    - Secret token support for secure connections
 *
 * 2. SimpleNIP46Client/SimpleNIP46Bunker (demo/compat Compatibility Alias, deprecated for 1.0):
 *    - Simplified implementation for demos, learning, and 0.x compatibility
 *    - Minimal code with core functionality
 *    - NIP-04 encryption only
 *    - Basic permission handling
 *    - No auth challenges or metadata support
 *
 * Use the Full implementation for production. The Simple implementation must not grow new
 * capabilities; it is deprecated and planned for removal in the next major (ADR 0003).
 */

// Export types
export * from "./types.js";

// Export client and bunker implementations
export { NostrRemoteSignerClient } from "./client.js";
export { NostrRemoteSignerBunker } from "./bunker.js";

// Export simplified implementation
export { SimpleNIP46Client } from "./simple-client.js";
export { SimpleNIP46Bunker } from "./simple-bunker.js";

// Export utilities
export { Logger, LogLevel } from "../utils/logger.js";

export {
  generateRequestId,
  createRequest,
  createSuccessResponse,
  createErrorResponse,
} from "./utils/request-response.js";
export {
  buildConnectionString,
  parseConnectionString,
} from "./utils/connection.js";
export {
  // Constants
  MAX_CONTENT_SIZE,
  MAX_ID_LENGTH,
  MAX_PARAMS_COUNT,
  MAX_PARAM_LENGTH,
  MAX_TAGS_COUNT,
  MAX_TAG_ELEMENT_LENGTH,
  // Validation functions
  isValidNip46EventContent,
  isValidNip46Pubkey,
  isValidNip46EventId,
  isValidNip46Signature,
  isValidNip46PrivateKey,
  isValidNip46RelayUrl,
  validateRequestPayload,
  isValidMethod,
  validateParams,
  validatePermission,
  validateConnectionString,
  validateAndParseJson,
  sanitizeString,
  validateTimestamp,
  // Error handler class
  SecureErrorHandler,
  // Deprecated validator Compatibility Aliases (planned removal in next major, ADR 0003)
  validateEventContent,
  validatePubkey,
  validateEventId,
  validateSignature,
  validatePrivateKey,
  validateRelayUrl,
} from "./utils/validator.js";

// Re-export utility functions from crypto to make the API more convenient
export { generateKeypair } from "../utils/crypto.js";
