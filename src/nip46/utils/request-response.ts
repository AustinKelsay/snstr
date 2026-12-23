import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { NIP46Method, NIP46Request, NIP46Response } from "../types.js";

/**
 * Generate a cryptographically secure random 128-bit request ID.
 */
export function generateRequestId(): string {
  return bytesToHex(randomBytes(16));
}

/**
 * Create a NIP-46 request object
 */
export function createRequest(
  method: NIP46Method,
  params: string[],
): NIP46Request {
  return {
    id: generateRequestId(),
    method,
    params,
  };
}

/**
 * Create a success response
 */
export function createSuccessResponse(
  id: string,
  result: string,
): NIP46Response {
  return { id, result };
}

/**
 * Create an error response
 */
export function createErrorResponse(id: string, error: string): NIP46Response {
  return { id, error };
}

export type { NIP46Request, NIP46Response };
export { NIP46Method };
