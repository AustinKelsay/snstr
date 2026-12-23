import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import type { EphemeralRelaySocket } from "./transport.js";

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const WS_CLOSED = 3;
import { validateEvent } from "../../nip01/event.js";
import { validateSignedNostrEvent } from "../../nip01/validation.js";
import { validateAuthEvent } from "../../nip42/index.js";
import type { NostrEvent, NostrFilter } from "../../types/nostr.js";
import type {
  NostrClosedMessage,
  NostrEoseMessage,
  NostrOkMessage,
  NostrRelayAuthMessage,
  NostrRelayMessage,
} from "../../types/protocol.js";
import { asDiagnosticArgument } from "../diagnostics.js";
import { isValidPublicKeyPoint } from "../key-validation.js";
import type { DiagnosticLogger } from "../logger.js";
import {
  safeArrayAccess,
  SecurityValidationError,
  validateArrayAccess,
  validateFilters,
} from "../security-validator.js";
import { maybeUnref } from "../timers.js";
import { isHexOfLength } from "../wire-validation.js";
import { matchesFilter } from "./filter-match.js";

function isValid32ByteHex(hex: string): boolean {
  return isHexOfLength(hex, 64);
}

function isValid64ByteHex(hex: string): boolean {
  return isHexOfLength(hex, 128);
}

/** Programmable fault injection hooks supported by `NostrRelay`. */
export interface NostrRelayFaultOptions {
  /** Delay in milliseconds before sending EOSE for REQ subscriptions. */
  delayEoseMs?: number;
  /**
   * Reject incoming EVENT messages with `["OK", id, false, reason]`.
   * Pass a non-empty string reason or a callback returning a reason string (or null/undefined to accept).
   */
  rejectEventsWith?:
    | string
    | ((event: NostrEvent) => string | null | undefined);
  /**
   * Immediately close incoming REQ subscriptions with `["CLOSED", subId, reason]`.
   * Pass a non-empty string reason or a callback returning a reason string (or null/undefined to allow).
   */
  closeSubscriptionsWith?:
    | string
    | ((
        subscriptionId: string,
        filters: NostrFilter[],
      ) => string | null | undefined);
  /**
   * Forcefully drop the client socket on the next incoming message (one-shot).
   */
  dropOnNextMessage?: boolean;
  /**
   * Raw malformed frame string (or `true` for a default non-JSON frame) to send
   * to the client on the next incoming message (one-shot).
   */
  sendMalformedFrame?: string | boolean;
}

/** Lifecycle and protocol operations exposed to the Relay composition root. */
export interface RelaySession {
  readonly closed: Promise<void>;
  close(): Promise<void>;
  forceClose(): void;
  send(message: NostrRelayMessage): void;
  sendRaw(raw: string): void;
  sendMatchedEvent(subscriptionId: string, event: NostrEvent): void;
}

/** Subscription state shared between active client sessions. */
export interface RelaySubscription {
  filters: NostrFilter[];
  instance: RelaySession;
  subscriptionId: string;
}

/** Narrow Relay capabilities required by one client session. */
export interface RelaySessionHost {
  cachedEvents(): readonly NostrEvent[];
  subscriptions(): Map<string, RelaySubscription>;
  store(event: NostrEvent): void;
  broadcast(message: string, sender: EphemeralRelaySocket): void;
  clientDisconnected(): void;
  relayUrl(): string;
  requireAuth(): boolean;
  faults(): Readonly<NostrRelayFaultOptions>;
  consumeDropOnNextMessage(): boolean;
  consumeMalformedFrame(): string | null;
}

/** Create a client session and attach its socket event handlers. */
export function createClientSession(
  host: RelaySessionHost,
  socket: EphemeralRelaySocket,
  logger: DiagnosticLogger,
): RelaySession {
  const session = new ClientSession(host, socket, logger);

  socket.on("message", (message: unknown) =>
    session.handleMessage(
      typeof message === "string" || message instanceof String
        ? message.toString()
        : Buffer.isBuffer(message)
          ? message.toString()
          : JSON.stringify(message),
    ),
  );
  socket.on("error", (error: unknown) =>
    session.handleError(
      error instanceof Error
        ? error
        : new Error(String(error ?? "Unknown error")),
    ),
  );
  socket.on("close", (code: unknown) =>
    session.cleanup(typeof code === "number" ? code : 1006),
  );

  if (host.requireAuth()) {
    session.sendAuthChallenge();
  }

  return session;
}

/** Owns one client's wire protocol, subscriptions, and socket lifecycle. */
class ClientSession implements RelaySession {
  private _sid: string;
  private readonly _host: RelaySessionHost;
  private readonly _socket: EphemeralRelaySocket;
  private readonly _subs: Set<string>;
  private readonly _logger: DiagnosticLogger;
  private readonly _closed: Promise<void>;
  private readonly _authChallenge: string;
  private readonly _authenticatedPubkeys: Set<string>;
  private readonly _pendingEoseTimers: Map<
    string,
    ReturnType<typeof setTimeout>
  >;
  private readonly _subGenerations: Map<string, number>;
  private _subGeneration = 0;
  private _authChallengeSent = false;
  private _resolveClosed!: () => void;
  private _cleaned = false;

  constructor(
    host: RelaySessionHost,
    socket: EphemeralRelaySocket,
    logger: DiagnosticLogger,
  ) {
    this._host = host;
    this._logger = logger;
    this._closed = new Promise((resolve) => {
      this._resolveClosed = resolve;
    });
    // Generate cryptographically secure session ID and NIP-42 challenge
    this._sid = bytesToHex(randomBytes(3));
    this._authChallenge = bytesToHex(randomBytes(16));
    this._authenticatedPubkeys = new Set();
    this._pendingEoseTimers = new Map();
    this._subGenerations = new Map();
    this._socket = socket;
    this._subs = new Set();

    this.log.client("client connected");
  }

  sendAuthChallenge(): void {
    this._authChallengeSent = true;
    this.send(["AUTH", this._authChallenge] as NostrRelayAuthMessage);
  }

  get sid() {
    return this._sid;
  }

  get host() {
    return this._host;
  }

  get socket() {
    return this._socket;
  }

  get closed(): Promise<void> {
    return this._closed;
  }

  close(): Promise<void> {
    if (this._cleaned) return this._closed;

    try {
      if (
        this.socket.readyState === WS_OPEN ||
        this.socket.readyState === WS_CONNECTING
      ) {
        this.socket.close(1000, "Relay shutting down");
      } else if (this.socket.readyState === WS_CLOSED) {
        this.cleanup(1000);
      }
    } catch (error) {
      this._logger.warn("Relay client close failed", {
        sessionId: this._sid,
        error: asDiagnosticArgument(error),
      });
      this.cleanup(1006);
    }

    return this._closed;
  }

  forceClose(): void {
    try {
      this.socket.terminate?.();
    } catch {
      // Cleanup below is authoritative even when the transport cannot terminate.
    }
    this.cleanup(1006);
  }

  cleanup(code: number): void {
    if (this._cleaned) return;
    this._cleaned = true;

    try {
      for (const timer of this._pendingEoseTimers.values()) {
        clearTimeout(timer);
      }
      this._pendingEoseTimers.clear();
      this._subGenerations.clear();

      // First remove all subscriptions associated with this client
      for (const subId of this._subs) {
        this.remSub(subId);
      }
      this._subs.clear();

      // Close the socket if it's still open
      if (this.socket.readyState === WS_OPEN) {
        this.socket.close();
      }

      this.host.clientDisconnected();
      this.log.client(
        `[ ${this._sid} ]`,
        "client disconnected with code:",
        code,
      );
    } catch (e) {
      this._logger.error("Relay client cleanup failed", {
        sessionId: this._sid,
        error: asDiagnosticArgument(e),
      });
    } finally {
      this._resolveClosed();
    }
  }

  handleMessage(message: string): void {
    if (this._host.consumeDropOnNextMessage()) {
      this.log.debug("Dropping client connection per dropOnNextMessage fault");
      this.forceClose();
      return;
    }

    const malformed = this._host.consumeMalformedFrame();
    if (malformed !== null) {
      this.sendRaw(malformed);
    }

    try {
      // Try to parse as JSON
      const parsed = JSON.parse(message);

      // Handle NIP-46 messages (which might not follow standard Nostr format)
      if (parsed && Array.isArray(parsed) && parsed.length > 0) {
        // Check if it's a standard Nostr message
        if (["EVENT", "REQ", "CLOSE", "AUTH"].includes(parsed[0])) {
          const verb = parsed[0];

          switch (verb) {
            case "AUTH":
              if (
                parsed.length !== 2 ||
                !parsed[1] ||
                typeof parsed[1] !== "object"
              ) {
                this.log.debug("AUTH message missing params:", parsed);
                return this.send([
                  "NOTICE",
                  "invalid: AUTH message missing params",
                ]);
              }
              void this.handleAuth(parsed[1] as NostrEvent);
              return;

            case "EVENT":
              if (parsed.length !== 2) {
                this.log.debug("EVENT message missing params:", parsed);
                return this.send([
                  "NOTICE",
                  "invalid: EVENT message missing params",
                ]);
              }
              void this.handleEvent(parsed[1] as NostrEvent);
              return;

            case "REQ":
              if (parsed.length < 2) {
                this.log.debug("REQ message missing params:", parsed);
                return this.send([
                  "NOTICE",
                  "invalid: REQ message missing params",
                ]);
              }
              {
                const subscriptionId = parsed[1];
                if (typeof subscriptionId !== "string") {
                  return this.send([
                    "NOTICE",
                    "invalid: REQ subscription id must be a string",
                  ]);
                }
                let filters: NostrFilter[];
                try {
                  filters = validateFilters(parsed.slice(2));
                } catch (error) {
                  if (error instanceof SecurityValidationError) {
                    return this.send(["NOTICE", "invalid: REQ filters"]);
                  }
                  throw error;
                }
                return this.handleRequest(subscriptionId, filters);
              }

            case "CLOSE":
              if (parsed.length !== 2) {
                this.log.debug("CLOSE message missing params:", parsed);
                return this.send([
                  "NOTICE",
                  "invalid: CLOSE message missing params",
                ]);
              }
              return this.handleClose(parsed[1] as string);
          }
        } else {
          // This could be a direct NIP-46 message, broadcast it to other clients
          try {
            this.host.broadcast(message, this.socket);
            return;
          } catch (e) {
            this.log.error("Error broadcasting message:", e);
            return;
          }
        }
      }

      this.log.debug("unhandled message format:", message);
      return this.send(["NOTICE", "Unable to handle message"]);
    } catch (e) {
      this.log.debug("failed to parse message:\n\n", message);
      return this.send(["NOTICE", "Unable to parse message"]);
    }
  }

  private handleClose(subscriptionId: string): void {
    this.log.info("closed subscription:", subscriptionId);
    this.remSub(subscriptionId);
  }

  handleError(err: Error): void {
    this.log.info("socket encountered an error:\n\n", err);
  }

  private async handleAuth(authEvent: NostrEvent): Promise<void> {
    const eventId = typeof authEvent?.id === "string" ? authEvent.id : "";
    try {
      await validateAuthEvent(authEvent, {
        challenge: this._authChallenge,
        relayUrl: this._host.relayUrl(),
        validateSignatures: true,
      });
      this._authenticatedPubkeys.add(authEvent.pubkey);
      this.send(["OK", eventId, true, ""] as NostrOkMessage);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "invalid auth event";
      this.log.debug("NIP-42 AUTH failed:", reason);
      this.send(["OK", eventId, false, `invalid: ${reason}`] as NostrOkMessage);
    }
  }

  private async handleEvent(event: NostrEvent): Promise<void> {
    try {
      const eventId = typeof event?.id === "string" ? event.id : "";

      if (this._host.requireAuth() && this._authenticatedPubkeys.size === 0) {
        if (!this._authChallengeSent) {
          this.sendAuthChallenge();
        }
        this.send([
          "OK",
          eventId,
          false,
          "auth-required: authentication required",
        ] as NostrOkMessage);
        return;
      }

      const rejectHook = this._host.faults().rejectEventsWith;
      if (rejectHook !== undefined) {
        const rejectReason =
          typeof rejectHook === "function" ? rejectHook(event) : rejectHook;
        if (typeof rejectReason === "string" && rejectReason.length > 0) {
          this.send(["OK", eventId, false, rejectReason] as NostrOkMessage);
          return;
        }
      }

      // Special handling for NIP-46 events (kind 24133)
      if (event.kind === 24133) {
        // Validate basic structure but with NIP-46 specific validation
        if (!(await this.validateNIP46Event(event))) {
          this.log.debug("NIP-46 event failed validation:", event);
          this.send([
            "OK",
            event.id,
            false,
            "NIP-46 event failed validation",
          ] as NostrOkMessage);
          return;
        }

        this.host.store(event);

        // Find subscriptions that match this event
        for (const sub of this.host.subscriptions().values()) {
          for (const filter of sub.filters) {
            if (filter.kinds?.includes(24133)) {
              // Check for #p tag filter - safe array access
              const pTags = event.tags
                .filter((tag) => {
                  try {
                    return (
                      validateArrayAccess(tag, 0) &&
                      safeArrayAccess(tag, 0) === "p"
                    );
                  } catch {
                    return false;
                  }
                })
                .map((tag) => {
                  try {
                    return safeArrayAccess(tag, 1);
                  } catch {
                    return null;
                  }
                })
                .filter((val): val is string => typeof val === "string");
              const pFilters = filter["#p"] || [];

              // If there's a #p filter, make sure the event matches it
              if (
                pFilters.length > 0 &&
                !pTags.some((tag) => pFilters.includes(tag))
              ) {
                continue;
              }

              if (typeof sub.subscriptionId !== "string") {
                continue;
              }
              sub.instance.sendMatchedEvent(sub.subscriptionId, event);
              break;
            }
          }
        }

        // Send OK message
        this.send(["OK", event.id, true, ""] as NostrOkMessage);
        return;
      }

      // Standard event processing
      this.log.client("received event id:", event.id);
      this.log.debug("event:", event);

      // Standard event processing - wrap validateEvent in try-catch
      // NIP-59 gift wraps (kind 1059) intentionally randomize created_at up to 48 hours in the past.
      try {
        let isValid: boolean;
        if (event.kind === 1059) {
          await validateSignedNostrEvent(event, {
            maxFutureTimestampDrift: 60 * 60,
            maxPastTimestampDrift: 3 * 24 * 60 * 60,
          });
          isValid = true;
        } else {
          isValid = await validateEvent(event);
        }
        if (!isValid) {
          this.log.debug("event failed validation (returned false):", event);
          this.send([
            "OK",
            event.id,
            false,
            "event failed validation: validateEvent returned false",
          ] as NostrOkMessage);
          return;
        }
      } catch (validationError) {
        // If validateEvent itself throws (e.g. NostrValidationError from getEventHash)
        let errorMessage = "event validation error";
        if (validationError instanceof Error) {
          errorMessage = validationError.message;
        }
        this.log.debug(
          `event failed validation (threw error): ${errorMessage}`,
          event,
        );
        this.send([
          "OK",
          event.id,
          false,
          `invalid: ${errorMessage}`,
        ] as NostrOkMessage);
        return;
      }

      this.send(["OK", event.id, true, ""] as NostrOkMessage);
      this.host.store(event);

      for (const { filters, instance, subscriptionId } of this.host
        .subscriptions()
        .values()) {
        for (const filter of filters) {
          if (matchesFilter(event, filter)) {
            instance.sendMatchedEvent(subscriptionId, event);
          }
        }
      }
    } catch (e) {
      this.log.error("Error processing event:", e);
    }
  }

  private handleRequest(subscriptionId: string, filters: NostrFilter[]): void {
    if (filters.length === 0) {
      this.log.client("request has no filters");
      return;
    }

    // Per NIP-01, a REQ with an existing subscriptionId replaces the previous
    // subscription. Retire it and cancel any pending delayed EOSE immediately
    // before evaluating auth or fault-refusal hooks so a refused replacement
    // never retains the old subscription or fires a stale EOSE.
    if (
      this._subs.has(subscriptionId) ||
      this._pendingEoseTimers.has(subscriptionId)
    ) {
      this.remSub(subscriptionId);
    }

    if (this._host.requireAuth() && this._authenticatedPubkeys.size === 0) {
      if (!this._authChallengeSent) {
        this.sendAuthChallenge();
      }
      this.send([
        "CLOSED",
        subscriptionId,
        "auth-required: authentication required",
      ] as NostrClosedMessage);
      return;
    }

    const closeHook = this._host.faults().closeSubscriptionsWith;
    if (closeHook !== undefined) {
      const closeReason =
        typeof closeHook === "function"
          ? closeHook(subscriptionId, filters)
          : closeHook;
      if (typeof closeReason === "string" && closeReason.length > 0) {
        this.send([
          "CLOSED",
          subscriptionId,
          closeReason,
        ] as NostrClosedMessage);
        return;
      }
    }

    this.log.client("received subscription request:", subscriptionId);
    this.log.debug("filters:", filters);

    // Add subscription with a fresh generation token
    const generation = this.addSub(subscriptionId, ...filters);

    // For each filter
    let count = 0;
    for (const filter of filters) {
      // Set the limit count, if any
      let limitCount = filter.limit;

      for (const event of this.host.cachedEvents()) {
        // If limit is reached, stop sending events
        if (limitCount !== undefined && limitCount <= 0) break;

        // Check if event matches filter
        if (matchesFilter(event, filter)) {
          this.send(["EVENT", subscriptionId, event]);
          count++;
          this.log.client(`event matched in cache: ${event.id}`);
          this.log.client(`event matched subscription: ${subscriptionId}`);

          // Update limit counter
          if (limitCount !== undefined) limitCount--;
        }
      }
    }

    this.log.debug(`sent ${count} matching events from cache`);

    // Send EOSE (optionally delayed via fault hook)
    const delayEoseMs = this._host.faults().delayEoseMs ?? 0;
    const existingTimer = this._pendingEoseTimers.get(subscriptionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this._pendingEoseTimers.delete(subscriptionId);
    }
    if (delayEoseMs > 0) {
      const timer = setTimeout(() => {
        if (this._pendingEoseTimers.get(subscriptionId) === timer) {
          this._pendingEoseTimers.delete(subscriptionId);
        }
        if (
          !this._cleaned &&
          this._subs.has(subscriptionId) &&
          this._subGenerations.get(subscriptionId) === generation
        ) {
          this.send(["EOSE", subscriptionId] as NostrEoseMessage);
        }
      }, delayEoseMs);
      maybeUnref(timer);
      this._pendingEoseTimers.set(subscriptionId, timer);
    } else {
      this.send(["EOSE", subscriptionId] as NostrEoseMessage);
    }
  }

  get log() {
    const write = (
      level: "error" | "info" | "debug" | "trace",
      messages: unknown[],
    ) => {
      const [message = "", ...args] = messages;
      this._logger[level](
        `[Relay client ${this._sid}] ${String(message)}`,
        ...args.map(asDiagnosticArgument),
      );
    };

    return {
      client: (...msg: unknown[]) => write("trace", msg),
      debug: (...msg: unknown[]) => write("debug", msg),
      info: (...msg: unknown[]) => write("info", msg),
      error: (...msg: unknown[]) => write("error", msg),
    };
  }

  addSub(subscriptionId: string, ...filters: NostrFilter[]): number {
    const uid = `${this.sid}/${subscriptionId}`;
    const generation = ++this._subGeneration;
    this.host.subscriptions().set(uid, {
      filters,
      instance: this,
      subscriptionId,
    });
    this._subs.add(subscriptionId);
    this._subGenerations.set(subscriptionId, generation);
    return generation;
  }

  remSub(subId: string) {
    try {
      const pendingTimer = this._pendingEoseTimers.get(subId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        this._pendingEoseTimers.delete(subId);
      }
      this._subGenerations.delete(subId);
      const uid = `${this.sid}/${subId}`;
      this.host.subscriptions().delete(uid);
      this._subs.delete(subId);
    } catch (e) {
      // Ignore errors
    }
  }

  send(message: NostrRelayMessage) {
    this.sendRaw(JSON.stringify(message));
  }

  sendRaw(raw: string) {
    try {
      if (this.socket.readyState === WS_OPEN) {
        this.socket.send(raw);
      }
    } catch (e) {
      this.log.error("Failed to send message:", e);
    }
  }

  sendMatchedEvent(subscriptionId: string, event: NostrEvent): void {
    this.log.client(`event matched subscription: ${subscriptionId}`);
    this.send(["EVENT", subscriptionId, event]);
  }

  // Method to validate NIP-46 events
  async validateNIP46Event(event: NostrEvent): Promise<boolean> {
    // Check required fields exist with proper types
    if (!isValidPublicKeyPoint(event.pubkey)) {
      this.log.debug("NIP-46 validation failed: invalid pubkey");
      return false;
    }

    if (!event.created_at || typeof event.created_at !== "number") {
      this.log.debug("NIP-46 validation failed: invalid created_at");
      return false;
    }

    if (event.kind !== 24133) {
      this.log.debug("NIP-46 validation failed: invalid kind");
      return false;
    }

    if (!Array.isArray(event.tags)) {
      this.log.debug("NIP-46 validation failed: invalid tags");
      return false;
    }

    // For NIP-46, we need to have at least one p tag with a valid pubkey
    const hasPTag = event.tags.some((tag: string[]) => {
      try {
        return (
          Array.isArray(tag) &&
          validateArrayAccess(tag, 0) &&
          validateArrayAccess(tag, 1) &&
          safeArrayAccess(tag, 0) === "p" &&
          typeof safeArrayAccess(tag, 1) === "string" &&
          isValidPublicKeyPoint(safeArrayAccess(tag, 1) as string)
        );
      } catch (error) {
        // If bounds checking fails, this tag is invalid
        return false;
      }
    });

    if (!hasPTag) {
      // For debugging, log the tags structure
      this.log.debug(
        "NIP-46 validation failed: no valid p tag found",
        JSON.stringify(event.tags),
      );
      return false;
    }

    if (typeof event.content !== "string") {
      this.log.debug("NIP-46 validation failed: invalid content");
      return false;
    }

    if (
      !event.sig ||
      typeof event.sig !== "string" ||
      !isValid64ByteHex(event.sig)
    ) {
      this.log.debug("NIP-46 validation failed: invalid signature");
      return false;
    }

    // Verify signature for NIP-46 events using the canonical validateEvent
    try {
      if (!(await validateEvent(event))) {
        this.log.debug(
          "NIP-46 validation failed: invalid signature verification",
        );
        return false;
      }
    } catch (error) {
      this.log.debug(
        "NIP-46 validation failed: error during signature verification",
        error,
      );
      return false;
    }

    // Validate event.id: must be 64-char hex (case-insensitive)
    if (!isValid32ByteHex(event.id)) {
      this.log.debug("NIP-46 validation failed: invalid id format");
      return false;
    }

    // For NIP-46, we've passed all the validation checks
    return true;
  }
}
