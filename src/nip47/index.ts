/**
 * NIP-47: Nostr Wallet Connect
 *
 * This module implements the Nostr Wallet Connect protocol which allows Nostr
 * clients to access a remote lightning wallet through a standardized protocol.
 */

// Export types
export * from "./types.js";

// Export client implementation
export {
  NostrWalletConnectClient,
  parseNWCURL,
  generateNWCURL,
  NIP47ClientError,
} from "./client.js";
export type { RetryOptions } from "./client.js";

// Export service implementation
export { NostrWalletService } from "./service.js";
export type { NostrWalletServiceOptions } from "./service.js";
