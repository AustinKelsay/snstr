import { RelayPool, type SubscriptionHandle } from "../../nip01/relayPool.js";
import {
  NostrEvent,
  NostrFilter,
  RelayEvent,
  RelayStatus,
} from "../../types/nostr.js";
import { NIP46DiagnosticLogger } from "../utils/diagnostics.js";
import {
  NIP46KeyPair,
  NIP46Method,
  NIP46Request,
  NIP46Response,
} from "../types.js";
import { NIP46_EVENT_KIND, NIP46Wire } from "./wire.js";

const DEFAULT_PUBLISH_TIMEOUT = 10000;

export type NIP46RequestHandler = (
  request: NIP46Request,
  clientPubkey: string,
) => Promise<NIP46Response>;

export type NIP46DispatchGuardResult =
  | { action: "continue" }
  | { action: "drop" }
  | { action: "respond"; response: NIP46Response };

export interface NIP46BunkerEngineProfile {
  relays: string[];
  pool?: RelayPool;
  logger: NIP46DiagnosticLogger;
  signerKeys: () => NIP46KeyPair;
  validateStart: () => void;
  validateEnvelope: (event: NostrEvent) => void;
  beforeEvent?: (
    event: NostrEvent,
  ) => Promise<NIP46DispatchGuardResult> | NIP46DispatchGuardResult;
  beforeRequest?: (
    request: NIP46Request,
    clientPubkey: string,
  ) => Promise<NIP46DispatchGuardResult> | NIP46DispatchGuardResult;
  handlers: Partial<Record<NIP46Method, NIP46RequestHandler>>;
  unknownMethod: (request: NIP46Request) => NIP46Response;
  failureResponse?: (error: unknown) => NIP46Response;
  afterStart?: () => Promise<void> | void;
  beforeStop?: () => Promise<void> | void;
  afterStop?: () => Promise<void> | void;
}

/** Canonical bunker-side NIP-46 transport, dispatch, and lifecycle owner. */
export class NIP46BunkerEngine {
  private readonly pool: RelayPool;
  private readonly ownsPool: boolean;
  private readonly relays: string[];
  private readonly profile: NIP46BunkerEngineProfile;
  private subscription: SubscriptionHandle | null = null;
  private lifecycleQueue: Promise<void> = Promise.resolve();
  private running = false;

  constructor(profile: NIP46BunkerEngineProfile) {
    this.profile = profile;
    this.relays = [...profile.relays];
    if (profile.pool) {
      this.pool = profile.pool;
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
  }

  async start(): Promise<void> {
    return this.enqueueLifecycle(async () => {
      if (this.running) return;
      this.profile.validateStart();

      let afterStartStarted = false;
      let startupActive = true;
      let eoseSettled = false;
      let subClosed = false;
      const confirmedRelays = new Set<string>();
      const disconnectDetachers: Array<() => void> = [];
      const trackedUrls = new Set<string>();
      const stateWaiters = new Set<() => void>();

      const notifyStartupState = () => {
        for (const wake of stateWaiters) {
          wake();
        }
        stateWaiters.clear();
      };

      const waitForStartupEvent = (): Promise<void> =>
        new Promise<void>((resolve) => {
          stateWaiters.add(resolve);
        });

      const ensureDisconnectTracked = (url: string) => {
        if (!startupActive || trackedUrls.has(url)) return;
        const relay = this.pool.getRelay(url);
        if (!relay) return;
        trackedUrls.add(url);
        const onDisconnect = () => {
          confirmedRelays.delete(relay.url);
          notifyStartupState();
        };
        relay.on(RelayEvent.Disconnect, onDisconnect);
        disconnectDetachers.push(() => {
          relay.off(RelayEvent.Disconnect, onDisconnect);
        });
      };

      try {
        await this.removeSubscription();

        const filter: NostrFilter = {
          kinds: [NIP46_EVENT_KIND],
          "#p": [this.profile.signerKeys().publicKey],
        };
        const startupTimeoutMs = Math.max(
          500,
          this.pool.getConnectionTimeout(),
        );
        const sub = await this.pool.subscribe(this.relays, [filter], {
          dedupe: false,
          eoseTimeoutMs: startupTimeoutMs,
          eoseGraceMs: this.relays.length > 1 ? 250 : undefined,
          onEvent: (event) => {
            void this.handleEvent(event);
          },
          onRelayEose: (relayUrl) => {
            if (!startupActive) return;
            ensureDisconnectTracked(relayUrl);
            confirmedRelays.add(relayUrl);
            notifyStartupState();
          },
          onEose: () => {
            eoseSettled = true;
            notifyStartupState();
          },
          onError: (relay, error) => {
            this.profile.logger.warn("NIP-46 bunker subscription relay error", {
              relay,
              error,
            });
          },
        });
        this.subscription = sub;
        sub.closed.finally(() => {
          subClosed = true;
          notifyStartupState();
        });

        const hasLiveConfirmedRelay = () =>
          this.subscription !== null &&
          this.subscription.relays.some(
            (url) =>
              confirmedRelays.has(url) &&
              this.pool.getRelay(url)?.status === RelayStatus.CONNECTED,
          );

        while (!hasLiveConfirmedRelay() && !eoseSettled && !subClosed) {
          await waitForStartupEvent();
        }

        if (!hasLiveConfirmedRelay()) {
          throw new Error("Failed to subscribe on any NIP-46 bunker relay");
        }
        afterStartStarted = true;
        await this.profile.afterStart?.();
        if (!hasLiveConfirmedRelay()) {
          throw new Error(
            "NIP-46 bunker subscription was closed before startup completed",
          );
        }
        this.running = true;
      } catch (error) {
        if (afterStartStarted) {
          try {
            await this.profile.beforeStop?.();
          } catch {
            // Preserve the original start failure.
          }
        }
        await this.removeSubscription();
        if (this.ownsPool) {
          try {
            await this.pool.close();
          } catch {
            // Preserve the original start failure.
          }
        }
        if (afterStartStarted) {
          try {
            await this.profile.afterStop?.();
          } catch {
            // Preserve the original start failure.
          }
        }
        throw error;
      } finally {
        startupActive = false;
        notifyStartupState();
        for (const detach of disconnectDetachers) {
          detach();
        }
        disconnectDetachers.length = 0;
      }
    });
  }

  async stop(): Promise<void> {
    return this.enqueueLifecycle(async () => {
      if (!this.running) return;
      await this.profile.beforeStop?.();
      await this.removeSubscription();
      if (this.ownsPool) {
        try {
          await this.pool.close();
        } catch (error) {
          this.profile.logger.warn("Failed to disconnect bunker relays", {
            error,
          });
        }
      }
      await this.profile.afterStop?.();
      this.running = false;
    });
  }

  async publishEvent(event: NostrEvent): Promise<void> {
    const report = await this.pool.publish(this.relays, event, {
      timeout: DEFAULT_PUBLISH_TIMEOUT,
    });
    if (!report.ok) {
      this.profile.logger.warn(
        "NIP-46 bunker publish was not accepted by any relay",
        {
          eventId: event.id,
          rejectedCount: report.rejected.size,
          failedCount: report.failed.size,
        },
      );
    }
  }

  private async handleEvent(event: NostrEvent): Promise<void> {
    try {
      this.profile.validateEnvelope(event);
      const eventGuard = await this.profile.beforeEvent?.(event);
      if (eventGuard && (await this.applyGuard(eventGuard, event.pubkey))) {
        return;
      }

      const request = NIP46Wire.decryptRequest(
        event,
        this.profile.signerKeys().privateKey,
      );
      if (!request.id || !request.method) {
        throw new Error("Invalid request structure");
      }

      this.profile.logger.debug("Dispatching NIP-46 request", {
        requestId: request.id,
        method: request.method,
        params: request.params,
      });

      const requestGuard = await this.profile.beforeRequest?.(
        request,
        event.pubkey,
      );
      if (requestGuard && (await this.applyGuard(requestGuard, event.pubkey))) {
        return;
      }

      const handler = this.profile.handlers[request.method];
      const response = handler
        ? await handler(request, event.pubkey)
        : this.profile.unknownMethod(request);
      await this.sendResponse(response, event.pubkey);
    } catch (error) {
      this.profile.logger.error("Failed to process NIP-46 request", {
        error,
      });
      const response = this.profile.failureResponse?.(error);
      if (response) await this.sendResponse(response, event.pubkey);
    }
  }

  private async applyGuard(
    guard: NIP46DispatchGuardResult,
    clientPubkey: string,
  ): Promise<boolean> {
    if (guard.action === "continue") return false;
    if (guard.action === "respond") {
      await this.sendResponse(guard.response, clientPubkey);
    }
    return true;
  }

  private async sendResponse(
    response: NIP46Response,
    clientPubkey: string,
  ): Promise<void> {
    try {
      this.profile.logger.debug("Sending NIP-46 response", {
        requestId: response.id,
        result: response.result,
        error: response.error,
        authUrl: response.auth_url,
      });
      const event = await NIP46Wire.createResponseEvent(
        response,
        this.profile.signerKeys(),
        clientPubkey,
      );
      const report = await this.pool.publish(this.relays, event, {
        timeout: DEFAULT_PUBLISH_TIMEOUT,
      });
      if (!report.ok) {
        this.profile.logger.error(
          "NIP-46 bunker response was not accepted by any relay",
          {
            requestId: response.id,
            rejectedCount: report.rejected.size,
            failedCount: report.failed.size,
          },
        );
      }
    } catch (error) {
      this.profile.logger.error("Failed to send NIP-46 response", { error });
    }
  }

  private async removeSubscription(): Promise<void> {
    if (!this.subscription) return;
    try {
      this.subscription.close();
    } catch (error) {
      this.profile.logger.warn("Failed to unsubscribe bunker", { error });
    } finally {
      this.subscription = null;
    }
  }

  private enqueueLifecycle(transition: () => Promise<void>): Promise<void> {
    const result = this.lifecycleQueue.then(transition, transition);
    this.lifecycleQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
