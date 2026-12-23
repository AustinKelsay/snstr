import {
  getInMemoryWebSocket,
  getWebSocketImplementation,
  registerRelayDisconnectObserver,
} from "../utils/websocket.js";
import {
  NostrEvent,
  Filter,
  Subscription,
  RelayEvent,
  RelayStatus,
  RelayInterface,
  RelayEventHandler,
  RelayEventCallbacks,
  PublishOptions,
  PublishResponse,
  NIP20Prefix,
  ParsedOkReason,
  SubscriptionOptions,
} from "../types/nostr.js";
import {
  NostrClientMessage,
  NostrCloseMessage,
  NostrReqMessage,
  RelayConnectionOptions,
} from "../types/protocol.js";
import {
  NostrValidationError,
  validateRelayIngressEvent,
} from "./validation.js";
import type { DiagnosticLogger } from "../utils/logger.js";
import {
  createDefaultDiagnosticLogger,
  diagnosticFailureType,
  protectDiagnosticLogger,
  safeRelayDiagnostic,
} from "../utils/diagnostics.js";
import {
  getSecureRandom,
  secureRandomHex,
} from "../utils/security-validator.js";
import { maybeUnref } from "../utils/timers.js";
import {
  BivariantHandler,
  OpenEventLike,
  CloseEventLike,
  ErrorEventLike,
  MessageEventLike,
} from "../utils/websocket-types.js";
import { RelayEventStore } from "./relayEventStore.js";
import {
  notifyRelayReplay,
  notifyRelayUnsubscribe,
  registerRelayStateAccessor,
} from "./relay-hooks.js";

type WebSocketLike = {
  readyState: number;
  onopen: BivariantHandler<OpenEventLike> | null;
  onclose: BivariantHandler<CloseEventLike> | null;
  onerror: BivariantHandler<ErrorEventLike> | null;
  onmessage: BivariantHandler<MessageEventLike> | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?: () => void;
};

const WS_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

export class Relay implements RelayInterface {
  private static readonly noopSocketHandler: BivariantHandler<unknown> =
    () => {};
  public readonly url: string;
  private _status: RelayStatus = RelayStatus.DISCONNECTED;
  private readonly webSocketCtor?: typeof WebSocket;
  private ws: WebSocketLike | null = null;
  private connected = false;
  // Incremented to invalidate timers/handlers from older connection attempts (helps tests + teardown).
  private connectionAttempt = 0;
  // Incremented on explicit disconnect() so auto-reconnect can be suppressed for user-initiated teardown.
  private disconnectGeneration = 0;
  private subscriptions: Map<string, Subscription> = new Map();
  private eventHandlers: RelayEventHandler = {};
  private currentConnectAttempt: {
    promise: Promise<boolean>;
    waiters: number;
    abort: (() => void) | null;
  } | null = null;
  private relayDisconnectObserver: {
    attemptId: number;
    unregister: () => void;
  } | null = null;
  private relayDisconnectFinalizer: {
    attemptId: number;
    finalize: (userInitiated?: boolean) => void;
  } | null = null;
  private connectionTimeout = 10000; // Default timeout of 10 seconds
  private logger: DiagnosticLogger;
  private readonly eventStore = new RelayEventStore({
    onEviction: (message) => this.logger.debug(message),
  });
  private bufferFlushInterval: ReturnType<typeof setInterval> | null = null;
  private bufferFlushDelay = 50; // ms to wait before flushing event buffer
  // Reconnection parameters
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAutoReconnect = false;
  private autoReconnect = true; // Whether to automatically reconnect
  private maxReconnectAttempts = 10; // Maximum number of reconnection attempts
  private maxReconnectDelay = 30000; // Maximum delay between reconnect attempts (ms)
  private maxFutureTimestampDrift = 60 * 60; // Maximum accepted future event timestamp drift (s)
  private maxPastTimestampDrift = 0; // Maximum accepted past event timestamp drift (s); 0 disables this check
  private pendingValidationCounts: Map<string, number> = new Map();
  private pendingEoseSubscriptions: Set<string> = new Set();

  constructor(url: string, options: RelayConnectionOptions = {}) {
    this.url = url;
    this.webSocketCtor = options.webSocket;
    this.logger = options.logger
      ? protectDiagnosticLogger(options.logger)
      : createDefaultDiagnosticLogger({
          prefix: `Relay(${safeRelayDiagnostic(url)})`,
          includeTimestamp: false,
        });

    if (options.connectionTimeout !== undefined) {
      this.connectionTimeout = options.connectionTimeout;
    }
    if (options.bufferFlushDelay !== undefined) {
      this.bufferFlushDelay = options.bufferFlushDelay;
    }
    if (options.autoReconnect !== undefined) {
      this.autoReconnect = options.autoReconnect;
    }
    if (options.maxReconnectAttempts !== undefined) {
      this.maxReconnectAttempts = options.maxReconnectAttempts;
    }
    if (options.maxReconnectDelay !== undefined) {
      this.maxReconnectDelay = options.maxReconnectDelay;
    }
    if (options.inboundValidation?.maxFutureTimestampDrift !== undefined) {
      this.maxFutureTimestampDrift =
        options.inboundValidation.maxFutureTimestampDrift;
    }
    if (options.inboundValidation?.maxPastTimestampDrift !== undefined) {
      this.maxPastTimestampDrift =
        options.inboundValidation.maxPastTimestampDrift;
    }

    registerRelayStateAccessor(this, {
      hasSubscription: (subId: string) => this.subscriptions.has(subId),
      getDisconnectGeneration: () => this.disconnectGeneration,
    });
  }

  /** Current lifecycle status of this Relay connection. */
  public get status(): RelayStatus {
    return this._status;
  }

  /** Replace the diagnostic sink without changing Relay behavior. */
  public setLogger(logger: DiagnosticLogger): void {
    this.logger = protectDiagnosticLogger(logger);
  }

  private waitForConnectionAttempt(
    attempt: {
      promise: Promise<boolean>;
      waiters: number;
      abort: (() => void) | null;
    },
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }

    attempt.waiters++;
    let settled = false;

    const releaseWaiter = () => {
      if (settled) return;
      settled = true;
      attempt.waiters = Math.max(0, attempt.waiters - 1);
    };

    if (!signal) {
      return attempt.promise.then(
        (ok) => {
          releaseWaiter();
          return ok;
        },
        () => {
          releaseWaiter();
          return false;
        },
      );
    }

    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        if (settled) return;
        releaseWaiter();
        if (attempt.waiters === 0) {
          attempt.abort?.();
        }
        resolve(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });

      attempt.promise.then(
        (ok) => {
          signal.removeEventListener("abort", onAbort);
          if (settled) return;
          releaseWaiter();
          resolve(ok);
        },
        () => {
          signal.removeEventListener("abort", onAbort);
          if (settled) return;
          releaseWaiter();
          resolve(false);
        },
      );
    });
  }

  public async connect(options?: { signal?: AbortSignal }): Promise<boolean> {
    if (options?.signal?.aborted) {
      return false;
    }
    if (this.connected) return true;
    if (this.currentConnectAttempt) {
      return this.waitForConnectionAttempt(
        this.currentConnectAttempt,
        options?.signal,
      );
    }
    if (this.reconnectTimer) {
      this.cancelReconnect();
      if (this.autoReconnect) {
        this.pendingAutoReconnect = true;
      }
    }
    this._status = RelayStatus.CONNECTING;
    this.clearRelayDisconnectObserver();
    this.clearRelayDisconnectFinalizer();
    const attemptId = ++this.connectionAttempt;
    const disconnectGenAtStart = this.disconnectGeneration;

    // Reset WebSocket if it exists already
    if (this.ws) {
      try {
        // When CONNECTING, ws.close() can throw and may emit an error event.
        // Prefer terminate() when available.
        const maybeWs = this.ws;
        const nodeWs = maybeWs as unknown as {
          readyState?: number;
          close?: () => void;
          terminate?: () => void;
          once?: (event: string, cb: (...args: unknown[]) => void) => void;
        };
        if (typeof nodeWs.once === "function") {
          nodeWs.once("error", () => {});
        }
        if (
          typeof nodeWs.terminate === "function" &&
          nodeWs.readyState === WS_READY_STATE.CONNECTING
        ) {
          nodeWs.terminate();
        } else {
          maybeWs.close();
        }
      } catch (e) {
        // Ignore close errors, the socket might already be in a closing state
      }
      this.ws = null;
    }

    // Create the connection promise with per-attempt waiter/abort tracking
    let abortedBySignal = false;
    const attemptState: {
      promise: Promise<boolean>;
      waiters: number;
      abort: (() => void) | null;
    } = {
      promise: Promise.resolve(false),
      waiters: 0,
      abort: null,
    };
    let attemptSettled = false;
    const clearCurrentAttempt = () => {
      attemptSettled = true;
      if (this.currentConnectAttempt === attemptState) {
        this.currentConnectAttempt = null;
      }
    };
    const connectionPromise = new Promise<boolean>((resolve, reject) => {
      try {
        const inMemorySocket = getInMemoryWebSocket(this.url) as
          | WebSocketLike
          | undefined;
        if (inMemorySocket) {
          this.ws = inMemorySocket;
        } else {
          const WS = this.webSocketCtor ?? getWebSocketImplementation();
          this.ws = new WS(this.url) as unknown as WebSocketLike;
        }

        const socket = this.ws;
        if (!socket) {
          throw new Error("WebSocket implementation unavailable");
        }

        // Set up connection timeout
        let abortHandler: (() => void) | null = null;
        const cleanupConnectGuards = () => {
          clearTimeout(timeoutId);
          if (abortHandler && attemptState.abort === abortHandler) {
            attemptState.abort = null;
            abortHandler = null;
          }
        };

        const timeoutId = setTimeout(() => {
          if (attemptId !== this.connectionAttempt) return;
          // Only run this if we haven't connected yet
          if (this.ws === socket && !this.connected) {
            cleanupConnectGuards();
            try {
              this.detachSocketHandlers(socket);
              const nodeWs = socket as unknown as {
                readyState?: number;
                close?: () => void;
                terminate?: () => void;
                once?: (
                  event: string,
                  cb: (...args: unknown[]) => void,
                ) => void;
              };
              if (typeof nodeWs.once === "function") {
                nodeWs.once("error", () => {});
              }
              if (
                typeof nodeWs.terminate === "function" &&
                nodeWs.readyState === WS_READY_STATE.CONNECTING
              ) {
                nodeWs.terminate();
              } else {
                socket.close();
              }
            } catch (e) {
              // Ignore errors during force close
            }
            if (this.ws === socket) {
              this.ws = null;
            }
            this._status = RelayStatus.DISCONNECTED;
            clearCurrentAttempt();
            this.clearRelayDisconnectObserver(attemptId);
            this.clearRelayDisconnectFinalizer(attemptId);
            // Invalidate this attempt before notifying listeners so a re-entrant
            // retry inside RelayEvent.Error starts a clean new attempt.
            this.connectionAttempt++;
            reject(new Error("connection timeout"));
            this.triggerEvent(
              RelayEvent.Error,
              this.url,
              new Error("connection timeout"),
            );
          }
        }, this.connectionTimeout);
        maybeUnref(timeoutId);

        abortHandler = () => {
          if (attemptId !== this.connectionAttempt) return;
          abortedBySignal = true;
          cleanupConnectGuards();
          try {
            this.detachSocketHandlers(socket);
            socket.terminate?.();
            socket.close();
          } catch {
            // Ignore close errors during abort
          }
          this.ws = null;
          this.connected = false;
          this._status = RelayStatus.DISCONNECTED;
          clearCurrentAttempt();
          this.clearRelayDisconnectObserver(attemptId);
          this.clearRelayDisconnectFinalizer(attemptId);
          this.connectionAttempt++;
          reject(new Error("connection aborted"));
        };
        attemptState.abort = abortHandler;

        let closeHandled = false;
        const finalizeClose = (userInitiated = false) => {
          if (closeHandled) return;
          if (!userInitiated && attemptId !== this.connectionAttempt) return;
          closeHandled = true;
          cleanupConnectGuards();
          const wasConnected = this.connected;
          this.connected = false;
          this._status = userInitiated
            ? RelayStatus.CLOSED
            : RelayStatus.DISCONNECTED;
          this.clearBufferFlush(); // Clear the event buffer flush interval
          this.pendingValidationCounts.clear();
          this.pendingEoseSubscriptions.clear();
          this.clearRelayDisconnectObserver(attemptId);
          this.clearRelayDisconnectFinalizer(attemptId);
          clearCurrentAttempt();

          // Invalidate this connection attempt before notifying listeners so
          // re-entrant connect() calls start fresh and late frames/validations
          // from the dropped socket cannot fire stale EOSEs.
          if (attemptId === this.connectionAttempt) {
            this.connectionAttempt++;
          }

          // Mark pending auto-reconnect before notifying Disconnect listeners
          // so that if a listener starts a retry and later aborts it via signal,
          // the relay still preserves automatic recovery unless disconnected.
          if (this.autoReconnect && wasConnected && !userInitiated) {
            this.pendingAutoReconnect = true;
          }

          // Only reject the promise if we're still waiting to connect
          if (!wasConnected) {
            this.detachSocketHandlers(socket);
            reject(new Error("connection closed"));
          }

          this.triggerEvent(RelayEvent.Disconnect, this.url);

          // Schedule reconnection if auto-reconnect is enabled and no listener
          // explicitly disconnected, reconnected, or started a fresh connect attempt.
          if (
            this.autoReconnect &&
            wasConnected &&
            !userInitiated &&
            disconnectGenAtStart === this.disconnectGeneration &&
            this.connectionAttempt === attemptId + 1 &&
            !this.connected &&
            !this.currentConnectAttempt
          ) {
            this.pendingAutoReconnect = false;
            this.scheduleReconnect();
          }
        };
        this.relayDisconnectFinalizer = {
          attemptId,
          finalize: finalizeClose,
        };

        socket.onopen = () => {
          if (attemptId !== this.connectionAttempt) return;
          cleanupConnectGuards();
          this.connected = true;
          this._status = RelayStatus.CONNECTED;
          this.pendingAutoReconnect = false;
          clearCurrentAttempt();
          this.resetReconnectAttempts(); // Reset reconnect counter on successful connection
          this.setupBufferFlush(); // Set up the event buffer flush interval
          this.clearRelayDisconnectObserver();
          this.relayDisconnectObserver = {
            attemptId,
            unregister: registerRelayDisconnectObserver(this.url, () =>
              finalizeClose(),
            ),
          };
          // Re-send any active subscriptions (e.g. after automatic reconnection)
          for (const [subId, subscription] of [
            ...this.subscriptions.entries(),
          ]) {
            if (
              attemptId !== this.connectionAttempt ||
              !this.connected ||
              this.ws !== socket
            ) {
              break;
            }
            if (this.subscriptions.get(subId) !== subscription) {
              continue;
            }
            try {
              const reqMessage: NostrReqMessage = [
                "REQ",
                subId,
                ...subscription.filters,
              ];
              notifyRelayReplay(this, subId);
              if (
                attemptId !== this.connectionAttempt ||
                !this.connected ||
                this.ws !== socket ||
                this.subscriptions.get(subId) !== subscription
              ) {
                continue;
              }
              socket.send(JSON.stringify(reqMessage));
            } catch (error) {
              this.logger.warn(
                "Failed to restore subscription after reconnect",
                {
                  failureType: diagnosticFailureType(error),
                  relay: safeRelayDiagnostic(this.url),
                },
              );
            }
          }
          if (
            attemptId !== this.connectionAttempt ||
            !this.connected ||
            this.ws !== socket
          ) {
            resolve(false);
            return;
          }
          this.triggerEvent(RelayEvent.Connect, this.url);
          resolve(true);
        };

        socket.onclose = () => finalizeClose();

        socket.onerror = (error) => {
          if (attemptId !== this.connectionAttempt) return;
          cleanupConnectGuards();

          // Finalize a failed pre-open attempt before notifying listeners so a
          // re-entrant relay.connect() inside RelayEvent.Error starts a fresh attempt.
          if (!this.connected && !attemptSettled) {
            this.detachSocketHandlers(socket);
            if (this.ws === socket) {
              this.ws = null;
            }
            this._status = RelayStatus.DISCONNECTED;
            clearCurrentAttempt();
            this.clearRelayDisconnectObserver(attemptId);
            this.clearRelayDisconnectFinalizer(attemptId);
            this.connectionAttempt++;
            reject(
              error instanceof Error ? error : new Error("websocket error"),
            );
          }

          this.triggerEvent(RelayEvent.Error, this.url, error);
        };

        socket.onmessage = (message) => {
          if (attemptId !== this.connectionAttempt) return;
          try {
            const data = JSON.parse(message.data);
            this.handleMessage(data);
          } catch (error) {
            this.triggerEvent(RelayEvent.Error, this.url, error);
          }
        };
      } catch (error) {
        // Handle errors during WebSocket creation
        this.ws = null;
        this._status = RelayStatus.DISCONNECTED;
        clearCurrentAttempt();
        this.clearRelayDisconnectObserver(attemptId);
        this.clearRelayDisconnectFinalizer(attemptId);
        reject(error);
      }
    }).catch((_error) => {
      // Clear this attempt first (no-op if a newer connect() already replaced it)
      // so a synchronous WebSocket constructor failure does not mistake itself for
      // a newer active attempt and suppress autoReconnect.
      clearCurrentAttempt();

      // If the user explicitly disconnected while connect() was in-flight,
      // don't log or schedule background auto-reconnect.
      if (disconnectGenAtStart !== this.disconnectGeneration) {
        return false as boolean;
      }

      // If aborted via caller signal, don't log; preserve auto-reconnect only if
      // an involuntary drop had deferred automatic recovery to this attempt.
      if (abortedBySignal) {
        if (
          this.pendingAutoReconnect &&
          this.autoReconnect &&
          !this.connected &&
          !this.currentConnectAttempt &&
          this.connectionAttempt === attemptId + 1
        ) {
          this.pendingAutoReconnect = false;
          this.scheduleReconnect();
        }
        return false as boolean;
      }

      // If the attempt was invalidated by its own handlers (timeout/onerror/onclose before connect),
      // suppress logs and honor autoReconnect only if no newer attempt superseded it.
      if (attemptId !== this.connectionAttempt) {
        if (
          this.autoReconnect &&
          !this.connected &&
          !this.currentConnectAttempt &&
          this.connectionAttempt === attemptId + 1
        ) {
          this.pendingAutoReconnect = false;
          this.scheduleReconnect();
        }
        return false as boolean;
      }

      // Ensure we return false if connection fails but don't re-throw
      this.logger.error("Connection failed", {
        failureType: diagnosticFailureType(_error),
        relay: safeRelayDiagnostic(this.url),
      });

      // Schedule reconnection if auto-reconnect is enabled and no newer attempt is active
      if (
        this.autoReconnect &&
        !this.connected &&
        !this.currentConnectAttempt
      ) {
        this.pendingAutoReconnect = false;
        this.scheduleReconnect();
      }

      return false as boolean; // Explicit type assertion
    });

    // Store the attempt for concurrent connect() callers to share
    attemptState.promise = connectionPromise;
    if (!attemptSettled) {
      this.currentConnectAttempt = attemptState;
    }

    // Create a separate promise chain to handle cleanup
    // This ensures the original promise is not modified
    connectionPromise.then(
      () => {
        clearCurrentAttempt();
      },
      () => {
        clearCurrentAttempt();
      },
    );

    return this.waitForConnectionAttempt(attemptState, options?.signal);
  }

  public disconnect(): void {
    // Mark this as a user-initiated teardown so auto-reconnect doesn't keep the process alive.
    this.disconnectGeneration++;
    this.pendingAutoReconnect = false;
    this.currentConnectAttempt = null;
    const disconnectFinalizer = this.relayDisconnectFinalizer;
    // Invalidate any in-flight connect attempt so its timers/handlers become no-ops.
    this.connectionAttempt++;
    this.clearRelayDisconnectObserver();

    // Cancel any scheduled reconnection
    this.cancelReconnect();
    const removedSubIds = [...this.subscriptions.keys()];
    for (const sub of this.subscriptions.values()) {
      if (sub.eoseTimer) {
        clearTimeout(sub.eoseTimer);
      }
    }
    this.subscriptions.clear();
    this.eventStore.clear();
    this.pendingValidationCounts.clear();
    this.pendingEoseSubscriptions.clear();
    this.clearBufferFlush();

    const notifyRemovedSubs = () => {
      for (const subId of removedSubIds) {
        notifyRelayUnsubscribe(this, subId);
      }
    };

    if (!this.ws) {
      this.connected = false;
      this._status = RelayStatus.CLOSED;
      notifyRemovedSubs();
      return;
    }

    try {
      // Detach handlers first so any late socket events don't fire callbacks after teardown.
      this.detachSocketHandlers(this.ws);

      // Close the WebSocket if it's open or connecting
      if (
        this.ws &&
        (this.ws.readyState === WS_READY_STATE.OPEN ||
          this.ws.readyState === WS_READY_STATE.CONNECTING)
      ) {
        // First try to send CLOSE messages for any active subscriptions
        try {
          const nodeWs = this.ws as unknown as {
            readyState?: number;
            close?: () => void;
            terminate?: () => void;
            once?: (event: string, cb: (...args: unknown[]) => void) => void;
          };
          if (typeof nodeWs.once === "function") {
            nodeWs.once("error", () => {});
          }
          if (
            typeof nodeWs.terminate === "function" &&
            nodeWs.readyState === WS_READY_STATE.CONNECTING
          ) {
            nodeWs.terminate();
          } else {
            this.ws.close();
          }
        } catch (e) {
          // Ignore close errors, the connection might already be closed or invalid
        }

        // As a fallback, force-close if the implementation supports it (e.g. ws)
        try {
          this.ws.terminate?.();
        } catch {
          // Ignore terminate errors
        }
      }
    } catch (error) {
      this.logger.error("Failed to close WebSocket", {
        failureType: diagnosticFailureType(error),
        relay: safeRelayDiagnostic(this.url),
      });
    } finally {
      // Reset all state variables
      this.ws = null;
      this.connected = false;
      this._status = RelayStatus.CLOSED;
      disconnectFinalizer?.finalize(true);
      notifyRemovedSubs();
    }
  }

  public [Symbol.dispose](): void {
    this.disconnect();
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    this.disconnect();
  }

  private detachSocketHandlers(socket: WebSocketLike | null): void {
    if (!socket) {
      return;
    }

    try {
      // Keep handlers callable for implementations that dispatch socket callbacks without type checks.
      socket.onopen =
        Relay.noopSocketHandler as BivariantHandler<OpenEventLike>;
      socket.onclose =
        Relay.noopSocketHandler as BivariantHandler<CloseEventLike>;
      socket.onerror =
        Relay.noopSocketHandler as BivariantHandler<ErrorEventLike>;
      socket.onmessage =
        Relay.noopSocketHandler as BivariantHandler<MessageEventLike>;
    } catch {
      // Ignore failures (some implementations may not allow reassignment).
    }
  }

  private clearRelayDisconnectObserver(attemptId?: number): void {
    const registration = this.relayDisconnectObserver;
    if (!registration) return;
    if (attemptId !== undefined && registration.attemptId !== attemptId) return;

    this.relayDisconnectObserver = null;
    registration.unregister();
  }

  private clearRelayDisconnectFinalizer(attemptId?: number): void {
    const finalizer = this.relayDisconnectFinalizer;
    if (!finalizer) return;
    if (attemptId !== undefined && finalizer.attemptId !== attemptId) return;

    this.relayDisconnectFinalizer = null;
  }

  /**
   * Schedule a reconnection attempt with exponential backoff
   */
  private scheduleReconnect(): void {
    // Cancel any existing reconnect timer
    this.cancelReconnect();

    // Check if we've reached the maximum number of reconnect attempts
    if (
      this.maxReconnectAttempts > 0 &&
      this.reconnectAttempts >= this.maxReconnectAttempts
    ) {
      this.logger.warn("Maximum reconnection attempts reached", {
        attempts: this.maxReconnectAttempts,
        relay: safeRelayDiagnostic(this.url),
      });
      return;
    }

    // Calculate delay with exponential backoff and jitter
    const baseDelay = Math.min(
      1000 * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelay,
    );
    // Use secure random for reconnection timing (prevent timing attacks)
    let secureJitter: number;
    try {
      secureJitter = getSecureRandom();
    } catch (error) {
      // Fallback to Math.random() for non-critical reconnection timing if secure random is unavailable
      secureJitter = Math.random();
    }
    const jitter = secureJitter * 0.3 * baseDelay; // Add 0-30% jitter
    const reconnectDelay = baseDelay + jitter;
    const reconnectGeneration = this.disconnectGeneration;

    this._status = RelayStatus.RECONNECTING;
    const reconnectTimer = setTimeout(() => {
      // A cancelled callback can already be queued, and an older callback can
      // run after a replacement timer is installed. Only the currently owned
      // timer may mutate reconnect state.
      if (this.reconnectTimer !== reconnectTimer) return;
      this.reconnectTimer = null;
      // A cancelled timer may already be queued. Never reconnect after an
      // explicit disconnect, even if its callback still runs.
      if (reconnectGeneration !== this.disconnectGeneration) return;
      this.reconnectAttempts++;
      this.connect().catch((error) => {
        this.logger.error("Reconnection attempt failed", {
          attempt: this.reconnectAttempts,
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(this.url),
        });
        // The next reconnection will be scheduled in the connect() method's catch handler
      });
    }, reconnectDelay);
    this.reconnectTimer = reconnectTimer;
    maybeUnref(reconnectTimer);
  }

  /**
   * Cancel any scheduled reconnection attempt
   */
  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this._status === RelayStatus.RECONNECTING) {
      this._status = RelayStatus.DISCONNECTED;
    }
  }

  /**
   * Reset the reconnection attempt counter
   */
  private resetReconnectAttempts(): void {
    this.reconnectAttempts = 0;
    this.cancelReconnect();
  }

  /**
   * Enable or disable automatic reconnection
   */
  public setAutoReconnect(enable: boolean): void {
    this.autoReconnect = enable;

    // If disabling, cancel any pending reconnect and clear deferred recovery intent
    if (!enable) {
      this.pendingAutoReconnect = false;
      this.cancelReconnect();
    }
  }

  /**
   * Set the maximum number of reconnection attempts
   * @param max Maximum number of attempts (0 for unlimited)
   */
  public setMaxReconnectAttempts(max: number): void {
    if (max < 0) {
      throw new Error(
        "Maximum reconnect attempts must be a non-negative number",
      );
    }
    this.maxReconnectAttempts = max;
  }

  /**
   * Set the maximum delay between reconnection attempts
   * @param maxDelayMs Maximum delay in milliseconds
   */
  public setMaxReconnectDelay(maxDelayMs: number): void {
    if (maxDelayMs < 1000) {
      throw new Error("Maximum reconnect delay must be at least 1000ms");
    }
    this.maxReconnectDelay = maxDelayMs;
  }

  public on<E extends RelayEvent>(
    event: E,
    callback: RelayEventCallbacks[E],
  ): void {
    if (typeof callback !== "function") return;

    const existingCallbacks = this.eventHandlers[event];

    if (!existingCallbacks) {
      // If no array exists for this event type, create one with the new callback
      this.eventHandlers[event] = [callback] as RelayEventHandler[E];
    } else {
      // existingCallbacks is already correctly typed as RelayEventCallbacks[E][] | undefined by the corrected RelayEventHandler
      if (!existingCallbacks.includes(callback)) {
        existingCallbacks.push(callback);
      }
    }
  }

  public off<E extends RelayEvent>(
    event: E,
    callback: RelayEventCallbacks[E],
  ): void {
    if (typeof callback !== "function") return;

    const handlerOrArray = this.eventHandlers[event];

    if (!handlerOrArray) {
      // If undefined, no handlers registered for this event.
      return;
    }

    // First, check if the stored entry is a single function (user's identified scenario for robustness)
    // Note: Types suggest handlerOrArray should be an array if defined (RelayEventCallbacks[E][]).
    // This check handles potential state where it might erroneously be a single function.
    if (typeof handlerOrArray === "function") {
      if (handlerOrArray === callback) {
        delete this.eventHandlers[event];
      }
    }
    // Else, if it's an array (the expected scenario based on types and `on` method)
    else if (Array.isArray(handlerOrArray)) {
      const callbacksArray = handlerOrArray; // Can also rename to handlerOrArray if preferred
      const index = callbacksArray.indexOf(callback);
      if (index > -1) {
        callbacksArray.splice(index, 1);
      }

      if (callbacksArray.length === 0) {
        delete this.eventHandlers[event];
      }
    }
    // If handlerOrArray is defined but is neither a function nor an array (e.g., other object types),
    // this would be a highly unexpected state. Current behavior is to do nothing, which is safe.
  }

  public async publish(
    event: NostrEvent,
    options: PublishOptions = {},
  ): Promise<PublishResponse> {
    return this.sendClientMessage(["EVENT", event], options, event.id);
  }

  public async authenticate(
    authEvent: NostrEvent,
    options: PublishOptions = {},
  ): Promise<PublishResponse> {
    return this.sendClientMessage(
      ["AUTH", authEvent],
      { waitForAck: true, ...options },
      authEvent.id,
    );
  }

  private async sendClientMessage(
    message: NostrClientMessage,
    options: PublishOptions = {},
    ackEventId?: string,
  ): Promise<PublishResponse> {
    if (options.signal?.aborted) {
      return { success: false, reason: "aborted", relay: this.url };
    }
    if (!this.connected) {
      try {
        const connected = await this.connect({ signal: options.signal });
        if (!connected) {
          return {
            success: false,
            reason: options.signal?.aborted ? "aborted" : "connection_failed",
            relay: this.url,
          };
        }
      } catch (error) {
        const errorMsg =
          error instanceof Error ? error.message : "unknown error";
        return {
          success: false,
          reason: `connection_error: ${errorMsg}`,
          relay: this.url,
        };
      }
    }

    if (options.signal?.aborted) {
      return { success: false, reason: "aborted", relay: this.url };
    }

    if (
      !this.connected ||
      !this.ws ||
      this.ws.readyState !== WS_READY_STATE.OPEN
    ) {
      return { success: false, reason: "not_connected", relay: this.url };
    }

    try {
      if (options.waitForAck === false || !ackEventId) {
        this.ws.send(JSON.stringify(message));
        return { success: true, relay: this.url };
      }

      return new Promise<PublishResponse>((resolve) => {
        const timeout = options.timeout ?? 10000;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const extractErrorEventId = (error: unknown): string | undefined => {
          if (
            error &&
            typeof error === "object" &&
            "details" in error &&
            error.details &&
            typeof error.details === "object" &&
            "eventId" in error.details &&
            typeof error.details.eventId === "string"
          ) {
            return error.details.eventId;
          }

          if (
            error instanceof Error &&
            ackEventId &&
            error.message.includes(ackEventId)
          ) {
            return ackEventId;
          }

          return undefined;
        };

        const handleOk = (
          eventId: string,
          success: boolean,
          details: ParsedOkReason,
        ) => {
          if (eventId === ackEventId) {
            cleanup();
            resolve({
              success,
              reason: details.rawMessage,
              parsedReason: details,
              relay: this.url,
            });
          }
        };

        const handleError = (_: string, error: unknown) => {
          if (extractErrorEventId(error) !== ackEventId) {
            return;
          }

          cleanup();
          const errorMsg =
            error instanceof Error ? error.message : "unknown error";
          resolve({
            success: false,
            reason: `error: ${errorMsg}`,
            relay: this.url,
          });
        };

        const handleDisconnect = () => {
          cleanup();
          resolve({ success: false, reason: "disconnected", relay: this.url });
        };

        const handleAbort = () => {
          cleanup();
          resolve({ success: false, reason: "aborted", relay: this.url });
        };

        const cleanup = () => {
          this.off(RelayEvent.OK, handleOk);
          this.off(RelayEvent.Error, handleError);
          this.off(RelayEvent.Disconnect, handleDisconnect);
          options.signal?.removeEventListener("abort", handleAbort);
          if (timeoutId) clearTimeout(timeoutId);
          timeoutId = null;
        };

        this.on(RelayEvent.OK, handleOk);
        this.on(RelayEvent.Error, handleError);
        this.on(RelayEvent.Disconnect, handleDisconnect);
        if (options.signal) {
          if (options.signal.aborted) {
            handleAbort();
            return;
          }
          options.signal.addEventListener("abort", handleAbort, { once: true });
        }

        timeoutId = setTimeout(() => {
          cleanup();
          resolve({ success: false, reason: "timeout", relay: this.url });
        }, timeout);

        try {
          this.ws!.send(JSON.stringify(message));
        } catch (error) {
          cleanup();
          const errorMsg =
            error instanceof Error ? error.message : "unknown error";
          resolve({
            success: false,
            reason: `error: ${errorMsg}`,
            relay: this.url,
          });
        }
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "unknown error";
      this.logger.error("Failed to send relay message", {
        failureType: diagnosticFailureType(error),
        relay: safeRelayDiagnostic(this.url),
      });
      return {
        success: false,
        reason: `error: ${errorMessage}`,
        relay: this.url,
      };
    }
  }

  public subscribe(
    filters: Filter[],
    onEvent: (event: NostrEvent) => void,
    onEOSE?: () => void,
    options: SubscriptionOptions = {},
  ): string {
    // Generate cryptographically secure subscription ID
    const id = secureRandomHex(16);

    // Validate filters before proceeding
    const fieldsToValidate: (keyof Filter)[] = ["ids", "authors", "#e", "#p"];
    for (const filter of filters) {
      for (const field of fieldsToValidate) {
        const values = filter[field] as unknown; // Type assertion needed as Filter has [key: string]: unknown
        if (Array.isArray(values)) {
          for (const item of values) {
            if (!this._isValidNip01FilterIdentifier(item)) {
              const fieldName = field as string;
              throw new NostrValidationError(
                `Invalid NIP-01 filter value for '${fieldName}': item '${item}' is not a 1-64 character lowercase hex string.`,
                fieldName,
                filter,
              );
            }
          }
        }
      }
    }

    const subscription: Subscription = {
      id,
      filters,
      onEvent,
      onEOSE,
      options,
    };

    if (options.autoClose && options.eoseTimeout && options.eoseTimeout > 0) {
      subscription.eoseTimer = setTimeout(() => {
        this.unsubscribe(id);
      }, options.eoseTimeout);
      maybeUnref(subscription.eoseTimer);
    }

    this.subscriptions.set(id, subscription);
    this.eventStore.initializeBuffer(id);

    if (this.connected && this.ws) {
      const message: NostrReqMessage = ["REQ", id, ...filters];
      try {
        this.ws.send(JSON.stringify(message));
      } catch (error) {
        if (subscription.eoseTimer) {
          clearTimeout(subscription.eoseTimer);
        }
        this.subscriptions.delete(id);
        this.eventStore.deleteBuffer(id);
        throw error;
      }
    }

    return id;
  }

  public unsubscribe(id: string): void {
    const subscription = this.subscriptions.get(id);
    if (!subscription) return;
    if (subscription.eoseTimer) {
      clearTimeout(subscription.eoseTimer);
    }
    this.subscriptions.delete(id);
    this.eventStore.deleteBuffer(id);
    this.pendingEoseSubscriptions.delete(id);
    this.pendingValidationCounts.delete(id);
    notifyRelayUnsubscribe(this, id);

    if (this.connected && this.ws) {
      const message: NostrCloseMessage = ["CLOSE", id];
      this.ws.send(JSON.stringify(message));
    }
  }

  private handleMessage(data: unknown[]): void {
    if (!Array.isArray(data)) return;

    const [type, ...rest] = data;

    switch (type) {
      case "EVENT": {
        const [subscriptionId, event] = rest;

        if (typeof subscriptionId !== "string") {
          this.triggerEvent(
            RelayEvent.Error,
            this.url,
            new Error("Invalid subscription identifier in EVENT message"),
          );
          break;
        }

        const subscriptionAtIngress = this.subscriptions.get(subscriptionId);
        if (!subscriptionAtIngress) break;
        const attemptAtIngress = this.connectionAttempt;

        this.incrementPendingValidation(subscriptionId);

        this.validateInboundEvent(event)
          .then((validatedEvent) => {
            if (
              attemptAtIngress !== this.connectionAttempt ||
              this.subscriptions.get(subscriptionId) !== subscriptionAtIngress
            ) {
              return;
            }
            this.processValidatedEvent(validatedEvent, subscriptionId);
          })
          .catch((error) => {
            if (attemptAtIngress !== this.connectionAttempt) return;
            this.triggerEvent(
              RelayEvent.Error,
              this.url,
              new Error(
                `Validation error: ${error instanceof Error ? error.message : "unknown error"}`,
              ),
            );
          })
          .finally(() => {
            if (attemptAtIngress === this.connectionAttempt) {
              this.decrementPendingValidation(subscriptionId);
            }
          });

        break;
      }
      case "EOSE": {
        const [subscriptionId] = rest;

        // Flush the buffer for this subscription immediately on EOSE
        if (typeof subscriptionId === "string") {
          this.markEosePending(subscriptionId);
        }
        break;
      }
      case "NOTICE": {
        const [notice] = rest;
        // Ensure notice is a string
        const noticeStr =
          typeof notice === "string" ? notice : String(notice || "");
        this.triggerEvent(RelayEvent.Notice, this.url, noticeStr);
        break;
      }
      case "OK": {
        const [eventId, success, rawMessageUntyped] = rest;

        // Ensure all params are of the correct type
        const eventIdStr =
          typeof eventId === "string" ? eventId : String(eventId || "");
        const successBool = Boolean(success);

        // Parse the raw message for NIP-20 prefixes
        const rawMessageStr =
          typeof rawMessageUntyped === "string" ? rawMessageUntyped : undefined;
        const parsedDetails = this.parseOkMessage(rawMessageStr);

        this.triggerEvent(
          RelayEvent.OK,
          eventIdStr,
          successBool,
          parsedDetails,
        );
        break;
      }
      case "CLOSED": {
        const [subscriptionId, message] = rest;
        // Ensure both params are strings
        const subIdStr =
          typeof subscriptionId === "string"
            ? subscriptionId
            : String(subscriptionId || "");
        const messageStr =
          typeof message === "string" ? message : String(message || "");

        // Clean up subscription state and pending buffers BEFORE emitting Closed
        // so listeners immediately observe the subscription as removed.
        if (typeof subscriptionId === "string") {
          const subscription = this.subscriptions.get(subscriptionId);
          if (subscription?.eoseTimer) {
            clearTimeout(subscription.eoseTimer);
            subscription.eoseTimer = undefined;
          }
          this.subscriptions.delete(subscriptionId);
          this.eventStore.deleteBuffer(subscriptionId);
          this.pendingEoseSubscriptions.delete(subscriptionId);
          this.pendingValidationCounts.delete(subscriptionId);
        }
        this.triggerEvent(RelayEvent.Closed, subIdStr, messageStr);
        break;
      }
      case "AUTH": {
        const [challenge] = rest;
        if (typeof challenge === "string") {
          this.triggerEvent(RelayEvent.Auth, challenge);
        } else {
          this.triggerEvent(
            RelayEvent.Error,
            this.url,
            new Error(`Invalid AUTH challenge: ${JSON.stringify(challenge)}`),
          );
        }
        break;
      }
      default:
        // Unknown message type, ignore or log
        this.logger.warn("Unknown relay message type", {
          itemCount: rest.length,
          messageType: "unknown",
          relay: safeRelayDiagnostic(this.url),
        });
        break;
    }
  }

  /**
   * Process a validated event - called only after Relay ingress validation
   */
  private processValidatedEvent(
    event: NostrEvent,
    subscriptionId: string,
  ): void {
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) return;

    // Process replaceable events (kinds 0, 3, 10000-19999)
    if (
      event.kind === 0 ||
      event.kind === 3 ||
      (event.kind >= 10000 && event.kind < 20000)
    ) {
      this.processReplaceableEvent(event);
    }
    // Process addressable events (kinds 30000-39999) - using else to make them mutually exclusive
    else if (event.kind >= 30000 && event.kind < 40000) {
      this.processAddressableEvent(event);
    }

    this.addToEventBuffer(subscriptionId, event);
    this.maybeFinalizeEOSE(subscriptionId);
  }

  private validateInboundEvent(event: unknown): Promise<NostrEvent> {
    return validateRelayIngressEvent(event, {
      validateKindRange: true,
      validateRelayTagReferences: true,
      requireNip46PTag: true,
      maxFutureTimestampDrift: this.maxFutureTimestampDrift,
      maxPastTimestampDrift: this.maxPastTimestampDrift,
    });
  }

  // Use a type-safe approach with overloads for each event type
  private triggerEvent(
    event: RelayEvent.Connect | RelayEvent.Disconnect,
    url: string,
  ): void;
  private triggerEvent(
    event: RelayEvent.Error,
    url: string,
    error: unknown,
  ): void;
  private triggerEvent(
    event: RelayEvent.Notice,
    url: string,
    notice: string,
  ): void;
  private triggerEvent(
    event: RelayEvent.OK,
    eventId: string,
    success: boolean,
    details: ParsedOkReason,
  ): void;
  private triggerEvent(
    event: RelayEvent.Closed,
    subscriptionId: string,
    message: string,
  ): void;
  private triggerEvent(event: RelayEvent.Auth, challenge: string): void;
  private triggerEvent(event: RelayEvent, ...args: unknown[]): void {
    const callbacks = this.eventHandlers[event];

    if (callbacks && Array.isArray(callbacks)) {
      const snapshot = [...callbacks];
      snapshot.forEach((callback) => {
        if (typeof callback === "function") {
          try {
            // Directly call the callback with the spread arguments.
            // The type assertion in Relay.on ensures the callback matches the event.
            (callback as (...args: unknown[]) => void)(...args);
          } catch (e) {
            this.logger.error("Relay callback failed", {
              event,
              failureType: diagnosticFailureType(e),
              relay: safeRelayDiagnostic(this.url),
            });
          }
        }
      });
    }
  }

  /**
   * Set connection timeout in milliseconds
   * @param timeout Timeout in milliseconds
   */
  public setConnectionTimeout(timeout: number): void {
    if (timeout < 0) {
      throw new Error("Connection timeout must be a positive number");
    }
    this.connectionTimeout = timeout;
  }

  /**
   * Get the current connection timeout in milliseconds
   */
  public getConnectionTimeout(): number {
    return this.connectionTimeout;
  }

  /**
   * Get all subscription IDs for this relay
   * @returns A Set containing all active subscription IDs
   */
  public getSubscriptionIds(): Set<string> {
    return new Set(this.subscriptions.keys());
  }

  /**
   * Get the current buffer flush delay in milliseconds
   */
  public getBufferFlushDelay(): number {
    return this.bufferFlushDelay;
  }

  /**
   * Set up the interval to flush event buffers
   */
  private setupBufferFlush(): void {
    // Clear any existing interval just in case
    this.clearBufferFlush();

    // Set up a new interval to flush event buffers periodically
    this.bufferFlushInterval = setInterval(() => {
      this.flushAllBuffers();
    }, this.bufferFlushDelay);
    maybeUnref(this.bufferFlushInterval);
  }

  /**
   * Clear the buffer flush interval
   */
  private clearBufferFlush(): void {
    if (this.bufferFlushInterval) {
      clearInterval(this.bufferFlushInterval);
      this.bufferFlushInterval = null;
    }
  }

  /**
   * Flush all event buffers for all subscriptions
   */
  private flushAllBuffers(): void {
    for (const subscriptionId of this.eventStore.bufferIds()) {
      this.flushSubscriptionBuffer(subscriptionId);
    }
  }

  private incrementPendingValidation(subscriptionId: string): void {
    const current = this.pendingValidationCounts.get(subscriptionId) ?? 0;
    this.pendingValidationCounts.set(subscriptionId, current + 1);
  }

  private decrementPendingValidation(subscriptionId: string): void {
    const current = this.pendingValidationCounts.get(subscriptionId) ?? 0;
    const next = Math.max(current - 1, 0);
    if (next === 0) {
      this.pendingValidationCounts.delete(subscriptionId);
      if (!this.pendingEoseSubscriptions.has(subscriptionId)) {
        this.flushSubscriptionBuffer(subscriptionId);
      }
    } else {
      this.pendingValidationCounts.set(subscriptionId, next);
    }
    this.maybeFinalizeEOSE(subscriptionId);
  }

  private markEosePending(subscriptionId: string): void {
    this.pendingEoseSubscriptions.add(subscriptionId);
    this.maybeFinalizeEOSE(subscriptionId);
  }

  private maybeFinalizeEOSE(subscriptionId: string): void {
    if (!this.pendingEoseSubscriptions.has(subscriptionId)) {
      return;
    }
    const pending = this.pendingValidationCounts.get(subscriptionId) ?? 0;
    if (pending > 0) {
      return;
    }

    this.flushSubscriptionBuffer(subscriptionId);

    const subscription = this.subscriptions.get(subscriptionId);
    if (subscription) {
      if (subscription.onEOSE) {
        subscription.onEOSE();
      }
      if (subscription.options?.autoClose) {
        this.unsubscribe(subscriptionId);
      }
    }

    this.pendingEoseSubscriptions.delete(subscriptionId);
  }

  /**
   * Flush the event buffer for a specific subscription
   */
  private flushSubscriptionBuffer(subscriptionId: string): void {
    const events = this.eventStore.drainBuffer(subscriptionId);
    if (events.length === 0) return;

    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) {
      return;
    }

    // Process all events
    for (const event of events) {
      try {
        subscription.onEvent(event);
      } catch (error) {
        this.logger.error("Subscription handler failed", {
          failureType: diagnosticFailureType(error),
          subscriptionId,
        });
      }
    }
  }

  // Add event to buffer with memory limits
  private addToEventBuffer(subscriptionId: string, event: NostrEvent): void {
    this.eventStore.addToBuffer(subscriptionId, event);
  }

  // Process replaceable event with memory limits
  private processReplaceableEvent(event: NostrEvent): void {
    this.eventStore.storeReplaceable(event);
  }

  // Process addressable event with memory limits
  private processAddressableEvent(event: NostrEvent): void {
    this.eventStore.storeAddressable(event);
  }

  // Update getLatestReplaceableEvent to use access tracking
  public getLatestReplaceableEvent(
    pubkey: string,
    kind: number,
  ): NostrEvent | undefined {
    return this.eventStore.getReplaceable(pubkey, kind);
  }

  // Update getLatestAddressableEvent to use access tracking
  public getLatestAddressableEvent(
    kind: number,
    pubkey: string,
    dTagValue: string = "",
  ): NostrEvent | undefined {
    return this.eventStore.getAddressable(kind, pubkey, dTagValue);
  }

  /**
   * Get all addressable events for a specific pubkey
   *
   * @param pubkey The public key of the user
   * @returns Array of addressable events
   */
  public getAddressableEventsByPubkey(pubkey: string): NostrEvent[] {
    return this.eventStore.getAddressableByPubkey(pubkey);
  }

  /**
   * Get all addressable events for a specific kind
   *
   * @param kind The kind of event to retrieve (30000-39999)
   * @returns Array of addressable events
   */
  public getAddressableEventsByKind(kind: number): NostrEvent[] {
    return this.eventStore.getAddressableByKind(kind);
  }

  // Helper function to parse NIP-20 prefixes from OK messages
  private parseOkMessage(rawMessage?: string): ParsedOkReason {
    const result: ParsedOkReason = {
      rawMessage: rawMessage || "",
      message: rawMessage || "", // Default to full message if no prefix
    };

    if (rawMessage) {
      for (const nipPrefix of Object.values(NIP20Prefix)) {
        if (rawMessage.startsWith(nipPrefix)) {
          result.prefix = nipPrefix;
          result.message = rawMessage.substring(nipPrefix.length).trimStart();
          break;
        }
      }
    }
    return result;
  }

  // New private helper method for validating NIP-01 filter identifiers (1–64 lowercase hex)
  private _isValidNip01FilterIdentifier(value: unknown): value is string {
    return (
      typeof value === "string" &&
      value.length >= 1 &&
      value.length <= 64 &&
      /^[0-9a-f]+$/.test(value)
    );
  }
}
