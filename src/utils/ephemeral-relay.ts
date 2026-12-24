import EventEmitter from "events";
import type { NostrEvent, RelayInfo } from "../types/nostr.js";
import { protectDiagnosticLogger } from "./diagnostics.js";
import { maybeUnref } from "./timers.js";
import { notifyRelayDisconnectObservers } from "./websocket.js";
import { DiagnosticLogger, Logger } from "./logger.js";
import {
  createClientSession,
  type NostrRelayFaultOptions,
  RelaySession,
  RelaySessionHost,
  RelaySubscription,
} from "./ephemeral-relay/client-session.js";
import {
  createRelayTransport,
  RelayTransport,
} from "./ephemeral-relay/transport.js";

export type { NostrRelayFaultOptions } from "./ephemeral-relay/client-session.js";

/* ================ [ Configuration ] ================ */

// Prefer 127.0.0.1 over localhost to avoid IPv6 resolution issues in CI.
const HOST = "ws://127.0.0.1";
const DEFAULT_MALFORMED_FRAME = "{malformed-nostr-frame";

/* ================ [ Interfaces ] ================ */

/** Optional lifecycle, protocol, and fault-injection settings for the public ephemeral Relay. */
export interface NostrRelayOptions extends NostrRelayFaultOptions {
  /** Seconds between cache purges. */
  purgeInterval?: number;
  /** Receives Relay lifecycle and protocol diagnostics. Quiet by default. */
  logger?: DiagnosticLogger;
  /** Require NIP-42 AUTH before accepting EVENT or REQ frames. */
  requireAuth?: boolean;
  /** Custom NIP-11 relay information document fields served over HTTP. */
  relayInfo?: Partial<RelayInfo>;
}

/* ================ [ Server Class ] ================ */

export class NostrRelay {
  private readonly _emitter: EventEmitter;
  private readonly _port: number;
  private readonly _purge: number | null;
  private readonly _subs: Map<string, RelaySubscription>;
  private readonly _logger: DiagnosticLogger;
  private readonly _sessions: Set<RelaySession>;
  private readonly _sessionHost: RelaySessionHost;

  private _transport: RelayTransport | null = null;
  private _cache: NostrEvent[];
  private _closePromise: Promise<void> | null = null;
  private _purgeTimer: NodeJS.Timeout | null = null;
  private _requireAuth: boolean;
  private _relayInfoOverrides: Partial<RelayInfo>;
  private _faults: NostrRelayFaultOptions;

  public conn: number;

  constructor(
    port: number,
    purgeIntervalOrOptions?: number | NostrRelayOptions,
  ) {
    const options =
      typeof purgeIntervalOrOptions === "number"
        ? { purgeInterval: purgeIntervalOrOptions }
        : (purgeIntervalOrOptions ?? {});

    this._cache = [];
    this._emitter = new EventEmitter();
    this._port = port;
    this._purge = options.purgeInterval ?? null;
    this._requireAuth = options.requireAuth ?? false;
    this._relayInfoOverrides = options.relayInfo
      ? { ...options.relayInfo }
      : {};
    this._faults = {
      delayEoseMs: options.delayEoseMs,
      rejectEventsWith: options.rejectEventsWith,
      closeSubscriptionsWith: options.closeSubscriptionsWith,
      dropOnNextMessage: options.dropOnNextMessage,
      sendMalformedFrame: options.sendMalformedFrame,
    };
    this._subs = new Map();
    this._logger = protectDiagnosticLogger(
      options.logger ?? new Logger({ silent: true }),
    );
    this._sessions = new Set();
    this._sessionHost = {
      cachedEvents: () => this._cache,
      subscriptions: () => this._subs,
      store: (event) => this.store(event),
      broadcast: (message, sender) =>
        this._transport?.broadcast(message, sender),
      clientDisconnected: () => {
        this.conn = Math.max(0, this.conn - 1);
      },
      relayUrl: () => this.url,
      requireAuth: () => this._requireAuth,
      faults: () => this._faults,
      consumeDropOnNextMessage: () => {
        if (!this._faults.dropOnNextMessage) return false;
        this._faults.dropOnNextMessage = false;
        return true;
      },
      consumeMalformedFrame: () => {
        const value = this._faults.sendMalformedFrame;
        if (!value) return null;
        this._faults.sendMalformedFrame = undefined;
        return typeof value === "string" ? value : DEFAULT_MALFORMED_FRAME;
      },
    };
    this.conn = 0;
  }

  get cache() {
    return this._cache;
  }

  get subs() {
    return this._subs;
  }

  get requireAuth(): boolean {
    return this._requireAuth;
  }

  setRequireAuth(required: boolean): void {
    this._requireAuth = required;
  }

  getRelayInfo(): RelayInfo {
    const baseLimitation = {
      auth_required: this._requireAuth,
      ...this._relayInfoOverrides.limitation,
    };
    return {
      name: "SNSTR Ephemeral Relay",
      description: "Local ephemeral Nostr relay from snstr/testing",
      software: "https://github.com/AustinKelsay/snstr",
      version: "1.0.0",
      supported_nips: [1, 11, 20, 42, 46, 50],
      ...this._relayInfoOverrides,
      limitation: baseLimitation,
    };
  }

  setRelayInfo(info: Partial<RelayInfo>): void {
    this._relayInfoOverrides = { ...this._relayInfoOverrides, ...info };
  }

  setFaults(faults: Partial<NostrRelayFaultOptions>): void {
    this._faults = { ...this._faults, ...faults };
  }

  clearFaults(): void {
    this._faults = {};
  }

  sendMalformedFrame(rawFrame = DEFAULT_MALFORMED_FRAME): void {
    for (const session of this._sessions) {
      session.sendRaw(rawFrame);
    }
  }

  get url() {
    const port = this._transport?.actualPort || this._port;
    return `${HOST}:${port}`;
  }

  get wss() {
    if (!this._transport) {
      throw new Error("websocket server not initialized");
    }
    return this._transport.server;
  }

  async start() {
    if (this._closePromise) {
      await this._closePromise;
    }

    if (this._transport) {
      return this;
    }

    const transport = createRelayTransport({
      port: this._port,
      logger: this._logger,
      getRelayInfo: () => this.getRelayInfo(),
      onConnection: (socket) => {
        const instance = createClientSession(
          this._sessionHost,
          socket,
          this._logger,
        );
        this._sessions.add(instance);
        void instance.closed.then(() => this._sessions.delete(instance));

        this.conn += 1;
      },
    });
    this._transport = transport;

    try {
      await transport.start();
    } catch (error) {
      if (this._transport === transport) this._transport = null;
      throw error;
    }

    if (this._purge !== null) {
      if (this._purgeTimer) {
        clearInterval(this._purgeTimer);
      }
      this._purgeTimer = setInterval(() => {
        this._cache = [];
      }, this._purge * 1000);
      maybeUnref(this._purgeTimer);
    }
    this._logger.info("Relay started", { url: this.url });
    this._emitter.emit("connected");
    return this;
  }

  onconnect(cb: () => void) {
    this._emitter.on("connected", cb);
  }

  close(): Promise<void> {
    if (this._closePromise) {
      return this._closePromise;
    }

    const closePromise = this.performClose();

    this._closePromise = closePromise;
    const clearClosePromise = () => {
      if (this._closePromise === closePromise) this._closePromise = null;
    };
    void closePromise.then(clearClosePromise, clearClosePromise);

    return closePromise;
  }

  private async performClose(): Promise<void> {
    const closedUrl = this.url;
    const transport = this._transport;
    const sessions = [...this._sessions];

    this._emitter.removeAllListeners();
    if (this._purgeTimer) clearInterval(this._purgeTimer);
    this._purgeTimer = null;
    this._transport = null;
    this._subs.clear();
    this._cache = [];

    if (transport) {
      await transport.close(
        async () => {
          await Promise.all(sessions.map((session) => session.close()));
        },
        () => sessions.forEach((session) => session.forceClose()),
      );
      notifyRelayDisconnectObservers(closedUrl);
    }

    this._sessions.clear();
    this.conn = 0;
    this._logger.info("Relay closed", { url: closedUrl });
  }

  store(event: NostrEvent) {
    const isSimpleReplaceable =
      event.kind === 0 ||
      event.kind === 3 ||
      (event.kind >= 10000 && event.kind < 20000);
    const isParameterizedReplaceable =
      event.kind >= 30000 && event.kind < 40000;

    let shouldAddEvent = true;

    if (isSimpleReplaceable) {
      // Check if a newer or equally new (by lexicographically smaller ID, per NIP-01) event already exists
      for (const cachedEvent of this._cache) {
        if (
          cachedEvent.pubkey === event.pubkey &&
          cachedEvent.kind === event.kind
        ) {
          if (cachedEvent.created_at > event.created_at) {
            shouldAddEvent = false; // Cached is strictly newer
            break;
          }
          if (
            cachedEvent.created_at === event.created_at &&
            cachedEvent.id <= event.id // NIP-01: lowest ID wins ties (or duplicate ID)
          ) {
            shouldAddEvent = false; // Cached is same age and wins by smaller/equal ID
            break;
          }
        }
      }

      if (shouldAddEvent) {
        // Remove all existing events of this kind and pubkey before adding the new one
        this._cache = this._cache.filter(
          (cachedEvent) =>
            !(
              cachedEvent.pubkey === event.pubkey &&
              cachedEvent.kind === event.kind
            ),
        );
        this._logger.debug("Replacing cached replaceable Nostr Events", {
          kind: event.kind,
          pubkey: event.pubkey,
          eventId: event.id,
        });
      }
    } else if (isParameterizedReplaceable) {
      const dTagValue = event.tags.find((tag) => tag[0] === "d")?.[1] || "";

      for (const cachedEvent of this._cache) {
        if (
          cachedEvent.pubkey === event.pubkey &&
          cachedEvent.kind === event.kind
        ) {
          const cachedDTagValue =
            cachedEvent.tags.find((tag) => tag[0] === "d")?.[1] || "";
          if (cachedDTagValue === dTagValue) {
            if (cachedEvent.created_at > event.created_at) {
              shouldAddEvent = false; // Cached is strictly newer
              break;
            }
            if (
              cachedEvent.created_at === event.created_at &&
              cachedEvent.id <= event.id // NIP-01: lowest ID wins ties (or duplicate ID)
            ) {
              shouldAddEvent = false; // Cached is same age and wins by smaller/equal ID
              break;
            }
          }
        }
      }

      if (shouldAddEvent) {
        // Remove all existing events of this kind, pubkey, and dTagValue
        this._cache = this._cache.filter(
          (cachedEvent) =>
            !(
              cachedEvent.pubkey === event.pubkey &&
              cachedEvent.kind === event.kind &&
              (cachedEvent.tags.find((tag) => tag[0] === "d")?.[1] || "") ===
                dTagValue
            ),
        );
        this._logger.debug("Replacing cached addressable Nostr Events", {
          kind: event.kind,
          pubkey: event.pubkey,
          dTag: dTagValue,
          eventId: event.id,
        });
      }
    } else if (this._cache.some((cachedEvent) => cachedEvent.id === event.id)) {
      shouldAddEvent = false;
    }

    if (shouldAddEvent) {
      this._cache.push(event);
      // Sort the cache:
      // 1. created_at timestamp (descending - newer events first)
      // 2. event id (lexicographically smaller first for ties - NIP-01 tie-breaking)
      this._cache.sort((a, b) => {
        if (a.created_at !== b.created_at) {
          return b.created_at - a.created_at; // Newer events first
        }
        // If created_at is the same, sort by id (lexicographically smaller id wins)
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      this._logger.trace("Stored Nostr Event", {
        eventId: event.id,
        cacheSize: this._cache.length,
      });
    } else {
      this._logger.debug("Discarded stale Nostr Event", {
        eventId: event.id,
      });
    }
  }
}
