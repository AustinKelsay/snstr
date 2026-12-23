import { cbc } from "@noble/ciphers/aes.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";

const textDecoder = new TextDecoder("utf-8", { fatal: true });

const BASE64_VALIDATION_REGEX =
  /^(?:(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?|[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/;

/**
 * NIP-04: Encrypted Direct Message
 *
 * Universal AES-256-CBC implementation using @noble/ciphers and @scure/base.
 * Runs synchronously across Node, browsers, React Native, Bun, Deno, and Edge.
 *
 * WARNING: NIP-04 has known cryptographic weaknesses (malleability, metadata leakage).
 * Prefer NIP-44 / NIP-17 for new applications.
 *
 * @see https://github.com/nostr-protocol/nips/blob/master/04.md
 */

/**
 * Error class for NIP-04 decryption failures
 */
export class NIP04DecryptionError extends Error {
  originalError?: Error;

  constructor(message: string, originalError?: Error) {
    super(message);
    this.name = "NIP04DecryptionError";
    this.originalError = originalError;
  }
}

function decodeStrictBase64(str: string): Uint8Array | null {
  if (!BASE64_VALIDATION_REGEX.test(str)) {
    return null;
  }
  try {
    const decoded = base64.decode(str);
    // Reject non-canonical padding bits
    if (base64.encode(decoded) !== str) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Derives a shared secret for NIP-04 encryption/decryption using ECDH
 *
 * @param privateKey - The private key as a 64-char hex string
 * @param publicKey - The x-only public key as a 64-char hex string (without 02 prefix)
 * @returns Uint8Array containing the 32-byte x-coordinate shared secret
 */
export function getSharedSecret(
  privateKey: string,
  publicKey: string,
): Uint8Array {
  const privateKeyBytes = hexToBytes(privateKey);
  const publicKeyBytes = hexToBytes("02" + publicKey);
  const sharedPoint = secp256k1.getSharedSecret(
    privateKeyBytes,
    publicKeyBytes,
  );
  return sharedPoint.slice(1, 33);
}

/**
 * Encrypt a message for NIP-04 direct messages.
 * Returns `<base64_ciphertext>?iv=<base64_iv>`.
 */
export function encrypt(
  privateKey: string,
  publicKey: string,
  message: string,
): string {
  const sharedX = getSharedSecret(privateKey, publicKey);
  const iv = randomBytes(16);
  const cipher = cbc(sharedX, iv);
  const ciphertext = cipher.encrypt(utf8ToBytes(message));
  return `${base64.encode(ciphertext)}?iv=${base64.encode(iv)}`;
}

/**
 * Decrypt a NIP-04 encrypted direct message (`<base64_ciphertext>?iv=<base64_iv>`).
 */
export function decrypt(
  privateKey: string,
  publicKey: string,
  encryptedMessage: string,
): string {
  try {
    if (typeof encryptedMessage !== "string") {
      throw new NIP04DecryptionError(
        "Invalid encrypted message: must be a string",
      );
    }

    if (!encryptedMessage.includes("?iv=")) {
      throw new NIP04DecryptionError(
        "Invalid encrypted message format: missing IV separator",
      );
    }

    const parts = encryptedMessage.split("?iv=");
    if (parts.length !== 2) {
      throw new NIP04DecryptionError(
        "Invalid encrypted message format: multiple IV separators found",
      );
    }

    const [encryptedText, ivBase64] = parts;
    if (!encryptedText || !ivBase64) {
      throw new NIP04DecryptionError(
        "Invalid encrypted message format: empty ciphertext or IV",
      );
    }

    const ciphertextBytes = decodeStrictBase64(encryptedText);
    if (!ciphertextBytes) {
      throw new NIP04DecryptionError(
        "Invalid encrypted message: ciphertext is not valid base64",
      );
    }

    const iv = decodeStrictBase64(ivBase64);
    if (!iv) {
      throw new NIP04DecryptionError(
        "Invalid encrypted message: IV is not valid base64",
      );
    }

    if (iv.length !== 16) {
      throw new NIP04DecryptionError(
        `Invalid IV length: expected 16 bytes, got ${iv.length}`,
      );
    }

    if (ciphertextBytes.length === 0 || ciphertextBytes.length % 16 !== 0) {
      throw new NIP04DecryptionError("Failed to decrypt message");
    }

    const sharedX = getSharedSecret(privateKey, publicKey);
    const decipher = cbc(sharedX, iv);
    const plaintextBytes = decipher.decrypt(ciphertextBytes);
    return textDecoder.decode(plaintextBytes);
  } catch (error) {
    if (error instanceof NIP04DecryptionError) {
      throw error;
    }
    throw new NIP04DecryptionError("Failed to decrypt message");
  }
}
