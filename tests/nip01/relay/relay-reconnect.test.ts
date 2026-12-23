/**
 * Tests for Relay Reconnection functionality
 */

import { Relay, RelayEvent, RelayStatus } from "../../../src/index.js";
import { scheduleRelayReconnect } from "../../../src/testing/index.js";
import { RelayConnectionOptions } from "../../../src/types/protocol.js";

// Mock WebSocket
// Suppress console output during tests
vi.spyOn(console, "log").mockImplementation(() => {});
vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

describe("Relay: Reconnection Configuration", () => {
  // Store created relays to clean up after tests
  const relays: Relay[] = [];

  afterEach(() => {
    // Clean up relays created during tests
    relays.forEach((relay) => relay.disconnect());
    relays.length = 0;

    // Clear all mocks
    vi.clearAllMocks();
  });

  afterAll(() => {
    // Restore console functionality
    vi.restoreAllMocks();
  });

  // Helper to create a relay and track it for cleanup
  function createRelay(
    url: string,
    options: RelayConnectionOptions = {},
  ): Relay {
    const relay = new Relay(url, options);
    relays.push(relay);
    return relay;
  }

  function captureReconnectTimers(): {
    callbacks: Array<() => void>;
    delays: number[];
    restore(): void;
  } {
    const callbacks: Array<() => void> = [];
    const delays: number[] = [];
    const timeoutSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback: TimerHandler, delay?: number) => {
        const timer = { unref: () => timer } as unknown as NodeJS.Timeout;
        callbacks.push(callback as () => void);
        delays.push(delay ?? 0);
        return timer;
      });
    return {
      callbacks,
      delays,
      restore: () => timeoutSpy.mockRestore(),
    };
  }

  test("applies constructor reconnection limits and capped delay", () => {
    const options: RelayConnectionOptions = {
      autoReconnect: true,
      maxReconnectAttempts: 2,
      maxReconnectDelay: 1500,
    };
    const timers = captureReconnectTimers();
    const relay = createRelay("wss://test.relay", options);
    const connectSpy = vi.spyOn(relay, "connect").mockResolvedValue(true);

    try {
      scheduleRelayReconnect(relay);
      timers.callbacks[0]();
      scheduleRelayReconnect(relay);
      timers.callbacks[1]();
      scheduleRelayReconnect(relay);

      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(timers.callbacks).toHaveLength(2);
      expect(timers.delays[1]).toBeGreaterThanOrEqual(1500);
      expect(timers.delays[1]).toBeLessThanOrEqual(1950);
    } finally {
      connectSpy.mockRestore();
      timers.restore();
    }
  });

  test("applies reconnect limit and delay changes to scheduling behavior", () => {
    const relay = createRelay("wss://test.relay");
    const timers = captureReconnectTimers();
    const connectSpy = vi.spyOn(relay, "connect").mockResolvedValue(true);

    try {
      relay.setMaxReconnectAttempts(2);
      relay.setMaxReconnectDelay(1200);
      scheduleRelayReconnect(relay);
      timers.callbacks[0]();
      scheduleRelayReconnect(relay);
      timers.callbacks[1]();
      scheduleRelayReconnect(relay);

      expect(connectSpy).toHaveBeenCalledTimes(2);
      expect(timers.callbacks).toHaveLength(2);
      expect(timers.delays[1]).toBeGreaterThanOrEqual(1200);
      expect(timers.delays[1]).toBeLessThanOrEqual(1560);
    } finally {
      connectSpy.mockRestore();
      timers.restore();
    }
  });

  test("should validate max reconnect attempts (non-negative)", () => {
    const relay = createRelay("wss://test.relay");

    // Attempt to set an invalid value
    expect(() => {
      relay.setMaxReconnectAttempts(-1);
    }).toThrow(/non-negative/);
  });

  test("should validate max reconnect delay (minimum 1000ms)", () => {
    const relay = createRelay("wss://test.relay");

    // Attempt to set an invalid value
    expect(() => {
      relay.setMaxReconnectDelay(500);
    }).toThrow(/at least 1000ms/);
  });

  test("disabling auto-reconnect cancels an already queued attempt", () => {
    const relay = createRelay("wss://test.relay");
    const queuedReconnects: Array<() => void> = [];
    const timeoutSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback: TimerHandler) => {
        const timer = { unref: () => timer } as unknown as NodeJS.Timeout;
        queuedReconnects.push(callback as () => void);
        return timer;
      });
    const connectSpy = vi.spyOn(relay, "connect").mockResolvedValue(true);

    try {
      scheduleRelayReconnect(relay);
      relay.setAutoReconnect(false);
      queuedReconnects[0]();

      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
      timeoutSpy.mockRestore();
    }
  });

  test("ignores stale queued callbacks without losing the replacement attempt", () => {
    const relay = createRelay("wss://test.relay");
    const queuedReconnects: Array<() => void> = [];
    const timeoutSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((callback: TimerHandler) => {
        const timer = {
          unref: () => timer,
        } as unknown as NodeJS.Timeout;
        queuedReconnects.push(callback as () => void);
        return timer;
      });
    const connectSpy = vi.spyOn(relay, "connect").mockResolvedValue(true);

    try {
      scheduleRelayReconnect(relay);
      relay.disconnect();
      scheduleRelayReconnect(relay);

      queuedReconnects[0]();
      expect(connectSpy).not.toHaveBeenCalled();

      queuedReconnects[1]();
      expect(connectSpy).toHaveBeenCalledTimes(1);

      scheduleRelayReconnect(relay);
      relay.disconnect();
      queuedReconnects[2]();
      expect(connectSpy).toHaveBeenCalledTimes(1);
    } finally {
      connectSpy.mockRestore();
      timeoutSpy.mockRestore();
    }
  });

  test("setAutoReconnect(false) transitions RECONNECTING back to DISCONNECTED", async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const sockets: Array<{
        readyState: number;
        onopen: (() => void) | null;
        onclose: (() => void) | null;
        onerror: ((err: unknown) => void) | null;
        onmessage: ((msg: unknown) => void) | null;
        send(): void;
        close(): void;
        terminate(): void;
      }> = [];

      class FakeWS {
        readyState = 0;
        onopen: (() => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: ((err: unknown) => void) | null = null;
        onmessage: ((msg: unknown) => void) | null = null;
        constructor() {
          attempts += 1;
          sockets.push(this);
          if (attempts === 1) {
            queueMicrotask(() => {
              this.readyState = 1;
              this.onopen?.();
            });
          }
        }
        send() {}
        close() {
          this.readyState = 3;
        }
        terminate() {
          this.readyState = 3;
        }
      }

      const relay = createRelay("wss://reconnecting-disable.example.com", {
        autoReconnect: true,
        maxReconnectDelay: 1000,
        webSocket: FakeWS as unknown as typeof WebSocket,
      });

      expect(await relay.connect()).toBe(true);
      sockets[0].readyState = 3;
      sockets[0].onclose?.();
      expect(relay.status).toBe(RelayStatus.RECONNECTING);

      relay.setAutoReconnect(false);
      expect(relay.status).toBe(RelayStatus.DISCONNECTED);

      await vi.advanceTimersByTimeAsync(2000);
      expect(relay.status).toBe(RelayStatus.DISCONNECTED);
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("setAutoReconnect(false) clears deferred recovery intent while preserving aborted listener retries when enabled", async () => {
    vi.useFakeTimers();
    try {
      // Case 1: disabling autoReconnect inside Disconnect clears deferred intent
      {
        let attempts = 0;
        const sockets: FakeWS[] = [];

        class FakeWS {
          readyState = 0;
          onopen: (() => void) | null = null;
          onclose: (() => void) | null = null;
          onerror: ((err: unknown) => void) | null = null;
          onmessage: ((msg: unknown) => void) | null = null;
          constructor() {
            attempts += 1;
            sockets.push(this);
            if (attempts === 1) {
              queueMicrotask(() => {
                this.readyState = 1;
                this.onopen?.();
              });
            }
          }
          send() {}
          close() {
            this.readyState = 3;
          }
          terminate() {
            this.readyState = 3;
          }
        }

        const relay = createRelay("wss://disable-deferred.example.com", {
          autoReconnect: true,
          maxReconnectDelay: 1000,
          webSocket: FakeWS as unknown as typeof WebSocket,
        });
        relay.on(RelayEvent.Disconnect, () => relay.setAutoReconnect(false));

        expect(await relay.connect()).toBe(true);
        sockets[0].readyState = 3;
        sockets[0].onclose?.();

        relay.setAutoReconnect(true);
        const ac = new AbortController();
        const manual = relay.connect({ signal: ac.signal });
        ac.abort();
        expect(await manual).toBe(false);
        expect(relay.status).toBe(RelayStatus.DISCONNECTED);

        await vi.advanceTimersByTimeAsync(2000);
        expect(relay.status).toBe(RelayStatus.DISCONNECTED);
        expect(attempts).toBe(2);
      }

      // Case 2: aborting a Disconnect-listener retry while autoReconnect stays enabled still recovers
      {
        let attempts = 0;
        const sockets: FakeWS[] = [];
        const ac = new AbortController();
        let listenerRetry: Promise<boolean> | null = null;

        class FakeWS {
          readyState = 0;
          onopen: (() => void) | null = null;
          onclose: (() => void) | null = null;
          onerror: ((err: unknown) => void) | null = null;
          onmessage: ((msg: unknown) => void) | null = null;
          constructor() {
            attempts += 1;
            sockets.push(this);
            if (attempts === 1 || attempts === 3) {
              queueMicrotask(() => {
                this.readyState = 1;
                this.onopen?.();
              });
            }
          }
          send() {}
          close() {
            this.readyState = 3;
          }
          terminate() {
            this.readyState = 3;
          }
        }

        const relay = createRelay("wss://preserve-deferred.example.com", {
          autoReconnect: true,
          maxReconnectDelay: 1000,
          webSocket: FakeWS as unknown as typeof WebSocket,
        });
        const retryOnce = () => {
          relay.off(RelayEvent.Disconnect, retryOnce);
          listenerRetry = relay.connect({ signal: ac.signal });
        };
        relay.on(RelayEvent.Disconnect, retryOnce);

        expect(await relay.connect()).toBe(true);
        sockets[0].readyState = 3;
        sockets[0].onclose?.();
        ac.abort();
        expect(await listenerRetry).toBe(false);
        expect(relay.status).toBe(RelayStatus.RECONNECTING);

        await vi.advanceTimersByTimeAsync(2000);
        expect(relay.status).toBe(RelayStatus.CONNECTED);
        expect(attempts).toBe(3);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("manual connect() during backoff cancels the queued timer without burning retry budget or blocking abort", async () => {
    vi.useFakeTimers();
    try {
      // (1) Budget preserved for retry after manual connect fails
      {
        let attempts = 0;
        const sockets: FakeWS[] = [];

        class FakeWS {
          readyState = 0;
          onopen: (() => void) | null = null;
          onclose: (() => void) | null = null;
          onerror: ((err: unknown) => void) | null = null;
          onmessage: ((msg: unknown) => void) | null = null;
          constructor() {
            attempts += 1;
            sockets.push(this);
            if (attempts === 1 || attempts === 3) {
              queueMicrotask(() => {
                this.readyState = 1;
                this.onopen?.();
              });
            }
          }
          send() {}
          close() {
            this.readyState = 3;
          }
          terminate() {
            this.readyState = 3;
          }
        }

        const relay = createRelay("wss://backoff-budget.example.com", {
          autoReconnect: true,
          maxReconnectAttempts: 1,
          maxReconnectDelay: 1000,
          webSocket: FakeWS as unknown as typeof WebSocket,
        });

        expect(await relay.connect()).toBe(true);
        sockets[0].readyState = 3;
        sockets[0].onclose?.();
        expect(relay.status).toBe(RelayStatus.RECONNECTING);

        const manual = relay.connect();
        await vi.advanceTimersByTimeAsync(2000);
        expect(attempts).toBe(2);

        sockets[1].onerror?.(new Error("network down"));
        expect(await manual).toBe(false);
        expect(relay.status).toBe(RelayStatus.RECONNECTING);

        await vi.advanceTimersByTimeAsync(2000);
        expect(relay.status).toBe(RelayStatus.CONNECTED);
        expect(attempts).toBe(3);
      }

      // (2) Old timer does not hijack a manual connect({ signal }) when autoReconnect is disabled
      {
        let attempts = 0;
        const sockets: FakeWS[] = [];

        class FakeWS {
          readyState = 0;
          onopen: (() => void) | null = null;
          onclose: (() => void) | null = null;
          onerror: ((err: unknown) => void) | null = null;
          onmessage: ((msg: unknown) => void) | null = null;
          constructor() {
            attempts += 1;
            sockets.push(this);
            if (attempts === 1) {
              queueMicrotask(() => {
                this.readyState = 1;
                this.onopen?.();
              });
            }
          }
          send() {}
          close() {
            this.readyState = 3;
          }
          terminate() {
            this.readyState = 3;
          }
        }

        const relay = createRelay("wss://backoff-abort.example.com", {
          autoReconnect: true,
          maxReconnectDelay: 1000,
          connectionTimeout: 10000,
          webSocket: FakeWS as unknown as typeof WebSocket,
        });

        expect(await relay.connect()).toBe(true);
        sockets[0].readyState = 3;
        sockets[0].onclose?.();

        const ac = new AbortController();
        const manual = relay.connect({ signal: ac.signal });
        await vi.advanceTimersByTimeAsync(2000);

        relay.setAutoReconnect(false);
        ac.abort();
        expect(await manual).toBe(false);
        expect(relay.status).toBe(RelayStatus.DISCONNECTED);
        expect(sockets[1].readyState).toBe(3);
        expect(attempts).toBe(2);
      }

      // (3) Aborting a backoff-preempting connect({ signal }) restores RECONNECTING and recovers
      {
        let attempts = 0;
        const sockets: FakeWS[] = [];

        class FakeWS {
          readyState = 0;
          onopen: (() => void) | null = null;
          onclose: (() => void) | null = null;
          onerror: ((err: unknown) => void) | null = null;
          onmessage: ((msg: unknown) => void) | null = null;
          constructor() {
            attempts += 1;
            sockets.push(this);
            if (attempts === 1 || attempts === 3) {
              queueMicrotask(() => {
                this.readyState = 1;
                this.onopen?.();
              });
            }
          }
          send() {}
          close() {
            this.readyState = 3;
          }
          terminate() {
            this.readyState = 3;
          }
        }

        const relay = createRelay("wss://backoff-reschedule.example.com", {
          autoReconnect: true,
          maxReconnectDelay: 1000,
          webSocket: FakeWS as unknown as typeof WebSocket,
        });

        expect(await relay.connect()).toBe(true);
        sockets[0].readyState = 3;
        sockets[0].onclose?.();

        const ac = new AbortController();
        const manual = relay.connect({ signal: ac.signal });
        ac.abort();
        expect(await manual).toBe(false);
        expect(relay.status).toBe(RelayStatus.RECONNECTING);

        await vi.advanceTimersByTimeAsync(2000);
        expect(relay.status).toBe(RelayStatus.CONNECTED);
        expect(attempts).toBe(3);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
