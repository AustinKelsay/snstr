/**
 * NIP-46 Remote Signing Protocol
 *
 * Canonical remote signing client (`NostrRemoteSignerClient`) and bunker
 * (`NostrRemoteSignerBunker`) built over SNSTR's universal `RelayPool` and
 * NIP-44/NIP-04 crypto stack.
 *
 * @see https://github.com/nostr-protocol/nips/blob/master/46.md
 */

export * from "./types.js";

export { NostrRemoteSignerClient } from "./client.js";
export { NostrRemoteSignerBunker } from "./bunker.js";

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
  MAX_CONTENT_SIZE,
  MAX_ID_LENGTH,
  MAX_PARAMS_COUNT,
  MAX_PARAM_LENGTH,
  MAX_TAGS_COUNT,
  MAX_TAG_ELEMENT_LENGTH,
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
  SecureErrorHandler,
} from "./utils/validator.js";

export { generateKeypair } from "../utils/crypto.js";
