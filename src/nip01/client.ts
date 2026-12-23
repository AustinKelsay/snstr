import {
  RelayPool,
  RemoveRelayResult,
  type FetchOptions,
  type PoolPublishOptions,
  type PoolStreamOptions,
  type PoolSubscribeOptions,
  type PublishReport,
  type SubscriptionHandle,
} from "./relayPool.js";
import type { Relay } from "./relay.js";
import { LocalKeySigner, type Signer } from "../signer/index.js";
import { createAuthEventTemplate } from "../nip42/index.js";
import {
  NostrKind,
  RelayEvent,
  type EventTemplate,
  type Filter,
  type NostrEvent,
  type ParsedOkReason,
  type ProfileMetadata,
  type PublishOptions,
  type PublishResponse,
} from "../types/nostr.js";
import type { RelayConnectionOptions } from "../types/protocol.js";
import type { DiagnosticLogger } from "../utils/logger.js";
import {
  createDefaultDiagnosticLogger,
  protectDiagnosticLogger,
} from "../utils/diagnostics.js";
import {
  checkRateLimit,
  SecurityValidationError,
  validateEventContent,
  validateTags,
  type RateLimitState,
} from "../utils/security-validator.js";
import { isValidPublicKeyPoint } from "../utils/key-validation.js";
import { getUnixTime } from "../utils/time.js";
import { createCombinedAbortSignal } from "../utils/timers.js";

export interface RateLimitConfig {
  /** Maximum number of operations allowed in `windowMs` */
  limit: number;
  /** Sliding window duration in milliseconds */
  windowMs: number;
}

export interface ClientRateLimits {
  subscribe?: RateLimitConfig;
  publish?: RateLimitConfig;
  fetch?: RateLimitConfig;
}

export interface NostrClientOptions {
  /** Initial relay URLs to register on this client */
  relays?: string[];
  /** First-class signer (LocalKeySigner, Nip07Signer, Nip46Signer, or custom) */
  signer?: Signer;
  /** Convenience shorthand that creates a LocalKeySigner automatically */
  privateKey?: string;
  /** Optional shared RelayPool instance (if omitted, client owns a dedicated pool) */
  pool?: RelayPool;
  /** Default options for relays created by this client */
  relayOptions?: RelayConnectionOptions;
  /** Optional instance-level WebSocket constructor */
  webSocket?: typeof WebSocket;
  /** Optional operation rate limits */
  rateLimits?: ClientRateLimits;
  /** Optional canonical diagnostic logger */
  logger?: DiagnosticLogger;
}

export interface ClientPublishOptions extends PoolPublishOptions {
  /** Override target relays for this publish call (defaults to client relays) */
  relays?: string[];
}

export interface ClientSubscribeOptions extends PoolSubscribeOptions {
  /** Override target relays for this subscription (defaults to client relays) */
  relays?: string[];
}

export interface ClientStreamOptions extends PoolStreamOptions {
  /** Override target relays for this stream (defaults to client relays) */
  relays?: string[];
}

export interface ClientFetchOptions extends FetchOptions {
  /** Override target relays for this fetch (defaults to client relays) */
  relays?: string[];
}

export type ClientConnectCallback = (relay: string) => void;
export type ClientErrorCallback = (relay: string, error: unknown) => void;
export type ClientNoticeCallback = (relay: string, notice: string) => void;
export type ClientOkCallback = (
  relay: string,
  eventId: string,
  success: boolean,
  details: ParsedOkReason,
) => void;
export type ClientClosedCallback = (
  relay: string,
  subscriptionId: string,
  message: string,
) => void;
export type ClientAuthCallback = (relay: string, challenge: string) => void;

export type ClientEventCallbackMap = {
  [RelayEvent.Connect]: ClientConnectCallback;
  [RelayEvent.Disconnect]: ClientConnectCallback;
  [RelayEvent.Error]: ClientErrorCallback;
  [RelayEvent.Notice]: ClientNoticeCallback;
  [RelayEvent.OK]: ClientOkCallback;
  [RelayEvent.Closed]: ClientClosedCallback;
  [RelayEvent.Auth]: ClientAuthCallback;
};

type BoundRelayListener = {
  relay: Relay;
  detach: () => void;
  persistent: boolean;
  tempRefs: number;
};

function isSignedEvent(input: NostrEvent | EventTemplate): input is NostrEvent {
  return (
    typeof (input as NostrEvent).id === "string" &&
    typeof (input as NostrEvent).sig === "string" &&
    typeof (input as NostrEvent).pubkey === "string"
  );
}

/**
 * Canonical high-level Nostr client for SNSTR 1.0.
 * Composes one `RelayPool` with an optional `Signer` (works read-only,
 * with local keys, NIP-07 browser extensions, or NIP-46 remote signers).
 */
export class NostrClient {
  public readonly pool: RelayPool;
  private readonly ownsPool: boolean;
  private readonly logger: DiagnosticLogger;
  private signer?: Signer;

  private readonly rateLimits?: ClientRateLimits;
  private readonly rateState: {
    subscribe: RateLimitState;
    publish: RateLimitState;
    fetch: RateLimitState;
  } = {
    subscribe: { count: 0, windowStart: Date.now(), blocked: false },
    publish: { count: 0, windowStart: Date.now(), blocked: false },
    fetch: { count: 0, windowStart: Date.now(), blocked: false },
  };

  private readonly listeners = new Map<
    RelayEvent,
    Set<(...args: never[]) => void>
  >();
  private readonly boundRelayListeners = new Map<string, BoundRelayListener>();
  private readonly clientRelays = new Set<string>();
  private readonly activeSubscriptions = new Set<SubscriptionHandle>();
  private closeController = new AbortController();

  constructor(options: NostrClientOptions = {}) {
    if (options.signer && options.privateKey) {
      throw new Error(
        "Provide either `signer` or `privateKey` to NostrClient, not both",
      );
    }

    this.logger = options.logger
      ? protectDiagnosticLogger(options.logger)
      : createDefaultDiagnosticLogger({ prefix: "NostrClient" });

    if (options.signer) {
      this.signer = options.signer;
    } else if (options.privateKey) {
      this.signer = new LocalKeySigner(options.privateKey);
    }

    this.rateLimits = options.rateLimits;

    if (options.pool) {
      this.pool = options.pool;
      this.ownsPool = false;
      if (options.relays === undefined) {
        for (const existingRelay of this.pool.getRelays()) {
          this.clientRelays.add(existingRelay.url);
          this.attachRelayForwarders(existingRelay);
        }
      }
    } else {
      this.pool = new RelayPool([], {
        relayOptions: options.relayOptions,
        webSocket: options.webSocket,
        logger: this.logger,
      });
      this.ownsPool = true;
    }
    for (const url of options.relays ?? []) {
      this.addRelay(url);
    }
  }

  public setSigner(signer: Signer | undefined): void {
    this.signer = signer;
  }

  public getSigner(): Signer | undefined {
    return this.signer;
  }

  public async getPublicKey(): Promise<string> {
    if (!this.signer) {
      throw new Error("No signer configured on NostrClient");
    }
    return this.signer.getPublicKey();
  }

  public addRelay(url: string, options?: RelayConnectionOptions): Relay {
    const relay = this.pool.addRelay(url, options);
    this.clientRelays.add(relay.url);
    this.attachRelayForwarders(relay);
    return relay;
  }

  public removeRelay(url: string): RemoveRelayResult {
    let canonical: string;
    try {
      canonical = this.pool.normalizeRelayUrl(url);
    } catch {
      return RemoveRelayResult.InvalidUrl;
    }
    const wasOwnedByClient = this.clientRelays.delete(canonical);
    const bound = this.boundRelayListeners.get(canonical);
    if (bound) {
      bound.persistent = false;
      if (bound.tempRefs === 0) {
        bound.detach();
        this.boundRelayListeners.delete(canonical);
      }
    }
    if (this.ownsPool) {
      return this.pool.removeRelay(canonical);
    }
    return wasOwnedByClient
      ? RemoveRelayResult.Removed
      : RemoveRelayResult.NotFound;
  }

  public getRelay(url: string): Relay | undefined {
    const relay = this.pool.getRelay(url);
    if (!relay) return undefined;
    return this.clientRelays.has(relay.url) ? relay : undefined;
  }

  public getRelays(): Relay[] {
    const result: Relay[] = [];
    for (const url of this.clientRelays) {
      const relay = this.pool.getRelay(url);
      if (relay) result.push(relay);
    }
    return result;
  }

  public getRelayUrls(): string[] {
    return Array.from(this.clientRelays);
  }

  public async connect(options?: {
    relays?: string[];
    signal?: AbortSignal;
  }): Promise<Map<string, boolean>> {
    const targetRelays = options?.relays ?? this.getRelayUrls();
    const combined = createCombinedAbortSignal([
      options?.signal,
      this.closeController.signal,
    ]);
    const detachTemp = this.prepareForwardersFor(targetRelays);
    try {
      return await this.pool.connect(targetRelays, { signal: combined.signal });
    } finally {
      combined.cleanup();
      detachTemp();
    }
  }

  public async close(): Promise<void> {
    this.closeController.abort();
    this.closeController = new AbortController();

    for (const handle of [...this.activeSubscriptions]) {
      handle.close();
    }
    this.activeSubscriptions.clear();

    for (const bound of this.boundRelayListeners.values()) {
      bound.detach();
    }
    this.boundRelayListeners.clear();
    if (this.ownsPool) {
      await this.pool.close();
    }
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  /**
   * Sign an EventTemplate using the configured Signer.
   */
  public async sign(template: EventTemplate): Promise<NostrEvent> {
    if (!this.signer) {
      throw new Error("Cannot sign event without a configured Signer");
    }
    return this.signer.signEvent({
      ...template,
      created_at: template.created_at ?? getUnixTime(),
      tags: template.tags ?? [],
    });
  }

  /**
   * Publish a signed NostrEvent or an unsigned EventTemplate (auto-signed via Signer).
   */
  public async publish(
    eventOrTemplate: NostrEvent | EventTemplate,
    options: ClientPublishOptions = {},
  ): Promise<PublishReport> {
    this.enforceRateLimit("publish");
    return this.publishInternal(eventOrTemplate, options);
  }

  private async publishInternal(
    eventOrTemplate: NostrEvent | EventTemplate,
    options: ClientPublishOptions = {},
  ): Promise<PublishReport> {
    const signedEvent = isSignedEvent(eventOrTemplate)
      ? eventOrTemplate
      : await this.sign(eventOrTemplate);

    const relays = options.relays ?? this.getRelayUrls();
    const detachTemp = this.prepareForwardersFor(relays);
    try {
      return await this.pool.publish(relays, signedEvent, options);
    } finally {
      detachTemp();
    }
  }

  /**
   * Create, sign, and publish a NIP-01 kind 1 text note.
   */
  public async publishTextNote(
    content: string,
    tags: string[][] = [],
    options: ClientPublishOptions = {},
  ): Promise<PublishReport> {
    const validatedContent = validateEventContent(content);
    const validatedTags = validateTags(tags);
    return this.publish(
      {
        kind: NostrKind.ShortNote,
        content: validatedContent,
        tags: validatedTags,
        created_at: getUnixTime(),
      },
      options,
    );
  }

  /**
   * Create, sign, and publish a NIP-01 kind 0 profile metadata event.
   */
  public async publishMetadata(
    metadata: ProfileMetadata,
    options: ClientPublishOptions = {},
  ): Promise<PublishReport> {
    const validatedContent = validateEventContent(JSON.stringify(metadata));
    return this.publish(
      {
        kind: NostrKind.Metadata,
        content: validatedContent,
        tags: [],
        created_at: getUnixTime(),
      },
      options,
    );
  }

  /**
   * Encrypt and publish a kind 4 NIP-04 direct message using `signer.nip04`.
   * For modern metadata-private messaging, use `snstr/nip17` (`createDirectMessage`).
   */
  public async publishDirectMessage(
    recipientPubkey: string,
    content: string,
    options: ClientPublishOptions & { tags?: string[][] } = {},
  ): Promise<PublishReport> {
    const signer = this.signer;
    if (!signer?.nip04) {
      throw new Error("Configured signer does not support NIP-04 encryption");
    }
    if (!isValidPublicKeyPoint(recipientPubkey)) {
      throw new SecurityValidationError(
        "Invalid recipient public key",
        "INVALID_PUBLIC_KEY",
        "recipientPubkey",
      );
    }
    const validatedContent = validateEventContent(content);
    const extraTags = options.tags ? validateTags(options.tags) : [];
    // Enforce publish rate limit before prompting signer/encryption
    this.enforceRateLimit("publish");
    const encrypted = await signer.nip04.encrypt(
      recipientPubkey,
      validatedContent,
    );
    const signedEvent = await signer.signEvent({
      kind: NostrKind.DirectMessage,
      content: encrypted,
      tags: [["p", recipientPubkey], ...extraTags],
      created_at: getUnixTime(),
    });
    return this.publishInternal(signedEvent, options);
  }

  /**
   * Authenticate with a specific relay using NIP-42 via the configured Signer.
   */
  public async authenticate(
    relayUrl: string,
    challenge: string,
    options: PublishOptions = {},
  ): Promise<PublishResponse> {
    const detachTemp = this.prepareForwardersFor([relayUrl]);
    try {
      const relay = this.pool.addRelay(relayUrl);
      const template = createAuthEventTemplate(challenge, relay.url);
      const signedAuth = await this.sign(template);
      return await relay.authenticate(signedAuth, options);
    } finally {
      detachTemp();
    }
  }

  public async subscribe(
    filters: Filter[],
    options: ClientSubscribeOptions,
  ): Promise<SubscriptionHandle> {
    this.enforceRateLimit("subscribe");
    const relays = options.relays ?? this.getRelayUrls();
    const closeSignal = this.closeController.signal;
    const combined = createCombinedAbortSignal([options.signal, closeSignal]);
    const detachTemp = this.prepareForwardersFor(relays);

    let handle: SubscriptionHandle;
    try {
      handle = await this.pool.subscribe(relays, filters, {
        ...options,
        signal: combined.signal,
      });
    } catch (error) {
      combined.cleanup();
      detachTemp();
      throw error;
    }

    if (closeSignal.aborted) {
      handle.close();
      combined.cleanup();
      detachTemp();
      return handle;
    }

    this.activeSubscriptions.add(handle);
    handle.closed.finally(() => {
      this.activeSubscriptions.delete(handle);
      combined.cleanup();
      detachTemp();
    });
    return handle;
  }

  public stream(
    filters: Filter[],
    options: ClientStreamOptions = {},
  ): AsyncIterable<NostrEvent> {
    this.enforceRateLimit("subscribe");
    const relays = options.relays ?? this.getRelayUrls();
    const closeSignal = this.closeController.signal;
    const outerSignal = options.signal;
    const pool = this.pool;
    const prepareForwardersFor = this.prepareForwardersFor.bind(this);

    return {
      async *[Symbol.asyncIterator](): AsyncGenerator<NostrEvent, void, void> {
        if (closeSignal.aborted || outerSignal?.aborted) {
          return;
        }
        const combined = createCombinedAbortSignal([outerSignal, closeSignal]);
        const detachTemp = prepareForwardersFor(relays);
        combined.signal.addEventListener("abort", detachTemp, { once: true });
        try {
          for await (const event of pool.stream(relays, filters, {
            ...options,
            signal: combined.signal,
          })) {
            yield event;
          }
        } finally {
          combined.signal.removeEventListener("abort", detachTemp);
          combined.cleanup();
          detachTemp();
        }
      },
    };
  }

  public async fetchMany(
    filters: Filter[],
    options: ClientFetchOptions = {},
  ): Promise<NostrEvent[]> {
    this.enforceRateLimit("fetch");
    const relays = options.relays ?? this.getRelayUrls();
    const combined = createCombinedAbortSignal([
      options.signal,
      this.closeController.signal,
    ]);
    const detachTemp = this.prepareForwardersFor(relays);
    try {
      return await this.pool.fetchMany(relays, filters, {
        ...options,
        signal: combined.signal,
      });
    } finally {
      combined.cleanup();
      detachTemp();
    }
  }

  public async fetchOne(
    filters: Filter[],
    options: ClientFetchOptions = {},
  ): Promise<NostrEvent | null> {
    this.enforceRateLimit("fetch");
    const relays = options.relays ?? this.getRelayUrls();
    const combined = createCombinedAbortSignal([
      options.signal,
      this.closeController.signal,
    ]);
    const detachTemp = this.prepareForwardersFor(relays);
    try {
      return await this.pool.fetchOne(relays, filters, {
        ...options,
        signal: combined.signal,
      });
    } finally {
      combined.cleanup();
      detachTemp();
    }
  }

  public on<E extends RelayEvent>(
    event: E,
    callback: ClientEventCallbackMap[E],
  ): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(callback as (...args: never[]) => void);
  }

  public off<E extends RelayEvent>(
    event: E,
    callback: ClientEventCallbackMap[E],
  ): void {
    this.listeners.get(event)?.delete(callback as (...args: never[]) => void);
  }

  private emit<E extends RelayEvent>(
    event: E,
    ...args: Parameters<ClientEventCallbackMap[E]>
  ): void {
    const callbacks = this.listeners.get(event);
    if (!callbacks) return;
    for (const cb of callbacks) {
      try {
        (cb as (...a: unknown[]) => void)(...args);
      } catch {
        // Isolate user callback errors
      }
    }
  }

  /**
   * Ensure client-owned relays have up-to-date persistent forwarders, and
   * reference-count a single shared temporary binding per override relay so
   * concurrent operations never duplicate events and `close()` detaches all.
   */
  private prepareForwardersFor(relays: string[]): () => void {
    const acquired: Array<{ url: string; entry: BoundRelayListener }> = [];
    const seen = new Set<string>();
    for (const url of relays) {
      try {
        const relay = this.pool.addRelay(url);
        if (seen.has(relay.url)) continue;
        seen.add(relay.url);

        if (this.clientRelays.has(relay.url)) {
          this.attachRelayForwarders(relay);
          continue;
        }

        let entry = this.boundRelayListeners.get(relay.url);
        if (entry && entry.relay !== relay) {
          entry.detach();
          this.boundRelayListeners.delete(relay.url);
          entry = undefined;
        }
        if (!entry) {
          entry = {
            relay,
            detach: this.bindRelayEvents(relay),
            persistent: false,
            tempRefs: 0,
          };
          this.boundRelayListeners.set(relay.url, entry);
        }
        entry.tempRefs += 1;
        acquired.push({ url: relay.url, entry });
      } catch {
        // Invalid URLs will be reported by RelayPool
      }
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const { url, entry } of acquired) {
        entry.tempRefs = Math.max(0, entry.tempRefs - 1);
        const current = this.boundRelayListeners.get(url);
        if (current === entry && !entry.persistent && entry.tempRefs === 0) {
          entry.detach();
          this.boundRelayListeners.delete(url);
        }
      }
      acquired.length = 0;
    };
  }

  private bindRelayEvents(relay: Relay): () => void {
    const onConnect = (url: string) => this.emit(RelayEvent.Connect, url);
    const onDisconnect = (url: string) => this.emit(RelayEvent.Disconnect, url);
    const onError = (url: string, err: unknown) =>
      this.emit(RelayEvent.Error, url, err);
    const onNotice = (url: string, notice: string) =>
      this.emit(RelayEvent.Notice, url, notice);
    const onOk = (eventId: string, success: boolean, details: ParsedOkReason) =>
      this.emit(RelayEvent.OK, relay.url, eventId, success, details);
    const onClosed = (subId: string, msg: string) =>
      this.emit(RelayEvent.Closed, relay.url, subId, msg);
    const onAuth = (challenge: string) =>
      this.emit(RelayEvent.Auth, relay.url, challenge);

    relay.on(RelayEvent.Connect, onConnect);
    relay.on(RelayEvent.Disconnect, onDisconnect);
    relay.on(RelayEvent.Error, onError);
    relay.on(RelayEvent.Notice, onNotice);
    relay.on(RelayEvent.OK, onOk);
    relay.on(RelayEvent.Closed, onClosed);
    relay.on(RelayEvent.Auth, onAuth);

    return () => {
      relay.off(RelayEvent.Connect, onConnect);
      relay.off(RelayEvent.Disconnect, onDisconnect);
      relay.off(RelayEvent.Error, onError);
      relay.off(RelayEvent.Notice, onNotice);
      relay.off(RelayEvent.OK, onOk);
      relay.off(RelayEvent.Closed, onClosed);
      relay.off(RelayEvent.Auth, onAuth);
    };
  }

  private attachRelayForwarders(relay: Relay): void {
    const existing = this.boundRelayListeners.get(relay.url);
    if (existing) {
      if (existing.relay === relay) {
        existing.persistent = true;
        return;
      }
      existing.detach();
      this.boundRelayListeners.delete(relay.url);
    }

    this.boundRelayListeners.set(relay.url, {
      relay,
      detach: this.bindRelayEvents(relay),
      persistent: true,
      tempRefs: 0,
    });
  }

  private enforceRateLimit(op: "subscribe" | "publish" | "fetch"): void {
    const config = this.rateLimits?.[op];
    if (!config) return;
    const result = checkRateLimit(
      this.rateState[op],
      config.limit,
      config.windowMs,
    );
    if (!result.allowed) {
      const waitSeconds = Math.ceil(result.retryAfter ?? 0);
      throw new SecurityValidationError(
        `${op} rate limit exceeded. Try again in ${waitSeconds} seconds.`,
        "RATE_LIMIT_EXCEEDED",
        op,
      );
    }
  }
}

/**
 * Convenience factory for creating a SNSTR 1.0 `NostrClient`.
 */
export function createClient(options: NostrClientOptions = {}): NostrClient {
  return new NostrClient(options);
}
