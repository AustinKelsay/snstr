import { RelayPool, type SubscriptionHandle } from "../nip01/relayPool.js";
import type { Relay } from "../nip01/relay.js";
import {
  attachSubscribeHooks,
  getRelayDisconnectGeneration,
  onRelayUnsubscribe,
} from "../nip01/relay-hooks.js";
import { NostrEvent, RelayEvent, RelayStatus } from "../types/nostr.js";
import { getPublicKey } from "../utils/crypto.js";
import {
  createEvent,
  createSignedEvent,
  getEventHash,
} from "../nip01/event.js";
import {
  encrypt as encryptNIP04,
  decrypt as decryptNIP04,
} from "../nip04/index.js";
import {
  encrypt as encryptNIP44,
  decrypt as decryptNIP44,
} from "../nip44/index.js";
import {
  NIP47Method,
  NIP47Request,
  NIP47Response,
  NIP47ConnectionOptions,
  NIP47EventKind,
  NIP47Notification,
  TransactionType,
  NIP47ErrorCode,
  GetInfoRequest,
  PayInvoiceRequest,
  MakeInvoiceRequest,
  LookupInvoiceRequest,
  GetInfoResponse,
  PayInvoiceResponse,
  MakeInvoiceResponse,
  NIP47Error,
  ERROR_CATEGORIES,
  ERROR_RECOVERY_HINTS,
  NIP47ErrorCategory,
  NIP47Transaction,
  ListTransactionsResponseResult,
  SignMessageResponseResult,
  NIP47EncryptionScheme,
  GetInfoResponseResult,
} from "./types.js";
import { SecurityValidationError } from "../utils/security-validator.js";
import { Logger, LogLevel } from "../utils/logger.js";
import type { DiagnosticLogger } from "../utils/logger.js";
import { createCombinedAbortSignal, maybeUnref } from "../utils/timers.js";
import { generateNWCURL, parseNIP47Response, parseNWCURL } from "./protocol.js";

export { generateNWCURL, parseNWCURL };

/**
 * Retry configuration
 */
export interface RetryOptions {
  maxRetries: number;
  initialDelay: number; // in milliseconds
  maxDelay: number; // in milliseconds
  factor: number; // exponential backoff factor
}

/**
 * Default retry options
 */
const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 3,
  initialDelay: 1000, // 1 second
  maxDelay: 10000, // 10 seconds
  factor: 2, // Exponential backoff factor
};

// Custom error class for NIP-47 errors
export class NIP47ClientError extends Error {
  code: NIP47ErrorCode;
  category: NIP47ErrorCategory;
  recoveryHint?: string;
  data?: Record<string, unknown>;

  constructor(
    message: string,
    code: NIP47ErrorCode,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "NIP47ClientError";
    this.code = code;

    // Determine error category
    this.category = ERROR_CATEGORIES[code] || NIP47ErrorCategory.INTERNAL;

    // Add recovery hint if available
    this.recoveryHint = ERROR_RECOVERY_HINTS[code];

    // Add additional error data if provided
    this.data = data;
  }

  /**
   * Creates an error instance from a NIP47Error response
   */
  static fromResponseError(error: NIP47Error): NIP47ClientError {
    return new NIP47ClientError(
      error.message || "Unknown error",
      error.code || NIP47ErrorCode.INTERNAL_ERROR,
      error.data,
    );
  }

  /**
   * Check if the error is a network-related error
   */
  isNetworkError(): boolean {
    return this.category === NIP47ErrorCategory.NETWORK;
  }

  /**
   * Check if the error is a timeout
   */
  isTimeoutError(): boolean {
    return this.category === NIP47ErrorCategory.TIMEOUT;
  }

  /**
   * Check if the error is authorization-related
   */
  isAuthorizationError(): boolean {
    return this.category === NIP47ErrorCategory.AUTHORIZATION;
  }

  /**
   * Check if retry is recommended for this error
   */
  isRetriable(): boolean {
    return (
      this.isNetworkError() ||
      this.isTimeoutError() ||
      this.code === NIP47ErrorCode.WALLET_UNAVAILABLE
    );
  }

  /**
   * Get user-friendly error message including recovery hint
   */
  getUserMessage(): string {
    return this.recoveryHint
      ? `${this.message}. ${this.recoveryHint}`
      : this.message;
  }
}

/**
 * Nostr Wallet Connect client implementation
 *
 * This class provides an API for applications to connect to a NIP-47 compatible
 * wallet service over Nostr.
 */
export class NostrWalletConnectClient {
  private pubkey: string;
  private clientPrivkey: string;
  private clientPubkey: string;
  private relays: string[];
  private pool: RelayPool;
  private ownsPool: boolean;
  private logger: DiagnosticLogger;
  private supportedMethods: string[] = [];
  private supportedNotifications: string[] = [];
  private supportedEncryption: NIP47EncryptionScheme[] = [];
  private preferredEncryption: NIP47EncryptionScheme;
  private notificationHandlers = new Map<
    string,
    ((notification: NIP47Notification<unknown>) => void)[]
  >();
  private pendingRequests = new Map<
    string,
    {
      resolve: (response: NIP47Response) => void;
      encryptionScheme: NIP47EncryptionScheme;
    }
  >();
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;
  private lifecycleGeneration = 0;
  private lifecycleAbortController = new AbortController();
  private waitForCapabilityDiscovery = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 3000));
  private subscription: SubscriptionHandle | null = null;
  private relayRecoverySubs = new Map<string, SubscriptionHandle>();
  private inFlightRecovery = new Map<string, Promise<boolean>>();
  private pendingInitialSubRelays = new Set<string>();
  private replayedBeforeConnect = new Set<string>();
  private relayConnectSeq = new Map<string, number>();
  private lastAttemptedConnectSeq = new Map<string, number>();
  private confirmedRelays = new Map<string, Relay>();
  private relayStateWaiters = new Map<string, Set<() => void>>();
  private relayTrackerDetachers = new Map<
    string,
    { relay: Relay; generation: number; detach: () => void }
  >();
  private seenEventIds = new Set<string>();

  constructor(options: NIP47ConnectionOptions) {
    if (!options.pubkey) {
      throw new Error("Missing pubkey in connection options");
    }

    if (!options.secret) {
      throw new Error("Missing secret in connection options");
    }

    if (!options.relays || options.relays.length === 0) {
      throw new Error("At least one relay must be specified");
    }

    this.pubkey = options.pubkey;
    this.clientPrivkey = options.secret;
    this.clientPubkey = getPublicKey(this.clientPrivkey);
    this.relays = options.relays;
    if (options.pool) {
      this.pool = options.pool;
      this.ownsPool = false;
      for (const relay of this.relays) {
        this.pool.addRelay(relay);
      }
    } else {
      this.pool = new RelayPool(this.relays, {
        relayOptions: { autoReconnect: false },
      });
      this.ownsPool = true;
    }
    this.logger =
      options.logger ??
      new Logger({ level: LogLevel.WARN, prefix: "nip47-client" });

    // Set preferred encryption (default to NIP-44 if not specified)
    this.preferredEncryption =
      options.preferredEncryption || NIP47EncryptionScheme.NIP44_V2;
  }

  /**
   * Initialize the client, connect to relays and fetch capabilities
   */
  public init(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (this.initializationPromise) return this.initializationPromise;

    const generation = this.lifecycleGeneration;
    const initialization = this.initialize(generation).finally(() => {
      if (this.initializationPromise === initialization) {
        this.initializationPromise = null;
      }
    });
    this.initializationPromise = initialization;
    return initialization;
  }

  /** Perform one initialization attempt. */
  private async initialize(generation: number): Promise<void> {
    let attemptSub: SubscriptionHandle | null = null;
    try {
      this.lifecycleAbortController = new AbortController();
      this.seenEventIds.clear();
      this.confirmedRelays.clear();

      // Snapshot existing relay instances and disconnect generations so a
      // transport drop during pool.connect() can be distinguished from an
      // explicit pool.close() / disconnect() or relay replacement.
      const preConnectRelays = new Map<
        string,
        { relay: Relay; disconnectGen: number | undefined }
      >();
      for (const rawUrl of this.relays) {
        try {
          const canonical = this.pool.normalizeRelayUrl(rawUrl);
          const existing =
            this.pool.getRelay(canonical) ??
            (typeof this.pool.addRelay === "function"
              ? this.pool.addRelay(canonical)
              : undefined);
          if (existing) {
            preConnectRelays.set(canonical, {
              relay: existing,
              disconnectGen: getRelayDisconnectGeneration(existing),
            });
          }
        } catch {
          // Ignore invalid relay URLs
        }
      }

      // Connect to relays once and classify currently reachable vs. offline relays
      const connectResults = await this.pool.connect(this.relays, {
        signal: this.lifecycleAbortController.signal,
      });
      this.assertInitializationCurrent(generation);

      const readyRelays: string[] = [];
      const previouslyConnectedRelays: string[] = [];
      const offlineRelays: string[] = [];
      for (const rawUrl of this.relays) {
        let canonical = rawUrl;
        try {
          canonical = this.pool.normalizeRelayUrl(rawUrl);
        } catch {
          continue;
        }
        const relay = this.pool.getRelay(canonical);
        if (relay?.status === RelayStatus.CONNECTED) {
          if (!readyRelays.includes(canonical)) {
            readyRelays.push(canonical);
          }
        } else {
          const pre = preConnectRelays.get(canonical);
          const naturalDropOnSameRelay =
            relay !== undefined &&
            relay.status !== RelayStatus.CLOSED &&
            connectResults.get(canonical) === true &&
            pre !== undefined &&
            pre.relay === relay &&
            getRelayDisconnectGeneration(relay) === pre.disconnectGen;
          if (
            naturalDropOnSameRelay &&
            !previouslyConnectedRelays.includes(canonical)
          ) {
            previouslyConnectedRelays.push(canonical);
          }
          if (!offlineRelays.includes(canonical)) {
            offlineRelays.push(canonical);
          }
        }
      }

      if (
        connectResults.size > 0 &&
        readyRelays.length === 0 &&
        previouslyConnectedRelays.length === 0
      ) {
        throw new Error("Failed to connect to any NIP-47 relay");
      }
      this.logger.info("Client connected to configured relays");

      // Subscribe immediately to ready relays (or retry relays that connected
      // in the initial handshake pass if none remained open), and passively
      // listen for offline relays to recover. Install lifecycle trackers BEFORE
      // setup so reconnects during setup are observed and reconciled once the
      // initial handle is assigned (avoiding duplicates and missed reconnects).
      const initialSubRelays =
        readyRelays.length > 0
          ? readyRelays
          : previouslyConnectedRelays.length > 0
            ? previouslyConnectedRelays
            : this.relays;
      const initialSubSet = new Set(initialSubRelays);
      const deferredOfflineRelays = offlineRelays.filter(
        (u) => !initialSubSet.has(u),
      );
      const initialConnectSeq = new Map<string, number>();
      for (const rawUrl of [...initialSubRelays, ...deferredOfflineRelays]) {
        let canonical = rawUrl;
        try {
          canonical = this.pool.normalizeRelayUrl(rawUrl);
        } catch {
          continue;
        }
        this.ensureRelayLifecycleTracked(canonical, generation);
        this.pendingInitialSubRelays.add(canonical);
        initialConnectSeq.set(
          canonical,
          this.relayConnectSeq.get(canonical) ?? 0,
        );
      }
      try {
        attemptSub = await this.setupSubscription(generation, initialSubRelays);
      } finally {
        if (generation === this.lifecycleGeneration) {
          this.pendingInitialSubRelays.clear();
        }
      }
      this.assertInitializationCurrent(generation);
      this.subscription = attemptSub;
      for (const rawUrl of initialSubRelays) {
        let readyUrl = rawUrl;
        try {
          readyUrl = this.pool.normalizeRelayUrl(rawUrl);
        } catch {
          continue;
        }
        this.ensureRelayLifecycleTracked(readyUrl, generation);
        const currentSeq = this.relayConnectSeq.get(readyUrl) ?? 0;
        if (this.hasLiveSubOnRelay(readyUrl)) {
          this.lastAttemptedConnectSeq.set(readyUrl, currentSeq);
        } else {
          const startSeq = initialConnectSeq.get(readyUrl) ?? 0;
          const lastSeq = Math.max(
            this.lastAttemptedConnectSeq.get(readyUrl) ?? -1,
            startSeq,
          );
          this.lastAttemptedConnectSeq.set(readyUrl, lastSeq);
          const relay = this.pool.getRelay(readyUrl);
          if (
            relay?.status === RelayStatus.CONNECTED &&
            currentSeq > lastSeq &&
            !this.inFlightRecovery.has(readyUrl)
          ) {
            void this.ensureConfirmedRecoverySubscription(
              readyUrl,
              generation,
              this.lifecycleAbortController.signal,
              true,
            );
          }
        }
      }
      for (const offlineUrl of deferredOfflineRelays) {
        this.ensureRelayLifecycleTracked(offlineUrl, generation);
        const relay = this.pool.getRelay(offlineUrl);
        if (
          relay?.status === RelayStatus.CONNECTED &&
          !this.hasLiveSubOnRelay(offlineUrl) &&
          !this.inFlightRecovery.has(offlineUrl)
        ) {
          void this.ensureConfirmedRecoverySubscription(
            offlineUrl,
            generation,
            this.lifecycleAbortController.signal,
            true,
          );
        }
      }
      this.logger.info("Client subscribed to service events");

      // Wait for capabilities to be discovered via events
      this.logger.debug("Waiting for service capabilities...");
      await this.waitForCapabilityDiscovery();
      this.assertInitializationCurrent(generation);

      if (this.supportedMethods.length === 0) {
        this.logger.warn(
          "No methods discovered from service after timeout, will try explicit getInfo call",
        );
        // Fallback to the one request allowed before initialization completes.
        const info = await this.fetchInfo(undefined, true, generation);
        this.assertInitializationCurrent(generation);
        if (info && info.methods) {
          this.supportedMethods = info.methods;
          this.logger.info(
            `Discovered methods via getInfo: ${this.supportedMethods.join(", ")}`,
          );
        }
        if (info && info.notifications) {
          this.supportedNotifications = info.notifications;
          this.logger.info(
            `Discovered notifications via getInfo: ${this.supportedNotifications.join(", ")}`,
          );
        }
      }

      if (!this.hasLiveSubscription()) {
        throw new Error(
          "NIP-47 response subscription was closed before initialization completed",
        );
      }

      this.initialized = true;
    } catch (error) {
      if (attemptSub) {
        attemptSub.close();
      }
      if (this.subscription === attemptSub) {
        this.subscription = null;
      }
      if (generation === this.lifecycleGeneration) {
        this.lifecycleGeneration += 1;
        this.lifecycleAbortController.abort();
        this.clearLateSubscriptions();
        this.initialized = false;
      }
      throw new Error(`Failed to initialize wallet connection: ${error}`);
    }
  }

  private getSubscriptionFilters(): Array<{
    kinds: number[];
    authors: string[];
    "#p"?: string[];
  }> {
    return [
      {
        kinds: [
          NIP47EventKind.RESPONSE,
          NIP47EventKind.NOTIFICATION,
          NIP47EventKind.NOTIFICATION_NIP44,
        ],
        authors: [this.pubkey],
        "#p": [this.clientPubkey],
      },
      {
        kinds: [NIP47EventKind.INFO],
        authors: [this.pubkey],
      },
    ];
  }

  private clearLateSubscriptions(): void {
    for (const entry of this.relayTrackerDetachers.values()) {
      entry.detach();
    }
    this.relayTrackerDetachers.clear();
    for (const sub of this.relayRecoverySubs.values()) {
      sub.close();
    }
    this.relayRecoverySubs.clear();
    this.inFlightRecovery.clear();
    this.pendingInitialSubRelays.clear();
    this.replayedBeforeConnect.clear();
    this.relayConnectSeq.clear();
    this.lastAttemptedConnectSeq.clear();
    this.confirmedRelays.clear();
    for (const waiters of this.relayStateWaiters.values()) {
      for (const wake of waiters) {
        wake();
      }
    }
    this.relayStateWaiters.clear();
  }

  private notifyRelayState(relayUrl: string): void {
    const waiters = this.relayStateWaiters.get(relayUrl);
    if (!waiters) return;
    for (const wake of waiters) {
      wake();
    }
    waiters.clear();
  }

  private ensureRelayLifecycleTracked(
    relayUrl: string,
    generation: number,
  ): void {
    if (
      generation !== this.lifecycleGeneration ||
      this.lifecycleAbortController.signal.aborted
    ) {
      return;
    }
    const relay = this.pool.getRelay(relayUrl);
    if (!relay || typeof relay.on !== "function") return;
    const existing = this.relayTrackerDetachers.get(relay.url);
    let replacedRelay = false;
    if (existing) {
      if (existing.relay === relay && existing.generation === generation) {
        return;
      }
      replacedRelay = existing.relay !== relay;
      existing.detach();
      this.relayTrackerDetachers.delete(relay.url);
    }
    if (replacedRelay) {
      this.replayedBeforeConnect.delete(relay.url);
      if (relay.status === RelayStatus.CONNECTED) {
        this.relayConnectSeq.set(
          relay.url,
          (this.relayConnectSeq.get(relay.url) ?? 0) + 1,
        );
      }
    }
    const onConnect = () => {
      if (generation !== this.lifecycleGeneration) return;
      const nextSeq = (this.relayConnectSeq.get(relay.url) ?? 0) + 1;
      this.relayConnectSeq.set(relay.url, nextSeq);
      const replayed = this.replayedBeforeConnect.delete(relay.url);
      if (replayed || this.hasLiveSubOnRelay(relay.url)) {
        // Relay.onopen() already replayed our subscription on this connection
        // before emitting Connect (even if handle registration is still pending
        // or the relay rejected the replayed REQ synchronously), so mark this
        // connection as attempted.
        this.lastAttemptedConnectSeq.set(relay.url, nextSeq);
        return;
      }
      if (
        this.pendingInitialSubRelays.has(relay.url) ||
        this.inFlightRecovery.has(relay.url)
      ) {
        // Initial setup / in-flight recovery will reconcile relayConnectSeq vs
        // lastAttemptedConnectSeq once the handle is assigned or recovery unwinds.
        return;
      }
      void this.ensureConfirmedRecoverySubscription(
        relay.url,
        generation,
        this.lifecycleAbortController.signal,
        true,
      );
    };
    const onDisconnect = () => {
      if (generation !== this.lifecycleGeneration) return;
      this.replayedBeforeConnect.delete(relay.url);
      if (this.confirmedRelays.get(relay.url) === relay) {
        this.confirmedRelays.delete(relay.url);
      }
      this.notifyRelayState(relay.url);
    };
    relay.on(RelayEvent.Connect, onConnect);
    relay.on(RelayEvent.Disconnect, onDisconnect);
    this.relayTrackerDetachers.set(relay.url, {
      relay,
      generation,
      detach: () => {
        relay.off(RelayEvent.Connect, onConnect);
        relay.off(RelayEvent.Disconnect, onDisconnect);
      },
    });
  }

  private hasLiveSubOnRelay(canonicalUrl: string): boolean {
    if (this.subscription?.relays.includes(canonicalUrl)) {
      return true;
    }
    const recoverySub = this.relayRecoverySubs.get(canonicalUrl);
    return recoverySub ? recoverySub.relays.includes(canonicalUrl) : false;
  }

  private isRelayConfirmedAndLive(canonicalUrl: string): boolean {
    const relay = this.pool.getRelay(canonicalUrl);
    return Boolean(
      relay &&
        relay.status === RelayStatus.CONNECTED &&
        this.confirmedRelays.get(canonicalUrl) === relay &&
        this.hasLiveSubOnRelay(canonicalUrl),
    );
  }

  private getConfirmedConnectedRelays(): string[] {
    const subs = [
      ...(this.subscription ? [this.subscription] : []),
      ...this.relayRecoverySubs.values(),
    ];
    const result: string[] = [];
    for (const sub of subs) {
      for (const url of sub.relays) {
        if (this.isRelayConfirmedAndLive(url) && !result.includes(url)) {
          result.push(url);
        }
      }
    }
    return result;
  }

  private getSubscribedConnectedRelays(): string[] {
    const subs = [
      ...(this.subscription ? [this.subscription] : []),
      ...this.relayRecoverySubs.values(),
    ];
    const result: string[] = [];
    for (const sub of subs) {
      for (const url of sub.relays) {
        if (
          this.pool.getRelay(url)?.status === RelayStatus.CONNECTED &&
          !result.includes(url)
        ) {
          result.push(url);
        }
      }
    }
    return result;
  }

  private hasLiveSubscription(): boolean {
    return this.getSubscribedConnectedRelays().length > 0;
  }

  private async waitForRelayConfirmation(
    canonical: string,
    generation: number,
    timeoutMs: number,
  ): Promise<boolean> {
    const lifecycleSignal = this.lifecycleAbortController.signal;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      if (generation !== this.lifecycleGeneration || lifecycleSignal.aborted) {
        return false;
      }
      if (this.isRelayConfirmedAndLive(canonical)) {
        return true;
      }
      const relay = this.pool.getRelay(canonical);
      if (
        !relay ||
        relay.status !== RelayStatus.CONNECTED ||
        !this.hasLiveSubOnRelay(canonical)
      ) {
        return false;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return false;
      }
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          lifecycleSignal.removeEventListener("abort", finish);
          this.relayStateWaiters.get(canonical)?.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, remaining);
        maybeUnref(timer);
        lifecycleSignal.addEventListener("abort", finish, { once: true });
        let waiters = this.relayStateWaiters.get(canonical);
        if (!waiters) {
          waiters = new Set();
          this.relayStateWaiters.set(canonical, waiters);
        }
        waiters.add(finish);
      });
    }
  }

  private async ensureConfirmedRecoverySubscription(
    relayUrl: string,
    generation: number,
    requestSignal: AbortSignal,
    passiveOnly = false,
  ): Promise<boolean> {
    if (generation !== this.lifecycleGeneration || requestSignal.aborted) {
      return false;
    }
    let canonical: string;
    try {
      canonical = this.pool.normalizeRelayUrl(relayUrl);
    } catch {
      return false;
    }
    if (this.isRelayConfirmedAndLive(canonical)) {
      return true;
    }

    let sharedRecovery = this.inFlightRecovery.get(canonical);
    if (!sharedRecovery) {
      const lifecycleSignal = this.lifecycleAbortController.signal;
      sharedRecovery = (async (): Promise<boolean> => {
        if (
          generation !== this.lifecycleGeneration ||
          lifecycleSignal.aborted
        ) {
          return false;
        }
        const relay = this.pool.getRelay(canonical);
        if (relay) {
          this.ensureRelayLifecycleTracked(canonical, generation);
        }
        if (!relay || relay.status !== RelayStatus.CONNECTED) {
          if (passiveOnly) {
            return false;
          }
          const connectResults = await this.pool.connect([canonical], {
            signal: lifecycleSignal,
          });
          if (
            generation !== this.lifecycleGeneration ||
            lifecycleSignal.aborted
          ) {
            return false;
          }
          if (!connectResults.get(canonical)) {
            return false;
          }
        }

        const connectedRelay = this.pool.getRelay(canonical);
        if (
          !connectedRelay ||
          connectedRelay.status !== RelayStatus.CONNECTED
        ) {
          return false;
        }

        this.ensureRelayLifecycleTracked(canonical, generation);
        const attemptConnectSeq = this.relayConnectSeq.get(canonical) ?? 0;
        this.lastAttemptedConnectSeq.set(canonical, attemptConnectSeq);

        const confirmTimeoutMs = Math.max(
          500,
          this.pool.getConnectionTimeout(),
        );

        // If Relay.onopen already restored our existing subscription (or another
        // path already subscribed it), wait for its EOSE instead of stacking
        // a duplicate subscription on the same relay connection.
        if (this.hasLiveSubOnRelay(canonical)) {
          return await this.waitForRelayConfirmation(
            canonical,
            generation,
            confirmTimeoutMs,
          );
        }

        // Clear any stale confirmation BEFORE retiring the old handle and creating
        // its replacement so old handle cleanup can never race with fresh EOSE.
        this.confirmedRelays.delete(canonical);
        const existingRecovery = this.relayRecoverySubs.get(canonical);
        if (existingRecovery) {
          this.relayRecoverySubs.delete(canonical);
          existingRecovery.close();
        }

        let sub: SubscriptionHandle | null = null;
        try {
          sub = await this.setupSubscription(
            generation,
            [canonical],
            lifecycleSignal,
          );
          if (
            generation !== this.lifecycleGeneration ||
            lifecycleSignal.aborted
          ) {
            sub.close();
            return false;
          }
          if (!sub.relays.includes(canonical)) {
            sub.close();
            return false;
          }
          const superseded = this.relayRecoverySubs.get(canonical);
          this.relayRecoverySubs.set(canonical, sub);
          if (superseded && superseded !== sub) {
            superseded.close();
          }
          const activeSub = sub;
          activeSub.closed.finally(() => {
            if (this.relayRecoverySubs.get(canonical) === activeSub) {
              this.relayRecoverySubs.delete(canonical);
              if (!this.hasLiveSubOnRelay(canonical)) {
                this.confirmedRelays.delete(canonical);
              }
              this.notifyRelayState(canonical);
            }
          });

          const confirmed = await this.waitForRelayConfirmation(
            canonical,
            generation,
            confirmTimeoutMs,
          );
          if (!confirmed) {
            const keepLiveSub =
              generation === this.lifecycleGeneration &&
              !lifecycleSignal.aborted &&
              this.pool.getRelay(canonical) === connectedRelay &&
              connectedRelay.status === RelayStatus.CONNECTED &&
              activeSub.relays.includes(canonical);
            if (!keepLiveSub) {
              activeSub.close();
            }
            return false;
          }
          return true;
        } catch {
          sub?.close();
          return false;
        }
      })().finally(() => {
        if (this.inFlightRecovery.get(canonical) === sharedRecovery) {
          this.inFlightRecovery.delete(canonical);
        }
        // If a newer connection opened while this recovery was running/unwinding
        // and no live subscription exists on it yet, subscribe immediately.
        if (
          generation === this.lifecycleGeneration &&
          !this.hasLiveSubOnRelay(canonical)
        ) {
          const currentRelay = this.pool.getRelay(canonical);
          if (currentRelay) {
            this.ensureRelayLifecycleTracked(canonical, generation);
          }
          const currentSeq = this.relayConnectSeq.get(canonical) ?? 0;
          const lastSeq = this.lastAttemptedConnectSeq.get(canonical) ?? -1;
          if (
            currentRelay?.status === RelayStatus.CONNECTED &&
            currentSeq > lastSeq
          ) {
            void this.ensureConfirmedRecoverySubscription(
              canonical,
              generation,
              this.lifecycleAbortController.signal,
              true,
            );
          }
        }
      });
      this.inFlightRecovery.set(canonical, sharedRecovery);
    }

    if (requestSignal.aborted) {
      return false;
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        requestSignal.removeEventListener("abort", onAbort);
        resolve(value);
      };
      const onAbort = () => finish(false);
      requestSignal.addEventListener("abort", onAbort, { once: true });
      sharedRecovery.then(
        (ok) => finish(ok && !requestSignal.aborted),
        () => finish(false),
      );
    });
  }

  /** Reject work from an initialization attempt invalidated by disconnect. */
  private assertInitializationCurrent(generation: number): void {
    if (generation !== this.lifecycleGeneration) {
      throw new Error("Client initialization cancelled by disconnect");
    }
  }

  /**
   * Check if the wallet supports a specific method
   */
  public supportsMethod(method: string): boolean {
    return this.supportedMethods.includes(method);
  }

  /**
   * Check if the wallet supports a specific notification type
   */
  public supportsNotification(type: string): boolean {
    return this.supportedNotifications.includes(type);
  }

  /**
   * Register a notification handler
   */
  public onNotification(
    type: string,
    handler: (notification: NIP47Notification<unknown>) => void,
  ): void {
    if (!this.notificationHandlers.has(type)) {
      this.notificationHandlers.set(type, []);
    }
    this.notificationHandlers.get(type)!.push(handler);
  }

  /**
   * Get the client's public key
   */
  public getPublicKey(): string {
    return this.clientPubkey;
  }

  /**
   * Get access to the underlying RelayPool
   */
  public getRelayPool(): RelayPool {
    return this.pool;
  }

  /**
   * Disconnect from the wallet service
   */
  public async disconnect(): Promise<void> {
    this.lifecycleGeneration += 1;
    this.lifecycleAbortController.abort();
    this.initialized = false;
    this.initializationPromise = null;
    try {
      // Clean up any pending subscriptions and late-recovery listeners
      if (this.subscription) {
        this.subscription.close();
        this.subscription = null;
      }
      this.clearLateSubscriptions();

      // Reject any pending requests
      if (this.pendingRequests.size > 0) {
        this.pendingRequests.forEach((pendingRequest) => {
          pendingRequest.resolve({
            result_type: NIP47Method.GET_INFO, // Use a placeholder method
            result: null,
            error: {
              code: NIP47ErrorCode.CONNECTION_ERROR,
              message: "Client disconnected before receiving response",
              category: NIP47ErrorCategory.NETWORK,
            },
          });
        });

        this.pendingRequests.clear();
      }

      // Clear notification handlers
      this.notificationHandlers.clear();
      this.seenEventIds.clear();
      this.supportedMethods = [];
      this.supportedNotifications = [];
      this.supportedEncryption = [];

      // Disconnect owned pool and await shutdown cleanly
      if (this.ownsPool) {
        try {
          await this.pool.close();
        } catch (error) {
          this.logger.error(
            "Error disconnecting from relays:",
            error instanceof Error ? error : String(error),
          );
        }
      }
    } catch (error) {
      this.logger.error(
        "Error during client disconnect:",
        error instanceof Error ? error : String(error),
      );
    }
  }

  /**
   * Set up subscription to receive responses from the wallet service
   */
  private async setupSubscription(
    generation: number,
    relays: string[] = this.relays,
    signal: AbortSignal = this.lifecycleAbortController.signal,
  ): Promise<SubscriptionHandle> {
    this.logger.debug("Setting up client subscriptions");

    const subscribeOptions = attachSubscribeHooks(
      {
        dedupe: false,
        signal,
        onEvent: (event: NostrEvent, _relay: string) => {
          if (generation !== this.lifecycleGeneration) return;
          this.logger.debug(`Received event of kind ${event.kind}`);
          this.handleEvent(event);
        },
        onRelayEose: (relayUrl: string) => {
          if (generation !== this.lifecycleGeneration) return;
          const relay = this.pool.getRelay(relayUrl);
          if (!relay) return;
          this.ensureRelayLifecycleTracked(relayUrl, generation);
          this.confirmedRelays.set(relayUrl, relay);
          this.notifyRelayState(relayUrl);
        },
        onRelayClosed: (relayUrl: string) => {
          if (generation !== this.lifecycleGeneration) return;
          const relay = this.pool.getRelay(relayUrl);
          if (!this.hasLiveSubOnRelay(relayUrl)) {
            if (!relay || this.confirmedRelays.get(relayUrl) === relay) {
              this.confirmedRelays.delete(relayUrl);
            }
          }
          this.notifyRelayState(relayUrl);
        },
      },
      {
        skipLateConnect: true,
        onRelayDispatched: (relayUrl: string) => {
          if (generation !== this.lifecycleGeneration) return;
          this.ensureRelayLifecycleTracked(relayUrl, generation);
          const seq = this.relayConnectSeq.get(relayUrl) ?? 0;
          const prev = this.lastAttemptedConnectSeq.get(relayUrl) ?? -1;
          if (seq > prev) {
            this.lastAttemptedConnectSeq.set(relayUrl, seq);
          }
        },
        onRelayReplayed: (relayUrl: string) => {
          if (generation !== this.lifecycleGeneration) return;
          this.ensureRelayLifecycleTracked(relayUrl, generation);
          const currentRelay = this.pool.getRelay(relayUrl);
          if (
            currentRelay &&
            this.relayTrackerDetachers.get(relayUrl)?.relay === currentRelay
          ) {
            this.replayedBeforeConnect.add(relayUrl);
          }
        },
      },
    );

    const sub = await this.pool.subscribe(
      relays,
      this.getSubscriptionFilters(),
      subscribeOptions,
    );
    if (
      generation !== this.lifecycleGeneration ||
      this.lifecycleAbortController.signal.aborted
    ) {
      sub.close();
      return sub;
    }
    for (const rawUrl of relays) {
      try {
        this.ensureRelayLifecycleTracked(
          this.pool.normalizeRelayUrl(rawUrl),
          generation,
        );
      } catch {
        // Ignore invalid relay URLs
      }
    }
    for (const url of sub.relays) {
      this.ensureRelayLifecycleTracked(url, generation);
    }
    this.logger.debug(
      `Established client subscription across ${sub.relays.length} relay(s)`,
    );
    return sub;
  }

  /**
   * Handle incoming events from the wallet service
   */
  private async handleEvent(event: NostrEvent): Promise<void> {
    if (this.seenEventIds.has(event.id)) {
      return;
    }
    if (this.seenEventIds.size >= 5000) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest !== undefined) {
        this.seenEventIds.delete(oldest);
      }
    }
    this.seenEventIds.add(event.id);
    this.logger.debug(`Handling event of kind ${event.kind}`);

    if (event.kind === NIP47EventKind.RESPONSE) {
      this.logger.debug(
        `Processing as RESPONSE event (kind ${NIP47EventKind.RESPONSE})`,
      );
      await this.handleResponse(event);
    } else if (
      event.kind === NIP47EventKind.NOTIFICATION ||
      event.kind === NIP47EventKind.NOTIFICATION_NIP44
    ) {
      this.logger.debug(
        `Processing as NOTIFICATION event (kind ${event.kind})`,
      );
      await this.handleNotification(event);
    } else if (event.kind === NIP47EventKind.INFO) {
      this.logger.debug(
        `Processing as INFO event (kind ${NIP47EventKind.INFO})`,
      );
      this.handleInfoEvent(event);
    } else {
      this.logger.debug(
        `Unknown event kind: ${event.kind}, expected one of: ${NIP47EventKind.RESPONSE}, ${NIP47EventKind.NOTIFICATION}, ${NIP47EventKind.NOTIFICATION_NIP44}, ${NIP47EventKind.INFO}`,
      );
    }
  }

  /**
   * Handle response events
   */
  private async handleResponse(event: NostrEvent): Promise<void> {
    let responseEncryptionScheme: NIP47EncryptionScheme | undefined;
    try {
      // Find the e-tag which references the request event ID first
      const eTags = event.tags.filter(
        (tag) => Array.isArray(tag) && tag.length > 0 && tag[0] === "e",
      );

      if (eTags.length === 0) {
        this.logger.warn(
          "Response event has no e-tag, cannot correlate with a request",
        );
        return;
      }

      // Get the request ID from the e-tag
      let requestId: string;
      try {
        const firstETag = eTags[0];
        requestId = firstETag[1]; // e-tags have structure ["e", requestId, ...]
      } catch (error) {
        if (error instanceof SecurityValidationError) {
          this.logger.warn(
            `NIP-47: Bounds checking error in e-tag processing: ${error.message}`,
          );
        }
        return;
      }

      // Find the pending request to get the encryption scheme
      const pendingRequest = this.pendingRequests.get(requestId);
      if (!pendingRequest) {
        this.logger.warn("No pending request found for response event");
        return;
      }

      // Use the tracked encryption scheme from the request
      let decrypted: string;
      const { encryptionScheme } = pendingRequest;
      responseEncryptionScheme = encryptionScheme;

      if (encryptionScheme === NIP47EncryptionScheme.NIP44_V2) {
        decrypted = await decryptNIP44(
          event.content,
          this.clientPrivkey,
          this.pubkey,
        );
      } else {
        decrypted = decryptNIP04(
          this.clientPrivkey,
          this.pubkey,
          event.content,
        );
      }

      const response = parseNIP47Response(
        decrypted,
        (message) =>
          new NIP47ClientError(message, NIP47ErrorCode.INVALID_REQUEST),
      );

      this.logger.debug(`Validated response of type: ${response.result_type}`);

      this.logger.debug("Correlated response with a pending request");

      // Resolve the pending request
      pendingRequest.resolve(response);
      this.pendingRequests.delete(requestId);
      this.logger.debug("Pending request resolved successfully");
    } catch (error) {
      if (error instanceof SecurityValidationError) {
        this.logger.warn(
          `NIP-47: Security validation error in response handling: ${error.message}`,
        );
      } else {
        this.logger.error(
          responseEncryptionScheme
            ? `Error handling ${responseEncryptionScheme} response event:`
            : "Error handling response event:",
          error instanceof Error ? error : String(error),
        );
      }
    }
  }

  /**
   * Handle notification events
   */
  private async handleNotification(event: NostrEvent): Promise<void> {
    try {
      // Decrypt the content with client's private key and service's public key
      let decrypted: string;

      // Determine encryption based on event kind
      if (event.kind === NIP47EventKind.NOTIFICATION_NIP44) {
        decrypted = await decryptNIP44(
          event.content,
          this.clientPrivkey,
          this.pubkey,
        );
      } else {
        // NIP47EventKind.NOTIFICATION uses NIP-04
        decrypted = decryptNIP04(
          this.clientPrivkey,
          this.pubkey,
          event.content,
        );
      }

      const notification: NIP47Notification<unknown> = JSON.parse(decrypted);

      // Find and call the notification handlers
      const handlers = this.notificationHandlers.get(
        notification.notification_type,
      );
      if (handlers) {
        handlers.forEach((handler) => handler(notification));
      }
    } catch (error) {
      this.logger.error(
        "Failed to handle notification:",
        error instanceof Error ? error : String(error),
      );
    }
  }

  /**
   * Handle info events to discover capabilities
   */
  private handleInfoEvent(event: NostrEvent): void {
    try {
      this.logger.debug("Received INFO event");
      this.logger.debug(
        `Event kind: ${event.kind} (expected ${NIP47EventKind.INFO})`,
      );

      // Extract supported methods from content
      if (event.content.trim()) {
        this.supportedMethods = event.content.trim().split(" ");
      }

      // Extract supported notifications from tags
      const notificationsTag = event.tags.find(
        (tag: string[]) =>
          Array.isArray(tag) && tag.length > 1 && tag[0] === "notifications",
      );

      if (notificationsTag && typeof notificationsTag[1] === "string") {
        this.supportedNotifications = notificationsTag[1].split(" ");
      }

      // Extract supported encryption schemes from tags
      const encryptionTag = event.tags.find(
        (tag: string[]) =>
          Array.isArray(tag) && tag.length > 1 && tag[0] === "encryption",
      );

      if (encryptionTag && typeof encryptionTag[1] === "string") {
        const schemes = encryptionTag[1].split(" ");
        this.supportedEncryption = schemes
          .map((s) => s as NIP47EncryptionScheme)
          .filter((s) => Object.values(NIP47EncryptionScheme).includes(s));
      } else {
        // If no encryption tag, assume only NIP-04 is supported (backwards compatibility)
        this.supportedEncryption = [NIP47EncryptionScheme.NIP04];
      }

      this.logger.info("Discovered capabilities");
      this.logger.info(`Methods: ${this.supportedMethods.join(", ")}`);
      this.logger.info(
        `Notifications: ${this.supportedNotifications.join(", ")}`,
      );
      this.logger.info(`Encryption: ${this.supportedEncryption.join(", ")}`);
    } catch (error) {
      if (error instanceof SecurityValidationError) {
        this.logger.warn(
          `NIP-47: Security validation error in info event handling: ${error.message}`,
        );
      } else {
        this.logger.error(
          "Failed to handle info event:",
          error instanceof Error ? error : String(error),
        );
      }
    }
  }

  /**
   * Choose the best encryption scheme based on what's supported by both client and service
   */
  private chooseEncryptionScheme(): NIP47EncryptionScheme {
    // If service supports our preferred encryption, use it
    if (this.supportedEncryption.includes(this.preferredEncryption)) {
      return this.preferredEncryption;
    }

    // Otherwise, prefer NIP-44 if available
    if (this.supportedEncryption.includes(NIP47EncryptionScheme.NIP44_V2)) {
      return NIP47EncryptionScheme.NIP44_V2;
    }

    // Fall back to NIP-04
    return NIP47EncryptionScheme.NIP04;
  }

  /**
   * Send a request to the wallet service
   */
  private async sendRequest(
    request: NIP47Request,
    expiration?: number,
    allowDuringInitialization = false,
  ): Promise<NIP47Response> {
    const requestGeneration = this.lifecycleGeneration;
    const lifecycleSignal = this.lifecycleAbortController.signal;

    if (!this.initialized && !allowDuringInitialization) {
      throw new NIP47ClientError(
        "Client not initialized",
        NIP47ErrorCode.NOT_INITIALIZED,
      );
    }

    // Create tags for the request
    const tags: string[][] = [["p", this.pubkey]];

    // Add expiration tag if provided
    if (expiration) {
      // Ensure expiration is a timestamp in seconds
      const expirationTimestamp = Math.floor(expiration);
      tags.push(["expiration", expirationTimestamp.toString()]);
    }

    // Create event template
    const eventTemplate = {
      kind: NIP47EventKind.REQUEST,
      content: "",
      tags,
    };

    // Create the event
    const event = createEvent(eventTemplate, this.clientPubkey);

    // Choose the best encryption scheme
    const encryptionScheme = this.chooseEncryptionScheme();

    // Add encryption tag if using NIP-44
    if (encryptionScheme === NIP47EncryptionScheme.NIP44_V2) {
      event.tags.push(["encryption", encryptionScheme]);
    }

    // Encrypt the request
    let encryptedContent: string;
    try {
      if (encryptionScheme === NIP47EncryptionScheme.NIP44_V2) {
        encryptedContent = await encryptNIP44(
          JSON.stringify(request),
          this.clientPrivkey,
          this.pubkey,
        );
      } else {
        encryptedContent = encryptNIP04(
          this.clientPrivkey,
          this.pubkey,
          JSON.stringify(request),
        );
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Failed to encrypt request: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.ENCRYPTION_ERROR,
        { originalError: error, encryptionScheme },
      );
    }

    if (
      requestGeneration !== this.lifecycleGeneration ||
      lifecycleSignal.aborted
    ) {
      throw new NIP47ClientError(
        "Client disconnected before receiving response",
        NIP47ErrorCode.CONNECTION_ERROR,
      );
    }

    event.content = encryptedContent;

    // Generate event ID
    let eventId: string;
    try {
      eventId = await getEventHash(event);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Failed to generate event hash: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.INTERNAL_ERROR,
        { originalError: error },
      );
    }

    if (
      requestGeneration !== this.lifecycleGeneration ||
      lifecycleSignal.aborted
    ) {
      throw new NIP47ClientError(
        "Client disconnected before receiving response",
        NIP47ErrorCode.CONNECTION_ERROR,
      );
    }

    // Create a promise to wait for the response and cancel any in-flight
    // recovery/publish work as soon as the request settles, times out, or disconnects.
    let requestTimeout: ReturnType<typeof setTimeout> | null = null;
    const requestAbortController = new AbortController();
    const requestCombined = createCombinedAbortSignal([
      requestAbortController.signal,
      lifecycleSignal,
    ]);
    const requestSignal = requestCombined.signal;
    let requestSettled = false;

    const finishRequestControl = () => {
      if (requestSettled) return;
      requestSettled = true;
      if (requestTimeout) {
        clearTimeout(requestTimeout);
        requestTimeout = null;
      }
      requestAbortController.abort();
      requestCombined.cleanup();
    };

    const responsePromise = new Promise<NIP47Response>((resolve, reject) => {
      // Set timeout for request
      const timeoutMs = 30000; // 30 seconds
      requestTimeout = setTimeout(() => {
        this.pendingRequests.delete(eventId);
        finishRequestControl();
        reject(
          new NIP47ClientError("Request timed out", NIP47ErrorCode.TIMEOUT),
        );
      }, timeoutMs);
      maybeUnref(requestTimeout);

      // Store the resolve function and encryption scheme for later
      this.pendingRequests.set(eventId, {
        resolve: (response: NIP47Response) => {
          finishRequestControl();

          // Check for errors in the response
          if (response.error) {
            const error = NIP47ClientError.fromResponseError(response.error);
            reject(error);
          } else {
            resolve(response);
          }
        },
        encryptionScheme,
      });
    });

    // Attach an immediate rejection observer so a disconnect or timeout during
    // async publish never surfaces as an unhandledRejection before returning.
    responsePromise.catch(() => {});

    const isRequestStillActive = () =>
      !requestSettled &&
      !requestSignal.aborted &&
      requestGeneration === this.lifecycleGeneration &&
      this.pendingRequests.has(eventId);

    try {
      const signedEvent = await createSignedEvent(event, this.clientPrivkey);
      if (!isRequestStillActive()) {
        return await responsePromise;
      }

      const confirmedPrimary = this.getConfirmedConnectedRelays();
      const primaryTargets =
        allowDuringInitialization && confirmedPrimary.length === 0
          ? this.getSubscribedConnectedRelays()
          : confirmedPrimary;
      const primarySet = new Set(primaryTargets);
      const fallbackCandidates: string[] = [];
      if (!allowDuringInitialization) {
        for (const rawUrl of this.relays) {
          let canonical = rawUrl;
          try {
            canonical = this.pool.normalizeRelayUrl(rawUrl);
          } catch {
            continue;
          }
          if (
            !primarySet.has(canonical) &&
            !fallbackCandidates.includes(canonical)
          ) {
            fallbackCandidates.push(canonical);
          }
        }
      } else {
        // During init-only get_info, include already-connected subscribed relays
        // that are still awaiting EOSE (never re-dialing offline/hanging relays).
        for (const url of this.getSubscribedConnectedRelays()) {
          if (!primarySet.has(url) && !fallbackCandidates.includes(url)) {
            fallbackCandidates.push(url);
          }
        }
      }

      // Guard each publish target against losing its live connection/subscription
      // before send so pool.publish() cannot reconnect an unsubscribed relay.
      const publishToConfirmedTarget = async (
        targetUrl: string,
        requireConfirmed: boolean,
      ) => {
        if (!isRequestStillActive()) return null;
        if (
          requireConfirmed
            ? !this.isRelayConfirmedAndLive(targetUrl)
            : !this.hasLiveSubOnRelay(targetUrl)
        ) {
          return null;
        }
        const relay = this.pool.getRelay(targetUrl);
        if (!relay || relay.status !== RelayStatus.CONNECTED) {
          return null;
        }
        const targetAbort = new AbortController();
        const targetCombined = createCombinedAbortSignal([
          requestSignal,
          targetAbort.signal,
        ]);
        const onDrop = () => targetAbort.abort();
        const onClosed = () => {
          if (!this.hasLiveSubOnRelay(targetUrl)) {
            targetAbort.abort();
          }
        };
        const canListen = typeof relay.on === "function";
        const detachUnsubscribe = onRelayUnsubscribe(relay, onClosed);
        if (canListen) {
          relay.on(RelayEvent.Disconnect, onDrop);
          relay.on(RelayEvent.Closed, onClosed);
        }
        try {
          return await this.pool.publish([targetUrl], signedEvent, {
            signal: targetCombined.signal,
          });
        } finally {
          detachUnsubscribe();
          if (canListen) {
            relay.off(RelayEvent.Disconnect, onDrop);
            relay.off(RelayEvent.Closed, onClosed);
          }
          targetCombined.cleanup();
        }
      };

      // Recover and deliver to non-primary configured relays concurrently so a
      // read-only or ack-only primary relay cannot block delivery to a recovered
      // wallet relay, while cancelling immediately on response, timeout, or disconnect.
      const fallbackTasks = fallbackCandidates.map((candidate) =>
        (async () => {
          const recovered = await this.ensureConfirmedRecoverySubscription(
            candidate,
            requestGeneration,
            requestSignal,
            allowDuringInitialization,
          );
          if (!recovered || !isRequestStillActive()) {
            return null;
          }
          return publishToConfirmedTarget(candidate, true);
        })().catch(() => null),
      );

      const primaryReports =
        primaryTargets.length > 0 && isRequestStillActive()
          ? await Promise.all(
              primaryTargets.map((targetUrl) =>
                publishToConfirmedTarget(
                  targetUrl,
                  !allowDuringInitialization || confirmedPrimary.length > 0,
                ),
              ),
            )
          : [];

      if (primaryReports.some((r) => r?.ok)) {
        // Keep concurrent fallback delivery running in the background until
        // the response arrives, times out, or disconnects.
        return await responsePromise;
      }

      const fallbackReports =
        fallbackTasks.length > 0 ? await Promise.all(fallbackTasks) : [];

      if (!isRequestStillActive()) {
        return await responsePromise;
      }

      const allReports = [...primaryReports, ...fallbackReports].filter(
        (r): r is NonNullable<typeof r> => r !== null,
      );
      if (allReports.some((r) => r.ok)) {
        return await responsePromise;
      }

      const firstFailed = allReports
        .flatMap((r) => Array.from(r.failed.values()))
        .find(Boolean)?.message;
      const firstRejected = allReports
        .flatMap((r) => Array.from(r.rejected.values()))
        .find(Boolean);
      const failureDetail =
        firstFailed ??
        (firstRejected
          ? typeof firstRejected === "string"
            ? firstRejected
            : firstRejected.rawMessage
          : "No subscribed relay accepted the request");

      throw new NIP47ClientError(
        `Failed to publish request: ${failureDetail}`,
        NIP47ErrorCode.PUBLISH_FAILED,
      );
    } catch (error: unknown) {
      finishRequestControl();
      this.pendingRequests.delete(eventId);
      if (error instanceof NIP47ClientError) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Failed to publish request: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.PUBLISH_FAILED,
        { originalError: error },
      );
    }
  }

  /**
   * Get wallet info
   */
  public async getInfo(options?: {
    expiration?: number;
  }): Promise<GetInfoResponse["result"]> {
    return this.fetchInfo(options);
  }

  /** Fetch capabilities, optionally through the initialization-only request path. */
  private async fetchInfo(
    options?: { expiration?: number },
    allowDuringInitialization = false,
    initializationGeneration?: number,
  ): Promise<GetInfoResponse["result"]> {
    try {
      const request: GetInfoRequest = {
        method: NIP47Method.GET_INFO,
        params: {},
      };

      const response = await this.sendRequest(
        request,
        options?.expiration,
        allowDuringInitialization,
      );
      if (initializationGeneration !== undefined) {
        this.assertInitializationCurrent(initializationGeneration);
      }

      // Validate the full method-specific result before changing capabilities.
      if (response.result_type !== NIP47Method.GET_INFO) {
        throw new Error("Invalid get_info result type");
      }
      if (
        typeof response.result !== "object" ||
        response.result === null ||
        Array.isArray(response.result)
      ) {
        throw new Error("Invalid get_info result");
      }
      const info = response.result as GetInfoResponseResult;
      if (
        !Array.isArray(info.methods) ||
        !info.methods.every((method) => typeof method === "string")
      ) {
        throw new Error("Invalid get_info methods capability");
      }
      if (
        info.notifications !== undefined &&
        (!Array.isArray(info.notifications) ||
          !info.notifications.every(
            (notification) => typeof notification === "string",
          ))
      ) {
        throw new Error("Invalid get_info notifications capability");
      }
      if (
        info.encryption !== undefined &&
        (!Array.isArray(info.encryption) ||
          !info.encryption.every((scheme) => typeof scheme === "string"))
      ) {
        throw new Error("Invalid get_info encryption capability");
      }

      const nextMethods = info.methods;
      const nextNotifications =
        info.notifications ?? this.supportedNotifications;
      const nextEncryption = info.encryption
        ? info.encryption
            .map((s) => s as NIP47EncryptionScheme)
            .filter((s) => Object.values(NIP47EncryptionScheme).includes(s))
        : [NIP47EncryptionScheme.NIP04];

      // Commit the capability snapshot only after every field validates.
      this.supportedMethods = [...nextMethods];
      this.supportedNotifications = [...nextNotifications];
      this.supportedEncryption = nextEncryption;

      return response.result as GetInfoResponse["result"];
    } catch (error: unknown) {
      if (error instanceof NIP47ClientError) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Error getting wallet info: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.INTERNAL_ERROR,
        { originalError: error },
      );
    }
  }

  /**
   * Execute an operation with automatic retry for retriable errors
   * @param operation Function to execute
   * @param retryOptions Retry configuration
   * @returns Result of the operation
   */
  public async withRetry<T>(
    operation: () => Promise<T>,
    retryOptions: Partial<RetryOptions> = {},
  ): Promise<T> {
    const options: RetryOptions = {
      ...DEFAULT_RETRY_OPTIONS,
      ...retryOptions,
    };

    let lastError: NIP47ClientError | null = null;
    let currentDelay = options.initialDelay;

    for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
      try {
        // Wait before retrying (except on first attempt)
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, currentDelay));
          // Increase delay for next retry (with exponential backoff)
          currentDelay = Math.min(
            currentDelay * options.factor,
            options.maxDelay,
          );
        }

        return await operation();
      } catch (error: unknown) {
        // Only retry if it's a retriable error
        if (error instanceof NIP47ClientError && error.isRetriable()) {
          lastError = error;
          // Continue to next iteration for retry
        } else {
          // Non-retriable error, rethrow immediately
          throw error;
        }
      }
    }

    // If we've exhausted all retries
    if (lastError) {
      throw lastError;
    }

    // This should never happen, but TypeScript requires it
    throw new NIP47ClientError(
      "Retry operation failed for an unknown reason",
      NIP47ErrorCode.INTERNAL_ERROR,
    );
  }

  // Example use of retry with existing method
  /**
   * Get wallet balance with retry
   */
  public async getBalanceWithRetry(options?: {
    expiration?: number;
    retry?: Partial<RetryOptions>;
  }): Promise<number> {
    return this.withRetry(() => this.getBalance(options), options?.retry);
  }

  /**
   * Get wallet balance
   */
  public async getBalance(options?: { expiration?: number }): Promise<number> {
    const response = await this.sendRequest(
      {
        method: NIP47Method.GET_BALANCE,
        params: {},
      },
      options?.expiration,
    );
    return response.result as number;
  }

  /**
   * Pay a lightning invoice
   */
  public async payInvoice(
    invoice: string,
    amount?: number,
    maxfee?: number,
    options?: { expiration?: number },
  ): Promise<PayInvoiceResponse["result"]> {
    if (!invoice) {
      throw new NIP47ClientError(
        "Invoice is required",
        NIP47ErrorCode.INVALID_REQUEST,
      );
    }

    try {
      const request: PayInvoiceRequest = {
        method: NIP47Method.PAY_INVOICE,
        params: {
          invoice,
          amount,
          maxfee,
        },
      };

      const response = await this.sendRequest(request, options?.expiration);
      return response.result as PayInvoiceResponse["result"];
    } catch (error: unknown) {
      if (error instanceof NIP47ClientError) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Error paying invoice: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.PAYMENT_FAILED,
        { originalError: error },
      );
    }
  }

  /**
   * Make an invoice
   */
  public async makeInvoice(
    amount: number,
    description: string,
    descriptionHash?: string,
    expiry?: number,
    options?: { expiration?: number },
  ): Promise<MakeInvoiceResponse["result"]> {
    // Add parameter validation
    if (amount === null || amount === undefined) {
      throw new NIP47ClientError(
        "Amount is required",
        NIP47ErrorCode.INVALID_REQUEST,
      );
    }

    if (!description && !descriptionHash) {
      throw new NIP47ClientError(
        "Description or description hash is required",
        NIP47ErrorCode.INVALID_REQUEST,
      );
    }

    try {
      const request: MakeInvoiceRequest = {
        method: NIP47Method.MAKE_INVOICE,
        params: {
          amount,
          description,
          description_hash: descriptionHash,
          expiry,
        },
      };

      const response = await this.sendRequest(request, options?.expiration);
      return response.result as MakeInvoiceResponse["result"];
    } catch (error: unknown) {
      if (error instanceof NIP47ClientError) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Error creating invoice: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.INTERNAL_ERROR,
        { originalError: error },
      );
    }
  }

  /**
   * Look up invoice information by payment hash or invoice string
   *
   * @param params - Object containing either payment_hash, invoice, or both
   * @param params.payment_hash - The payment hash to look up
   * @param params.invoice - The invoice to look up
   * @param options - Optional request parameters
   * @param options.expiration - Request expiration time in seconds
   * @returns The invoice information
   *
   * @throws {NIP47ClientError} with code INVALID_REQUEST if neither payment_hash nor invoice is provided
   * @throws {NIP47ClientError} with code NOT_FOUND if the invoice or payment hash is not found in the wallet's database
   * @throws {NIP47ClientError} with code LOOKUP_INVOICE_FAILED for other errors
   */
  public async lookupInvoice(
    params: { payment_hash?: string; invoice?: string },
    options?: { expiration?: number },
  ): Promise<NIP47Transaction> {
    // Check that at least one required parameter is provided
    if (!params.payment_hash && !params.invoice) {
      throw new NIP47ClientError(
        "Payment hash or invoice is required",
        NIP47ErrorCode.INVALID_REQUEST,
      );
    }

    try {
      const request: LookupInvoiceRequest = {
        method: NIP47Method.LOOKUP_INVOICE,
        params: {
          payment_hash: params.payment_hash,
          invoice: params.invoice,
        },
      };

      const response = await this.sendRequest(request, options?.expiration);

      // If we get here, the request was successful
      return response.result as NIP47Transaction;
    } catch (error: unknown) {
      if (error instanceof NIP47ClientError) {
        // Check specifically for NOT_FOUND errors
        if (error.code === NIP47ErrorCode.NOT_FOUND) {
          // Properly propagate NOT_FOUND errors with a clear message
          const lookupType = params.payment_hash ? "payment_hash" : "invoice";
          const lookupValue = params.payment_hash || params.invoice;

          throw new NIP47ClientError(
            `Invoice not found: Could not find ${lookupType}: ${lookupValue} in the wallet's database`,
            NIP47ErrorCode.NOT_FOUND,
          );
        }

        // Pass through other existing NIP47ClientError instances
        throw error;
      }

      // For other errors, we wrap with a generic LOOKUP_INVOICE_FAILED error
      const err = error instanceof Error ? error : new Error(String(error));
      throw new NIP47ClientError(
        `Error looking up invoice: ${err.message || "Unknown error"}`,
        NIP47ErrorCode.LOOKUP_INVOICE_FAILED,
        { originalError: error },
      );
    }
  }

  /**
   * List transactions
   */
  public async listTransactions(
    params: {
      from?: number;
      until?: number;
      limit?: number;
      offset?: number;
      unpaid?: boolean;
      type?: TransactionType | string;
    } = {},
    options?: { expiration?: number },
  ): Promise<ListTransactionsResponseResult> {
    const response = await this.sendRequest(
      {
        method: NIP47Method.LIST_TRANSACTIONS,
        params,
      },
      options?.expiration,
    );

    // Ensure we return a standardized format with a transactions array
    const result = response.result;

    if (Array.isArray(result)) {
      return { transactions: result as NIP47Transaction[] };
    }

    return result as ListTransactionsResponseResult;
  }

  /**
   * Sign a message with the wallet's private key
   */
  public async signMessage(
    message: string,
    options?: { expiration?: number },
  ): Promise<SignMessageResponseResult> {
    const response = await this.sendRequest(
      {
        method: NIP47Method.SIGN_MESSAGE,
        params: {
          message,
        },
      },
      options?.expiration,
    );
    return response.result as SignMessageResponseResult;
  }
}
