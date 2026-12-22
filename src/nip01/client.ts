import {
  RelayPool,
  type FetchOptions,
  type PoolPublishOptions,
  type PoolStreamOptions,
  type PoolSubscribeOptions,
  type PublishReport,
  type RemoveRelayResult,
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
};

function isSignedEvent(
  input: NostrEvent | EventTemplate,
): input is NostrEvent {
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
      for (const existingRelay of this.pool.getRelays()) {
        this.attachRelayForwarders(existingRelay);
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
    this.attachRelayForwarders(relay);
    return relay;
  }

  public removeRelay(url: string): RemoveRelayResult {
    const relay = this.pool.getRelay(url);
    if (relay) {
      const bound = this.boundRelayListeners.get(relay.url);
      if (bound) {
        bound.detach();
        this.boundRelayListeners.delete(relay.url);
      }
    }
    return this.pool.removeRelay(url);
  }

  public getRelay(url: string): Relay | undefined {
    return this.pool.getRelay(url);
  }

  public getRelays(): Relay[] {
    return this.pool.getRelays();
  }

  public getRelayUrls(): string[] {
    return this.pool.getRelayUrls();
  }

  public async connect(options?: {
    relays?: string[];
    signal?: AbortSignal;
  }): Promise<Map<string, boolean>> {
    const targetRelays = options?.relays ?? this.getRelayUrls();
    for (const url of targetRelays) {
      const relay = this.pool.addRelay(url);
      this.attachRelayForwarders(relay);
    }
    return this.pool.connect(targetRelays, { signal: options?.signal });
  }

  public async close(): Promise<void> {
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

    const signedEvent = isSignedEvent(eventOrTemplate)
      ? eventOrTemplate
      : await this.sign(eventOrTemplate);

    const relays = options.relays ?? this.getRelayUrls();
    return this.pool.publish(relays, signedEvent, options);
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
    if (!this.signer?.nip04) {
      throw new Error(
        "Configured signer does not support NIP-04 encryption",
      );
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
    const encrypted = await this.signer.nip04.encrypt(
      recipientPubkey,
      validatedContent,
    );
    return this.publish(
      {
        kind: NostrKind.DirectMessage,
        content: encrypted,
        tags: [["p", recipientPubkey], ...extraTags],
        created_at: getUnixTime(),
      },
      options,
    );
  }

  /**
   * Authenticate with a specific relay using NIP-42 via the configured Signer.
   */
  public async authenticate(
    relayUrl: string,
    challenge: string,
    options: PublishOptions = {},
  ): Promise<PublishResponse> {
    const relay = this.addRelay(relayUrl);
    const template = createAuthEventTemplate(challenge, relay.url);
    const signedAuth = await this.sign(template);
    return relay.authenticate(signedAuth, options);
  }

  public async subscribe(
    filters: Filter[],
    options: ClientSubscribeOptions,
  ): Promise<SubscriptionHandle> {
    this.enforceRateLimit("subscribe");
    const relays = options.relays ?? this.getRelayUrls();
    return this.pool.subscribe(relays, filters, options);
  }

  public stream(
    filters: Filter[],
    options: ClientStreamOptions = {},
  ): AsyncIterable<NostrEvent> {
    this.enforceRateLimit("subscribe");
    const relays = options.relays ?? this.getRelayUrls();
    return this.pool.stream(relays, filters, options);
  }

  public async fetchMany(
    filters: Filter[],
    options: ClientFetchOptions = {},
  ): Promise<NostrEvent[]> {
    this.enforceRateLimit("fetch");
    const relays = options.relays ?? this.getRelayUrls();
    return this.pool.fetchMany(relays, filters, options);
  }

  public async fetchOne(
    filters: Filter[],
    options: ClientFetchOptions = {},
  ): Promise<NostrEvent | null> {
    this.enforceRateLimit("fetch");
    const relays = options.relays ?? this.getRelayUrls();
    return this.pool.fetchOne(relays, filters, options);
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

  private attachRelayForwarders(relay: Relay): void {
    if (this.boundRelayListeners.has(relay.url)) return;

    const onConnect = (url: string) => this.emit(RelayEvent.Connect, url);
    const onDisconnect = (url: string) => this.emit(RelayEvent.Disconnect, url);
    const onError = (url: string, err: unknown) =>
      this.emit(RelayEvent.Error, url, err);
    const onNotice = (url: string, notice: string) =>
      this.emit(RelayEvent.Notice, url, notice);
    const onOk = (
      eventId: string,
      success: boolean,
      details: ParsedOkReason,
    ) => this.emit(RelayEvent.OK, relay.url, eventId, success, details);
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

    this.boundRelayListeners.set(relay.url, {
      relay,
      detach: () => {
        relay.off(RelayEvent.Connect, onConnect);
        relay.off(RelayEvent.Disconnect, onDisconnect);
        relay.off(RelayEvent.Error, onError);
        relay.off(RelayEvent.Notice, onNotice);
        relay.off(RelayEvent.OK, onOk);
        relay.off(RelayEvent.Closed, onClosed);
        relay.off(RelayEvent.Auth, onAuth);
      },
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
