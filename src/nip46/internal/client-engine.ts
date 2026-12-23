import { RelayPool, type SubscriptionHandle } from "../../nip01/relayPool.js";
import { NostrEvent, NostrFilter } from "../../types/nostr.js";
import { generateKeypair } from "../../utils/crypto.js";
import { NIP46DiagnosticLogger } from "../utils/diagnostics.js";
import { parseConnectionString } from "../utils/connection.js";
import { generateRequestId } from "../utils/request-response.js";
import {
  NIP46ConnectionError,
  NIP46ConnectionInfo,
  NIP46KeyPair,
  NIP46Method,
  NIP46Request,
  NIP46Response,
  NIP46TimeoutError,
} from "../types.js";
import { NIP46RequestCorrelator } from "./request-correlator.js";
import { maybeUnref } from "../../utils/timers.js";
import { NIP46_EVENT_KIND, NIP46Wire } from "./wire.js";

export interface NIP46ClientEngineProfile {
  relays: string[];
  pool?: RelayPool;
  timeout: number;
  logger: NIP46DiagnosticLogger;
  buildConnectParams(info: NIP46ConnectionInfo): string[];
  timeoutError(method: NIP46Method, requestId: string): NIP46TimeoutError;
  disconnectError(): Error;
  wrapPublishError(error: unknown): Error;
  onCleanup?: () => void;
}

export interface NIP46ClientConnectResult {
  info: NIP46ConnectionInfo;
  response: NIP46Response;
}

/** Canonical client-side NIP-46 transport, correlation, and lifecycle owner. */
export class NIP46ClientEngine {
  private readonly pool: RelayPool;
  private readonly ownsPool: boolean;
  private readonly profile: NIP46ClientEngineProfile;
  private readonly correlator = new NIP46RequestCorrelator();
  private relays: string[];
  private clientKeypair: NIP46KeyPair = { publicKey: "", privateKey: "" };
  private signerPubkey: string | null = null;
  private userPubkey: string | null = null;
  private subscription: SubscriptionHandle | null = null;
  private lifecycleQueue: Promise<void> = Promise.resolve();
  private isConnected = false;

  constructor(profile: NIP46ClientEngineProfile) {
    this.profile = profile;
    this.relays = [...profile.relays];
    if (profile.pool) {
      this.pool = profile.pool;
      this.ownsPool = false;
    } else {
      this.pool = new RelayPool(this.relays, {
        relayOptions: { autoReconnect: false },
      });
      this.ownsPool = true;
    }
  }

  get clientKeys(): NIP46KeyPair {
    return this.clientKeypair;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  get pendingRequests(): NIP46RequestCorrelator["pending"] {
    return this.correlator.pending;
  }

  get cachedUserPubkey(): string | null {
    return this.userPubkey;
  }

  set cachedUserPubkey(pubkey: string | null) {
    this.userPubkey = pubkey;
  }

  async connect(connectionString: string): Promise<NIP46ClientConnectResult> {
    return this.enqueueLifecycle(async () => {
      try {
        const info = parseConnectionString(connectionString);
        await this.prepareConnection(info);
        this.signerPubkey = info.pubkey;
        await this.setupSubscription();

        const response = await this.request(
          NIP46Method.CONNECT,
          this.profile.buildConnectParams(info),
        );
        if (!response.error) this.isConnected = true;

        return { info, response };
      } catch (error) {
        await this.cleanup();
        throw error;
      }
    });
  }

  private async prepareConnection(info: NIP46ConnectionInfo): Promise<void> {
    this.signerPubkey = info.pubkey;
    await this.ensureClientKeys();
    this.applyConnectionRelays(info);

    if (this.relays.length === 0) {
      throw new NIP46ConnectionError(
        "No relays configured or provided in connection string",
      );
    }

    const connectResults = await this.pool.connect(this.relays);
    const anyConnected = Array.from(connectResults.values()).some(Boolean);
    if (!anyConnected) {
      throw new NIP46ConnectionError("Failed to connect to any NIP-46 relay");
    }
  }

  async disconnect(): Promise<void> {
    return this.enqueueLifecycle(async () => {
      try {
        if (this.canSendDisconnect()) {
          let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              this.request(NIP46Method.DISCONNECT, []),
              new Promise<void>((resolve) => {
                disconnectTimer = setTimeout(
                  resolve,
                  Math.min(this.profile.timeout, 1500),
                );
                maybeUnref(disconnectTimer);
              }),
            ]);
          } finally {
            if (disconnectTimer) clearTimeout(disconnectTimer);
          }
        }
      } catch (error) {
        this.profile.logger.warn("Failed to send disconnect request", {
          error,
        });
      } finally {
        await this.cleanup();
      }
    });
  }

  async request(method: NIP46Method, params: string[]): Promise<NIP46Response> {
    this.assertCanRequest(method);

    const request: NIP46Request = {
      id: generateRequestId(),
      method,
      params,
    };
    this.profile.logger.debug("Sending NIP-46 request", {
      requestId: request.id,
      method,
      params,
    });
    const responsePromise = this.correlator.register(
      request.id,
      this.profile.timeout,
      () => this.profile.timeoutError(method, request.id),
    );
    // Attach an immediate rejection observer so a timeout during async publish
    // never surfaces as an unhandledRejection before responsePromise is returned.
    responsePromise.catch(() => {});

    try {
      const event = await NIP46Wire.createRequestEvent(
        request,
        this.clientKeypair,
        this.signerPubkey!,
      );
      const report = await this.pool.publish(this.relays, event, {
        timeout: this.profile.timeout,
      });
      if (!report.ok) {
        const firstReason = this.firstPublishFailure(report);
        throw new NIP46ConnectionError(`Relay rejected event: ${firstReason}`);
      }
    } catch (error) {
      this.correlator.reject(request.id, this.profile.wrapPublishError(error));
    }

    return responsePromise;
  }

  private async ensureClientKeys(): Promise<void> {
    if (!this.clientKeypair.privateKey) {
      this.clientKeypair = await generateKeypair();
    }
  }

  private applyConnectionRelays(info: NIP46ConnectionInfo): void {
    const merged = Array.from(
      new Set([...this.profile.relays, ...info.relays]),
    );
    this.relays = merged;
    for (const relay of merged) {
      try {
        this.pool.addRelay(relay);
      } catch (error) {
        this.profile.logger.warn("Failed to add connection relay", {
          relay,
          error,
        });
      }
    }
  }

  private async setupSubscription(): Promise<void> {
    await this.removeSubscription();

    const filter: NostrFilter = {
      kinds: [NIP46_EVENT_KIND],
      "#p": [this.clientKeypair.publicKey],
    };
    if (this.signerPubkey) {
      filter.authors = [this.signerPubkey];
    }

    this.subscription = await this.pool.subscribe(this.relays, [filter], {
      onEvent: (event) => {
        this.handleResponse(event);
      },
      onError: (relay, error) => {
        this.profile.logger.warn("NIP-46 client subscription relay error", {
          relay,
          error,
        });
      },
    });
  }

  private handleResponse(event: NostrEvent): void {
    if (this.signerPubkey && event.pubkey !== this.signerPubkey) {
      return;
    }

    try {
      const response = NIP46Wire.decryptResponse(
        event,
        this.clientKeypair.privateKey,
      );
      this.profile.logger.debug("Received NIP-46 response", {
        requestId: response.id,
      });
      if (!this.correlator.settle(response)) {
        this.profile.logger.warn("Received response for unknown request", {
          requestId: response.id,
        });
      }
    } catch (error) {
      this.profile.logger.error("Failed to process response", { error });
    }
  }

  private assertCanRequest(method: NIP46Method): void {
    if (!this.clientKeypair.privateKey) {
      throw new NIP46ConnectionError("Client private key not set");
    }
    if (!this.signerPubkey) {
      throw new NIP46ConnectionError("Signer public key not set");
    }
    if (!this.isConnected && method !== NIP46Method.CONNECT) {
      throw new NIP46ConnectionError("Client is not connected");
    }
  }

  private canSendDisconnect(): boolean {
    return Boolean(
      this.isConnected && this.clientKeypair.privateKey && this.signerPubkey,
    );
  }

  private async cleanup(): Promise<void> {
    this.isConnected = false;
    this.correlator.cancelAll(this.profile.disconnectError());
    this.profile.onCleanup?.();
    await this.removeSubscription();

    if (this.ownsPool) {
      try {
        await this.pool.close();
      } catch (error) {
        this.profile.logger.warn("Relay disconnection failed", { error });
      }
    }

    this.signerPubkey = null;
    this.userPubkey = null;
  }

  private async removeSubscription(): Promise<void> {
    if (!this.subscription) return;
    try {
      this.subscription.close();
    } catch (error) {
      this.profile.logger.warn("Unsubscription failed", { error });
    } finally {
      this.subscription = null;
    }
  }

  private enqueueLifecycle<T>(transition: () => Promise<T>): Promise<T> {
    const result = this.lifecycleQueue.then(transition, transition);
    this.lifecycleQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private firstPublishFailure(report: {
    rejected: Map<string, unknown>;
    failed: Map<string, Error>;
  }): string {
    for (const reason of report.rejected.values()) {
      if (typeof reason === "string") return reason;
      if (reason && typeof reason === "object" && "rawMessage" in reason) {
        return String((reason as { rawMessage: unknown }).rawMessage);
      }
    }
    for (const err of report.failed.values()) {
      return err.message;
    }
    return "unknown reason";
  }
}
