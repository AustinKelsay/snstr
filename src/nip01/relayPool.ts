import { Relay } from "./relay.js";
import {
  getRelayDisconnectGeneration,
  getSubscribeHooks,
  hasRelaySubscription,
  onRelayReplay,
  onRelayUnsubscribe,
} from "./relay-hooks.js";
import { RelayRegistry } from "./relayRegistry.js";
import {
  NostrEvent,
  Filter,
  ParsedOkReason,
  PublishOptions,
  PublishResponse,
  RelayEvent,
  RelayStatus,
} from "../types/nostr.js";
import { RelayConnectionOptions } from "../types/protocol.js";
import type { DiagnosticLogger } from "../utils/logger.js";
import {
  createDefaultDiagnosticLogger,
  diagnosticFailureType,
  protectDiagnosticLogger,
  safeRelayDiagnostic,
} from "../utils/diagnostics.js";
import {
  secureRandomHex,
  validateFilters,
} from "../utils/security-validator.js";
import { createCombinedAbortSignal, maybeUnref } from "../utils/timers.js";

/**
 * Result enum for removeRelay operations to provide clear diagnostics.
 */
export enum RemoveRelayResult {
  /** The relay was successfully removed */
  Removed = "removed",
  /** No relay was found with the given URL */
  NotFound = "not_found",
  /** The provided URL is invalid and cannot be normalized */
  InvalidUrl = "invalid_url",
}

export interface RelayPoolOptions {
  /** Default connection options applied to relays created by this pool */
  relayOptions?: RelayConnectionOptions;
  /** Optional instance-level WebSocket constructor */
  webSocket?: typeof WebSocket;
  /** Optional canonical diagnostic logger used by the pool and child Relays */
  logger?: DiagnosticLogger;
}

export interface PoolPublishOptions extends PublishOptions {
  /** Minimum number of relays that must accept the event for `report.ok` to be true (default: 1) */
  minSuccess?: number;
}

export interface PublishReport {
  /** The published Nostr Event */
  event: NostrEvent;
  /** True when `accepted.length >= minSuccess` */
  ok: boolean;
  /** Canonical URLs of relays that accepted the event */
  accepted: string[];
  /** Relays that explicitly rejected the event with an OK=false reason */
  rejected: Map<string, ParsedOkReason | string>;
  /** Relays that failed due to connection, timeout, or transport errors */
  failed: Map<string, Error>;
  /** Per-relay raw PublishResponse map */
  results: Map<string, PublishResponse>;
}

export interface PoolSubscribeOptions {
  /** Called for each matching validated event */
  onEvent: (event: NostrEvent, relay: string) => void;
  /** Called once all active relays signal EOSE (or `eoseTimeoutMs` elapses) */
  onEose?: () => void;
  /** Called when an individual relay explicitly signals EOSE for this subscription */
  onRelayEose?: (relay: string) => void;
  /** Called when this subscription is closed/removed on an individual relay (CLOSED, local unsubscribe, or disconnect) */
  onRelayClosed?: (relay: string) => void;
  /** Called when an individual relay fails to connect or subscribe */
  onError?: (relay: string, error: Error) => void;
  /** Maximum time in ms to wait for lagging relays before firing aggregated `onEose` */
  eoseTimeoutMs?: number;
  /** Optional grace window (ms) after the first relay confirms EOSE before resolving `subscribe()` while remaining relays continue connecting in the background */
  eoseGraceMs?: number;
  /** Deduplicate events across relays by `event.id` (default: true) */
  dedupe?: boolean;
  /** AbortSignal to close this subscription */
  signal?: AbortSignal;
}

export interface SubscriptionHandle {
  readonly id: string;
  readonly relays: string[];
  readonly closed: Promise<void>;
  close(): void;
  [Symbol.dispose](): void;
}

export interface PoolStreamOptions {
  /** AbortSignal to stop streaming and close the subscription */
  signal?: AbortSignal;
  /** Automatically close the stream once aggregated EOSE fires (default: false) */
  closeOnEose?: boolean;
  /** Maximum time in ms to wait for lagging relays before triggering EOSE */
  eoseTimeoutMs?: number;
  /** Deduplicate events across relays by `event.id` (default: true) */
  dedupe?: boolean;
  /** Bounded internal buffer size for slow consumers (default: 1000) */
  maxBufferSize?: number;
  /** Per-relay connection/subscription error observer */
  onError?: (relay: string, error: Error) => void;
}

export interface FetchOptions {
  /** Overall timeout in milliseconds (default: 10000) */
  timeout?: number;
  /** Maximum time to wait for lagging relays after opening subscriptions */
  eoseTimeoutMs?: number;
  /** AbortSignal to cancel the fetch */
  signal?: AbortSignal;
  /** Resolve replaceable and addressable events to their latest canonical winner (default: true) */
  resolveReplaceable?: boolean;
  /** Maximum number of events to return after deduplication and sorting */
  limit?: number;
  /** Per-relay connection/subscription error observer */
  onError?: (relay: string, error: Error) => void;
}

function compareEventsNip01(a: NostrEvent, b: NostrEvent): number {
  if (b.created_at !== a.created_at) {
    return b.created_at - a.created_at;
  }
  return a.id.localeCompare(b.id);
}

function isReplaceableKind(kind: number): boolean {
  return kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000);
}

function isAddressableKind(kind: number): boolean {
  return kind >= 30000 && kind < 40000;
}

function getDTagValue(event: NostrEvent): string {
  const dTag = event.tags.find((tag) => tag[0] === "d");
  return dTag?.[1] ?? "";
}

function dedupeAndSortEvents(
  events: NostrEvent[],
  resolveReplaceable: boolean,
  limit?: number,
): NostrEvent[] {
  const byId = new Map<string, NostrEvent>();
  for (const event of events) {
    if (!byId.has(event.id)) {
      byId.set(event.id, event);
    }
  }

  let list = Array.from(byId.values());

  if (resolveReplaceable) {
    const regular: NostrEvent[] = [];
    const replaceable = new Map<string, NostrEvent>();
    const addressable = new Map<string, NostrEvent>();

    for (const event of list) {
      if (isReplaceableKind(event.kind)) {
        const key = `${event.pubkey}:${event.kind}`;
        const existing = replaceable.get(key);
        if (!existing || compareEventsNip01(event, existing) < 0) {
          replaceable.set(key, event);
        }
      } else if (isAddressableKind(event.kind)) {
        const key = `${event.kind}:${event.pubkey}:${getDTagValue(event)}`;
        const existing = addressable.get(key);
        if (!existing || compareEventsNip01(event, existing) < 0) {
          addressable.set(key, event);
        }
      } else {
        regular.push(event);
      }
    }

    list = [...regular, ...replaceable.values(), ...addressable.values()];
  }

  list.sort(compareEventsNip01);

  if (limit !== undefined && limit >= 0) {
    return list.slice(0, limit);
  }
  return list;
}

/**
 * Canonical multi-relay coordinator for SNSTR 1.0.
 * Owns relay identity via `RelayRegistry`, multiplexing, deduplication,
 * resilient partial failure handling, and deterministic event queries.
 */
export class RelayPool {
  private readonly registry: RelayRegistry;
  private readonly relayOptions: RelayConnectionOptions;
  private readonly logger: DiagnosticLogger;
  private readonly activeSubscriptions = new Set<SubscriptionHandle>();

  constructor(relayUrls: string[] = [], options: RelayPoolOptions = {}) {
    this.logger = options.logger
      ? protectDiagnosticLogger(options.logger)
      : createDefaultDiagnosticLogger({ prefix: "RelayPool" });

    const relayLogger =
      options.relayOptions?.logger ?? options.logger ?? this.logger;

    this.relayOptions = {
      ...(options.relayOptions ?? {}),
      webSocket: options.webSocket ?? options.relayOptions?.webSocket,
      logger: relayLogger,
    };

    this.registry = new RelayRegistry(this.relayOptions);

    for (const url of relayUrls) {
      try {
        this.addRelay(url);
      } catch (error) {
        this.logger.warn("Failed to add relay during pool construction", {
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(url),
        });
      }
    }
  }

  /**
   * Default connection timeout (ms) applied to relays managed by this pool.
   */
  public getConnectionTimeout(): number {
    return this.relayOptions.connectionTimeout ?? 10000;
  }

  /**
   * Normalize and validate a relay URL using canonical pool rules.
   */
  public normalizeRelayUrl(url: string): string {
    return this.registry.canonicalUrl(url);
  }

  /**
   * Add a relay to the pool or update an existing relay's mutable options.
   */
  public addRelay(url: string, options?: RelayConnectionOptions): Relay {
    const canonical = this.registry.canonicalUrl(url);
    const existing = this.registry.lookup(canonical);

    if (!existing) {
      const mergedOptions: RelayConnectionOptions = options
        ? {
            ...this.relayOptions,
            ...options,
            webSocket: options.webSocket ?? this.relayOptions.webSocket,
            logger: options.logger ?? this.relayOptions.logger,
          }
        : this.relayOptions;
      const relay = new Relay(canonical, mergedOptions);
      this.registry.set(canonical, relay);
      return relay;
    }

    if (options) {
      if (options.logger !== undefined) existing.setLogger(options.logger);
      if (options.connectionTimeout !== undefined) {
        existing.setConnectionTimeout(options.connectionTimeout);
      }
      if (options.autoReconnect !== undefined) {
        existing.setAutoReconnect(options.autoReconnect);
      }
      if (options.maxReconnectAttempts !== undefined) {
        existing.setMaxReconnectAttempts(options.maxReconnectAttempts);
      }
      if (options.maxReconnectDelay !== undefined) {
        existing.setMaxReconnectDelay(options.maxReconnectDelay);
      }
    }

    return existing;
  }

  public removeRelay(url: string): RemoveRelayResult {
    let canonical: string;
    try {
      canonical = this.registry.canonicalUrl(url);
    } catch (error) {
      this.logger.warn("Invalid relay URL", {
        failureType: diagnosticFailureType(error),
        relay: safeRelayDiagnostic(url),
      });
      return RemoveRelayResult.InvalidUrl;
    }

    if (!this.registry.has(canonical)) {
      return RemoveRelayResult.NotFound;
    }

    this.registry.delete(canonical);
    return RemoveRelayResult.Removed;
  }

  public getRelay(url: string): Relay | undefined {
    return this.registry.lookup(url);
  }

  public getRelays(): Relay[] {
    return Array.from(this.registry.values());
  }

  public getRelayUrls(): string[] {
    return Array.from(this.registry.entries(), ([url]) => url);
  }

  public async ensureRelay(
    url: string,
    options?: { signal?: AbortSignal },
  ): Promise<Relay> {
    const relay = this.addRelay(url);
    const connected = await relay.connect(options);
    if (!connected) {
      throw new Error(
        options?.signal?.aborted
          ? `Connection aborted for relay ${relay.url}`
          : `Failed to connect to relay ${relay.url}`,
      );
    }
    return relay;
  }

  /**
   * Connect to specified relays (or all registered relays if omitted).
   */
  public async connect(
    relayUrls?: string[],
    options?: { signal?: AbortSignal },
  ): Promise<Map<string, boolean>> {
    const results = new Map<string, boolean>();
    const targets = this.resolveTargetRelays(relayUrls, (url) => {
      results.set(url, false);
    });

    await Promise.all(
      targets.map(async (url) => {
        try {
          const relay = this.addRelay(url);
          const connected = await relay.connect(options);
          results.set(relay.url, connected);
        } catch {
          results.set(url, false);
        }
      }),
    );

    return results;
  }

  /**
   * Close specified relay connections, or all relays in the pool if omitted.
   */
  public async close(relayUrls?: string[]): Promise<void> {
    if (relayUrls) {
      for (const url of relayUrls) {
        try {
          const relay = this.registry.lookup(url);
          if (relay) relay.disconnect();
        } catch (error) {
          this.logger.warn("Failed to close relay", {
            failureType: diagnosticFailureType(error),
            relay: safeRelayDiagnostic(url),
          });
        }
      }
    } else {
      for (const handle of [...this.activeSubscriptions]) {
        handle.close();
      }
      this.activeSubscriptions.clear();
      for (const relay of this.registry.values()) {
        relay.disconnect();
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  /**
   * Publish an already-signed Nostr Event to one or more relays and return a structured PublishReport.
   */
  public async publish(
    relays: string[],
    event: NostrEvent,
    options: PoolPublishOptions = {},
  ): Promise<PublishReport> {
    const minSuccess = options.minSuccess ?? 1;
    const accepted: string[] = [];
    const rejected = new Map<string, ParsedOkReason | string>();
    const failed = new Map<string, Error>();
    const results = new Map<string, PublishResponse>();

    const targets = this.dedupeRelayUrls(relays, (url, err) => {
      failed.set(url, err);
    });

    await Promise.all(
      targets.map(async (url) => {
        let connectTimeoutId: ReturnType<typeof setTimeout> | null = null;
        let connectController: AbortController | null = null;
        const onOuterAbort = () => connectController?.abort();

        try {
          if (options.signal?.aborted) {
            const response: PublishResponse = {
              success: false,
              reason: "aborted",
              relay: url,
            };
            results.set(url, response);
            failed.set(url, new Error("aborted"));
            return;
          }

          let connectSignal = options.signal;
          if (options.timeout && options.timeout > 0) {
            connectController = new AbortController();
            if (options.signal) {
              if (options.signal.aborted) {
                connectController.abort();
              } else {
                options.signal.addEventListener("abort", onOuterAbort, {
                  once: true,
                });
              }
            }
            connectTimeoutId = setTimeout(
              () => connectController?.abort(),
              options.timeout,
            );
            maybeUnref(connectTimeoutId);
            connectSignal = connectController.signal;
          }

          const preRelay = this.registry.lookup(url);
          const preDisconnectGen = preRelay
            ? getRelayDisconnectGeneration(preRelay)
            : 0;
          const relay = await this.ensureRelay(url, { signal: connectSignal });
          if (options.signal?.aborted) {
            const response: PublishResponse = {
              success: false,
              reason: "aborted",
              relay: relay.url,
            };
            results.set(relay.url, response);
            failed.set(relay.url, new Error("aborted"));
            return;
          }
          const postDisconnectGen = getRelayDisconnectGeneration(relay);
          const closedDuringAwait =
            this.registry.lookup(relay.url) !== relay ||
            relay.status !== RelayStatus.CONNECTED ||
            (preRelay !== undefined && relay !== preRelay) ||
            (postDisconnectGen !== undefined &&
              preDisconnectGen !== undefined &&
              postDisconnectGen !== preDisconnectGen);
          if (closedDuringAwait) {
            const response: PublishResponse = {
              success: false,
              reason: "not_connected",
              relay: relay.url,
            };
            results.set(relay.url, response);
            failed.set(relay.url, new Error("not_connected"));
            return;
          }
          const response = await relay.publish(event, options);
          results.set(relay.url, response);

          if (response.success) {
            accepted.push(relay.url);
          } else if (response.parsedReason) {
            rejected.set(relay.url, response.parsedReason);
          } else {
            const reason = response.reason ?? "publish_failed";
            if (
              reason === "timeout" ||
              reason === "disconnected" ||
              reason === "aborted" ||
              reason === "not_connected" ||
              reason.startsWith("connection_") ||
              reason.startsWith("error:")
            ) {
              failed.set(relay.url, new Error(reason));
            } else {
              rejected.set(relay.url, reason);
            }
          }
        } catch (error) {
          if (options.signal?.aborted) {
            failed.set(url, new Error("aborted"));
            results.set(url, {
              success: false,
              reason: "aborted",
              relay: url,
            });
            return;
          }
          const err = error instanceof Error ? error : new Error(String(error));
          failed.set(url, err);
          results.set(url, {
            success: false,
            reason: err.message,
            relay: url,
          });
        } finally {
          if (connectTimeoutId) clearTimeout(connectTimeoutId);
          if (options.signal) {
            options.signal.removeEventListener("abort", onOuterAbort);
          }
        }
      }),
    );

    const ok = targets.length > 0 && accepted.length >= minSuccess;
    return {
      event,
      ok,
      accepted,
      rejected,
      failed,
      results,
    };
  }

  /**
   * Subscribe across multiple relays with deduplication, partial-failure resilience,
   * optional EOSE timeout, and AbortSignal cancellation.
   */
  public async subscribe(
    relays: string[],
    filters: Filter[],
    options: PoolSubscribeOptions,
  ): Promise<SubscriptionHandle> {
    validateFilters(filters);

    const handleId = secureRandomHex(16);
    const dedupe = options.dedupe ?? true;
    const seenEventIds = dedupe ? new Set<string>() : null;
    const activeSubs: Array<{ relay: Relay; subId: string }> = [];

    let isClosed = false;
    let eoseFired = false;
    let eoseTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const relayDetachCallbacks = new Set<() => void>();
    const connectController = new AbortController();
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    let resolveEose!: () => void;
    const eoseDone = new Promise<void>((resolve) => {
      resolveEose = resolve;
    });
    let resolveGrace!: () => void;
    const graceDone = new Promise<void>((resolve) => {
      resolveGrace = resolve;
    });

    const fireEoseOnce = () => {
      if (isClosed || eoseFired) return;
      eoseFired = true;
      if (eoseTimer) {
        clearTimeout(eoseTimer);
        eoseTimer = null;
      }
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      resolveGrace();
      resolveEose();
      if (!options.onEose) return;
      try {
        options.onEose();
      } catch (error) {
        this.logger.warn("RelayPool EOSE callback failed", {
          failureType: diagnosticFailureType(error),
        });
      }
    };

    const reportError = (relayUrl: string, error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn("RelayPool relay operation failed", {
        failureType: diagnosticFailureType(err),
        relay: safeRelayDiagnostic(relayUrl),
      });
      if (options.onError) {
        try {
          options.onError(relayUrl, err);
        } catch {
          // Never allow observer errors to disrupt subscription lifecycle
        }
      }
    };

    const close = () => {
      if (isClosed) return;
      isClosed = true;
      this.activeSubscriptions.delete(handle);

      if (eoseTimer) {
        clearTimeout(eoseTimer);
        eoseTimer = null;
      }
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      resolveGrace();

      if (options.signal) {
        options.signal.removeEventListener("abort", close);
      }

      connectController.abort();

      for (const detach of [...relayDetachCallbacks]) {
        detach();
      }
      relayDetachCallbacks.clear();

      for (const { relay, subId } of activeSubs) {
        try {
          relay.unsubscribe(subId);
        } catch (error) {
          this.logger.warn("RelayPool unsubscribe failed", {
            failureType: diagnosticFailureType(error),
            relay: safeRelayDiagnostic(relay.url),
          });
        }
      }
      activeSubs.length = 0;
      seenEventIds?.clear();
      resolveEose();
      resolveClosed();
    };

    const handle: SubscriptionHandle = {
      id: handleId,
      get relays() {
        return activeSubs
          .filter((s) => hasRelaySubscription(s.relay, s.subId))
          .map((s) => s.relay.url);
      },
      closed,
      close,
      [Symbol.dispose]: close,
    };

    if (options.signal) {
      if (options.signal.aborted) {
        close();
        return handle;
      }
      options.signal.addEventListener("abort", close, { once: true });
    }

    this.activeSubscriptions.add(handle);

    const targets = this.dedupeRelayUrls(relays, reportError);
    const pendingInitialRelays = new Set<string>(targets);

    const checkEoseComplete = () => {
      if (isClosed || eoseFired) return;
      if (pendingInitialRelays.size === 0) {
        fireEoseOnce();
      }
    };

    const markRelaySettled = (relayUrl: string) => {
      if (isClosed || eoseFired || !pendingInitialRelays.has(relayUrl)) return;
      pendingInitialRelays.delete(relayUrl);
      checkEoseComplete();
    };

    const handleEvent = (event: NostrEvent, relayUrl: string) => {
      if (isClosed) return;
      if (seenEventIds) {
        if (seenEventIds.has(event.id)) return;
        seenEventIds.add(event.id);
      }
      try {
        options.onEvent(event, relayUrl);
      } catch (error) {
        this.logger.warn("RelayPool event callback failed", {
          eventId: event.id,
          eventKind: event.kind,
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(relayUrl),
        });
      }
    };

    if (pendingInitialRelays.size === 0) {
      fireEoseOnce();
      return handle;
    }

    const startEoseTimerOnce = () => {
      if (
        isClosed ||
        eoseFired ||
        eoseTimer !== null ||
        !options.eoseTimeoutMs ||
        options.eoseTimeoutMs <= 0
      ) {
        return;
      }
      eoseTimer = setTimeout(() => {
        fireEoseOnce();
      }, options.eoseTimeoutMs);
      maybeUnref(eoseTimer);
    };

    const subscribeHooks = getSubscribeHooks(options);
    const pendingLateRelays = new Set<string>();
    const attachLateConnect = (url: string) => {
      if (
        isClosed ||
        subscribeHooks?.skipLateConnect ||
        pendingLateRelays.has(url)
      ) {
        return;
      }
      // Only attach to an existing registered relay (never re-add a removed relay)
      const relay = this.registry.lookup(url);
      if (!relay) return;
      if (relay.status === RelayStatus.CONNECTED) {
        if (!activeSubs.some((s) => s.relay === relay)) {
          subscribeOne(relay);
        }
        return;
      }
      pendingLateRelays.add(relay.url);
      const detachLate = () => {
        relay.off(RelayEvent.Connect, onLateConnect);
        pendingLateRelays.delete(relay.url);
        relayDetachCallbacks.delete(detachLate);
      };
      const onLateConnect = () => {
        detachLate();
        if (isClosed || this.registry.lookup(relay.url) !== relay) return;
        if (relay.status !== RelayStatus.CONNECTED) return;
        if (activeSubs.some((s) => s.relay === relay)) return;
        subscribeOne(relay);
      };
      relay.on(RelayEvent.Connect, onLateConnect);
      relayDetachCallbacks.add(detachLate);
    };

    const notifyRelayClosed = (relayUrl: string) => {
      if (isClosed) return;
      try {
        options.onRelayClosed?.(relayUrl);
      } catch (error) {
        this.logger.warn("RelayPool onRelayClosed callback failed", {
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(relayUrl),
        });
      }
    };

    const subscribeOne = (relay: Relay) => {
      if (isClosed) return;
      if (relay.status !== RelayStatus.CONNECTED) {
        pendingInitialRelays.delete(relay.url);
        reportError(
          relay.url,
          new Error("Relay disconnected before subscribe"),
        );
        attachLateConnect(relay.url);
        checkEoseComplete();
        return;
      }
      try {
        try {
          subscribeHooks?.onRelayDispatched?.(relay.url);
        } catch {
          // Isolate internal dispatch hook failures
        }
        const subId = relay.subscribe(
          filters,
          (event) => handleEvent(event, relay.url),
          () => {
            if (!isClosed) {
              try {
                options.onRelayEose?.(relay.url);
              } catch (error) {
                this.logger.warn("RelayPool onRelayEose callback failed", {
                  failureType: diagnosticFailureType(error),
                  relay: safeRelayDiagnostic(relay.url),
                });
              }
              if (
                !eoseFired &&
                graceTimer === null &&
                options.eoseGraceMs &&
                options.eoseGraceMs > 0
              ) {
                graceTimer = setTimeout(() => {
                  graceTimer = null;
                  resolveGrace();
                }, options.eoseGraceMs);
                maybeUnref(graceTimer);
              }
            }
            markRelaySettled(relay.url);
          },
        );
        // Handle synchronous close() triggered from an immediate onEvent/onEose callback
        if (isClosed) {
          try {
            relay.unsubscribe(subId);
          } catch {
            // Ignore unsubscribe errors during synchronous teardown
          }
          return;
        }
        startEoseTimerOnce();
        // Handle relays that emit CLOSED synchronously during REQ send()
        if (!hasRelaySubscription(relay, subId)) {
          notifyRelayClosed(relay.url);
          markRelaySettled(relay.url);
          return;
        }
        const entry = { relay, subId };
        activeSubs.push(entry);

        let legDetached = false;
        const detachLeg = () => {
          if (legDetached) return;
          legDetached = true;
          relay.off(RelayEvent.Closed, onClosed);
          relay.off(RelayEvent.Disconnect, onDisconnect);
          detachUnsubscribe();
          detachReplay();
          relayDetachCallbacks.delete(detachLeg);
        };
        const onClosed = (closedSubId: string) => {
          if (legDetached) return;
          if (closedSubId === subId) {
            const idx = activeSubs.indexOf(entry);
            if (idx !== -1) activeSubs.splice(idx, 1);
            detachLeg();
            notifyRelayClosed(relay.url);
            markRelaySettled(relay.url);
          }
        };
        const onDisconnect = () => {
          if (legDetached) return;
          if (!hasRelaySubscription(relay, subId)) {
            onClosed(subId);
            return;
          }
          markRelaySettled(relay.url);
        };
        const onReplayed = () => {
          if (!isClosed && !legDetached) {
            try {
              subscribeHooks?.onRelayReplayed?.(relay.url);
            } catch {
              // Isolate internal replay hook failures
            }
          }
        };
        const detachUnsubscribe = onRelayUnsubscribe(relay, onClosed, subId);
        const detachReplay = onRelayReplay(relay, onReplayed, subId);
        relay.on(RelayEvent.Closed, onClosed);
        relay.on(RelayEvent.Disconnect, onDisconnect);
        relayDetachCallbacks.add(detachLeg);
      } catch (error) {
        pendingInitialRelays.delete(relay.url);
        reportError(relay.url, error);
        checkEoseComplete();
      }
    };

    // Connect and subscribe each relay independently so a hanging relay
    // never delays REQ dispatch on healthy relays.
    const connectTasks = targets.map(async (url) => {
      try {
        const existing = this.registry.lookup(url);
        if (existing && existing.status === RelayStatus.CONNECTED) {
          subscribeOne(existing);
          return;
        }
        const relay = await this.ensureRelay(url, {
          signal: connectController.signal,
        });
        subscribeOne(relay);
      } catch (error) {
        if (!isClosed) {
          pendingInitialRelays.delete(url);
          reportError(url, error);
          attachLateConnect(url);
          checkEoseComplete();
        }
      }
    });

    const allAttempted = Promise.all(connectTasks).then(() => undefined);
    const waitPromises: Array<Promise<void>> = [allAttempted, closed];
    if (options.eoseTimeoutMs && options.eoseTimeoutMs > 0) {
      waitPromises.push(eoseDone);
    }
    if (options.eoseGraceMs && options.eoseGraceMs > 0) {
      waitPromises.push(graceDone);
    }
    await Promise.race(waitPromises);

    return handle;
  }

  /**
   * Ergonomic AsyncIterable stream over a multi-relay subscription.
   */
  public stream(
    relays: string[],
    filters: Filter[],
    options: PoolStreamOptions = {},
  ): AsyncIterable<NostrEvent> {
    const subscribe = this.subscribe.bind(this);
    const maxBufferSize = options.maxBufferSize ?? 1000;

    return {
      async *[Symbol.asyncIterator](): AsyncGenerator<NostrEvent, void, void> {
        validateFilters(filters);

        const queue: NostrEvent[] = [];
        let wake: (() => void) | null = null;
        let done = false;
        let subscribeError: unknown = null;
        let hasSubscribeError = false;
        const handleRef: { current: SubscriptionHandle | null } = {
          current: null,
        };
        const streamController = new AbortController();
        const combined = createCombinedAbortSignal([
          options.signal,
          streamController.signal,
        ]);

        const notify = () => {
          if (wake) {
            const resolve = wake;
            wake = null;
            resolve();
          }
        };

        const onCombinedAbort = () => {
          done = true;
          notify();
        };
        if (combined.signal.aborted) {
          done = true;
        } else {
          combined.signal.addEventListener("abort", onCombinedAbort, {
            once: true,
          });
        }

        // Start subscription asynchronously so events from healthy relays yield
        // immediately even while slower/hanging relays are still connecting.
        if (!done) {
          subscribe(relays, filters, {
            dedupe: options.dedupe ?? true,
            eoseTimeoutMs: options.eoseTimeoutMs,
            signal: combined.signal,
            onError: options.onError,
            onEvent: (event) => {
              if (done) return;
              if (queue.length >= maxBufferSize) {
                queue.shift();
              }
              queue.push(event);
              notify();
            },
            onEose: () => {
              if (options.closeOnEose) {
                done = true;
                notify();
              }
            },
          })
            .then((sub) => {
              if (done) {
                sub.close();
                return;
              }
              handleRef.current = sub;
              sub.closed.then(() => {
                done = true;
                notify();
              });
            })
            .catch((error) => {
              subscribeError = error;
              hasSubscribeError = true;
              done = true;
              notify();
            });
        }

        try {
          while (true) {
            if (queue.length > 0) {
              yield queue.shift()!;
              continue;
            }
            if (hasSubscribeError) {
              throw subscribeError;
            }
            if (done) break;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        } finally {
          done = true;
          combined.signal.removeEventListener("abort", onCombinedAbort);
          streamController.abort();
          combined.cleanup();
          handleRef.current?.close();
        }
      },
    };
  }

  /**
   * Fetch events matching filters across relays, resolving on aggregated EOSE,
   * timeout, or abort, with deduplication, replaceable resolution, and NIP-01 sorting.
   */
  public async fetchMany(
    relays: string[],
    filters: Filter[],
    options: FetchOptions = {},
  ): Promise<NostrEvent[]> {
    validateFilters(filters);

    if (options.signal?.aborted) {
      return [];
    }

    const timeout = options.timeout ?? 10000;
    const eoseTimeoutMs = options.eoseTimeoutMs ?? timeout;
    const resolveReplaceable = options.resolveReplaceable ?? true;
    const collected: NostrEvent[] = [];

    return new Promise<NostrEvent[]>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let handle: SubscriptionHandle | null = null;
      const fetchController = new AbortController();

      const finish = () => {
        if (settled) return;
        settled = true;

        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        options.signal?.removeEventListener("abort", finish);
        fetchController.abort();
        handle?.close();
        handle = null;

        resolve(
          dedupeAndSortEvents(collected, resolveReplaceable, options.limit),
        );
      };

      if (options.signal) {
        if (options.signal.aborted) {
          finish();
          return;
        }
        options.signal.addEventListener("abort", finish, { once: true });
      }

      if (timeout > 0) {
        timer = setTimeout(finish, timeout);
        maybeUnref(timer);
      }

      this.subscribe(relays, filters, {
        dedupe: true,
        eoseTimeoutMs,
        signal: fetchController.signal,
        onError: options.onError,
        onEvent: (event) => {
          if (!settled) {
            collected.push(event);
          }
        },
        onEose: () => {
          finish();
        },
      })
        .then((sub) => {
          if (settled) {
            sub.close();
          } else {
            handle = sub;
            sub.closed.then(() => {
              finish();
            });
          }
        })
        .catch(() => {
          finish();
        });
    });
  }

  /**
   * Fetch the single latest matching event across relays.
   */
  public async fetchOne(
    relays: string[],
    filters: Filter[],
    options: FetchOptions = {},
  ): Promise<NostrEvent | null> {
    const events = await this.fetchMany(relays, filters, {
      ...options,
      limit: 1,
    });
    return events[0] ?? null;
  }

  private resolveTargetRelays(
    relayUrls?: string[],
    onInvalid?: (url: string, error: Error) => void,
  ): string[] {
    if (relayUrls !== undefined) {
      return this.dedupeRelayUrls(relayUrls, onInvalid);
    }
    return this.getRelayUrls();
  }

  private dedupeRelayUrls(
    relayUrls: string[],
    onInvalid?: (url: string, error: Error) => void,
  ): string[] {
    const unique = new Set<string>();
    for (const raw of relayUrls) {
      try {
        unique.add(this.registry.canonicalUrl(raw));
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        onInvalid?.(raw, err);
      }
    }
    return Array.from(unique);
  }
}
