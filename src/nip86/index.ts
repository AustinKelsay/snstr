import { base64 } from "@scure/base";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import type { EventTemplate } from "../types/nostr.js";
import { sha256Hex } from "../utils/crypto.js";
import type { Signer } from "../signer/index.js";
import { normalizeRelayUrl } from "../utils/relayUrl.js";
import { sanitizeString, validateNumber } from "../utils/security-validator.js";

export const RELAY_MANAGEMENT_CONTENT_TYPE = "application/nostr+json+rpc";
export const HTTP_AUTH_KIND = 27235;

export interface RelayManagementRequest {
  method: string;
  params: unknown[];
}

export interface RelayManagementResponse<T = unknown> {
  result?: T;
  error?: string;
}

export interface RelayManagementPubkeyEntry {
  pubkey: string;
  reason?: string;
}

export interface RelayManagementEventEntry {
  id: string;
  reason?: string;
}

export interface RelayManagementBlockedIpEntry {
  ip: string;
  reason?: string;
}

export interface RelayManagementClientOptions {
  signer?: Signer;
  timeoutMs?: number;
  /** Optional instance-level fetch implementation (defaults to globalThis.fetch). */
  fetch?: typeof globalThis.fetch;
}

export class RelayManagementError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly response?: unknown,
  ) {
    super(message);
    this.name = "RelayManagementError";
  }
}

function isAbortLikeError(error: unknown): boolean {
  return typeof DOMException !== "undefined" && error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

/**
 * Optional global fetch override used by `RelayManagementClient` instances in
 * the current runtime. Undefined resolves `globalThis.fetch` dynamically with
 * its global receiver intact for WebIDL compatibility.
 */
let customFetchImplementation: typeof fetch | undefined;

/**
 * Replaces the shared fetch implementation for all `RelayManagementClient`
 * consumers in the current runtime. This is global singleton state, so callers
 * should typically configure it once at startup rather than per-request.
 */
export function useRelayManagementFetchImplementation(fetchImpl: typeof fetch) {
  customFetchImplementation = fetchImpl;
}

function sanitizeManagementParam(
  value: unknown,
  seen: WeakSet<object>,
): unknown {
  if (value === null || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return sanitizeString(value);
  }

  if (typeof value === "number") {
    return validateNumber(
      value,
      -Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      "params",
    );
  }

  if (typeof value === "undefined") {
    return null;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeManagementParam(item, seen));
  }

  if (typeof value !== "object") {
    throw new RelayManagementError(
      `Relay management params contain unsupported value type: ${typeof value}`,
    );
  }

  if (seen.has(value)) {
    throw new RelayManagementError(
      "Relay management params contain circular references",
    );
  }
  seen.add(value);

  const sanitized: Record<string, unknown> = {};
  for (const [key, childValue] of Object.entries(value)) {
    sanitized[sanitizeString(key)] = sanitizeManagementParam(childValue, seen);
  }
  seen.delete(value);
  return sanitized;
}

function sanitizeManagementParams(params: unknown[]): unknown[] {
  return params.map((param) => sanitizeManagementParam(param, new WeakSet()));
}

function encodeBase64(value: string): string {
  return base64.encode(utf8ToBytes(value));
}

export function toRelayManagementHttpUrl(relayUrl: string): string {
  const trimmedRelayUrl = relayUrl.trim();
  const isWebsocketLike =
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmedRelayUrl) ||
    /^wss?:\/\//i.test(trimmedRelayUrl);
  const normalizedInput = isWebsocketLike
    ? normalizeRelayUrl(trimmedRelayUrl)
    : trimmedRelayUrl;
  const url = new URL(normalizedInput);

  if (url.protocol === "ws:") {
    url.protocol = "http:";
  } else if (url.protocol === "wss:") {
    url.protocol = "https:";
  } else if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported relay management URL: ${relayUrl}`);
  }

  return url.toString();
}

export function createHttpAuthEventTemplate(
  url: string,
  method: string,
  body?: string,
): EventTemplate {
  const tags: string[][] = [
    ["u", new URL(url).toString()],
    ["method", method.toUpperCase()],
  ];

  if (body !== undefined) {
    tags.push(["payload", sha256Hex(body)]);
  }

  return {
    kind: HTTP_AUTH_KIND,
    content: "",
    tags,
  };
}

export async function createHttpAuthHeader(
  signer: Signer,
  url: string,
  method: string,
  body?: string,
): Promise<string> {
  const event = await signer.signEvent(
    createHttpAuthEventTemplate(url, method, body),
  );

  return `Nostr ${encodeBase64(JSON.stringify(event))}`;
}

async function parseManagementResponse<T>(
  response: Response,
): Promise<RelayManagementResponse<T>> {
  try {
    return (await response.json()) as RelayManagementResponse<T>;
  } catch (error) {
    if (isAbortLikeError(error)) {
      const detail =
        error instanceof Error && error.message ? `: ${error.message}` : "";
      throw new RelayManagementError(
        `Relay management request aborted/timed out${detail}`,
        response.status,
      );
    }

    throw new RelayManagementError(
      "Relay management endpoint returned invalid JSON",
      response.status,
    );
  }
}

export class RelayManagementClient {
  private readonly relayUrl: string;
  private readonly timeoutMs: number;
  private readonly customFetch?: typeof globalThis.fetch;
  private signer?: Signer;

  constructor(relayUrl: string, options: RelayManagementClientOptions = {}) {
    const validatedRelayUrl = sanitizeString(relayUrl);
    this.relayUrl = toRelayManagementHttpUrl(validatedRelayUrl);
    this.signer = options.signer;
    this.customFetch = options.fetch;
    this.timeoutMs =
      options.timeoutMs === undefined
        ? 5000
        : validateNumber(options.timeoutMs, 1, 300000, "timeoutMs");
  }

  setSigner(signer?: Signer): void {
    this.signer = signer;
  }

  async call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    const activeFetch = this.customFetch ?? customFetchImplementation;
    if (!activeFetch && typeof globalThis.fetch !== "function") {
      throw new Error("Fetch implementation is not available");
    }

    if (!Array.isArray(params)) {
      throw new RelayManagementError(
        "Relay management params must be an array",
      );
    }

    let sanitizedParams: unknown[];
    try {
      sanitizedParams = sanitizeManagementParams(params);
    } catch (error) {
      if (error instanceof RelayManagementError) {
        throw error;
      }
      throw new RelayManagementError(
        `Relay management params are invalid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const request: RelayManagementRequest = {
      method: sanitizeString(method),
      params: sanitizedParams,
    };
    let body: string;
    try {
      body = JSON.stringify(request);
    } catch (error) {
      throw new RelayManagementError(
        `Relay management request could not be serialized: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": RELAY_MANAGEMENT_CONTENT_TYPE,
    };

    if (this.signer) {
      headers.Authorization = await createHttpAuthHeader(
        this.signer,
        this.relayUrl,
        "POST",
        body,
      );
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      let response: Response;
      try {
        const requestInit: RequestInit = {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
        };
        response = activeFetch
          ? await activeFetch(this.relayUrl, requestInit)
          : await globalThis.fetch(this.relayUrl, requestInit);
      } catch (error) {
        if (isAbortLikeError(error)) {
          const detail =
            error instanceof Error && error.message ? `: ${error.message}` : "";
          throw new RelayManagementError(
            `Relay management request aborted/timed out${detail}`,
          );
        }

        throw new RelayManagementError(
          `Relay management request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const payload = await parseManagementResponse<T>(response);

      if (!response.ok) {
        throw new RelayManagementError(
          payload.error ||
            `Relay management request failed with ${response.status}`,
          response.status,
          payload,
        );
      }

      if (payload.error) {
        throw new RelayManagementError(payload.error, response.status, payload);
      }

      if (payload.result === undefined || payload.result === null) {
        throw new RelayManagementError(
          "Relay management response missing result",
          response.status,
          payload,
        );
      }

      return payload.result;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  supportedMethods(): Promise<string[]> {
    return this.call("supportedmethods");
  }

  banPubkey(pubkey: string, reason?: string): Promise<boolean> {
    return this.call("banpubkey", reason ? [pubkey, reason] : [pubkey]);
  }

  unbanPubkey(pubkey: string, reason?: string): Promise<boolean> {
    return this.call("unbanpubkey", reason ? [pubkey, reason] : [pubkey]);
  }

  listBannedPubkeys(): Promise<RelayManagementPubkeyEntry[]> {
    return this.call("listbannedpubkeys");
  }

  allowPubkey(pubkey: string, reason?: string): Promise<boolean> {
    return this.call("allowpubkey", reason ? [pubkey, reason] : [pubkey]);
  }

  unallowPubkey(pubkey: string, reason?: string): Promise<boolean> {
    return this.call("unallowpubkey", reason ? [pubkey, reason] : [pubkey]);
  }

  listAllowedPubkeys(): Promise<RelayManagementPubkeyEntry[]> {
    return this.call("listallowedpubkeys");
  }

  listEventsNeedingModeration(): Promise<RelayManagementEventEntry[]> {
    return this.call("listeventsneedingmoderation");
  }

  allowEvent(id: string, reason?: string): Promise<boolean> {
    return this.call("allowevent", reason ? [id, reason] : [id]);
  }

  banEvent(id: string, reason?: string): Promise<boolean> {
    return this.call("banevent", reason ? [id, reason] : [id]);
  }

  listBannedEvents(): Promise<RelayManagementEventEntry[]> {
    return this.call("listbannedevents");
  }

  changeRelayName(name: string): Promise<boolean> {
    return this.call("changerelayname", [name]);
  }

  changeRelayDescription(description: string): Promise<boolean> {
    return this.call("changerelaydescription", [description]);
  }

  changeRelayIcon(iconUrl: string): Promise<boolean> {
    return this.call("changerelayicon", [iconUrl]);
  }

  allowKind(kind: number): Promise<boolean> {
    return this.call("allowkind", [kind]);
  }

  disallowKind(kind: number): Promise<boolean> {
    return this.call("disallowkind", [kind]);
  }

  listAllowedKinds(): Promise<number[]> {
    return this.call("listallowedkinds");
  }

  blockIp(ip: string, reason?: string): Promise<boolean> {
    return this.call("blockip", reason ? [ip, reason] : [ip]);
  }

  unblockIp(ip: string): Promise<boolean> {
    return this.call("unblockip", [ip]);
  }

  listBlockedIps(): Promise<RelayManagementBlockedIpEntry[]> {
    return this.call("listblockedips");
  }
}
