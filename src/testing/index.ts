/**
 * Test support for integration suites and runnable examples.
 *
 * Uses the in-memory WebSocket transport when `ws` is not installed (or on port 0
 * fallback) and real TCP listeners when the optional peer dependency `ws` is present.
 * Not intended for production relay hosting.
 */
export { NostrRelay } from "../utils/ephemeral-relay.js";
export type {
  NostrRelayFaultOptions,
  NostrRelayOptions,
} from "../utils/ephemeral-relay.js";
export {
  dispatchNip47ClientResponse,
  dispatchNip47ServiceRequest,
  dispatchRelayMessage,
  getRelaySocket,
  installPoolTestRelay,
  installNip46ClientEngineLifecycleHooks,
  installRelaySocket,
  invokeNip46BunkerConnect,
  replaceNip46RateLimiterDestroy,
  replaceNip47CapabilityDiscoveryWait,
  replaceNip47RequestSender,
  replaceRelayInboundValidator,
  scheduleRelayReconnect,
  waitForRelayValidation,
} from "./behavior-controls.js";
export type {
  NIP46ClientEngineLifecycleHooks,
  NIP47RequestSender,
  NostrTestRelay,
  RelayTestSocket,
} from "./behavior-controls.js";

import type {
  RelayEvent,
  RelayEventCallbacks,
  RelayInterface,
} from "../types/nostr.js";

/**
 * Framework-neutral callable used by relay test doubles. Test doubles need a
 * deliberately permissive parameter list so specifically typed functions and
 * framework mocks remain assignable under strict function variance.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RelayTestMock = (...args: any[]) => unknown;

/**
 * Relay test state for consumers that need to replace public relay methods and
 * capture callbacks without depending on one test framework's mock types.
 */
export interface RelayTestContext {
  /** The relay instance being tested. */
  relay: RelayInterface;
  /** Original methods or properties replaced by the test. */
  originals: {
    ws?: WebSocket | null;
    on?: <E extends RelayEvent>(
      event: E,
      callback: RelayEventCallbacks[E],
    ) => void;
    off?: <E extends RelayEvent>(
      event: E,
      callback: RelayEventCallbacks[E],
    ) => void;
  };
  /** Framework-neutral test doubles. */
  mocks: {
    send?: RelayTestMock;
    connect?: RelayTestMock;
    disconnect?: RelayTestMock;
    handlers?: {
      [key in RelayEvent]?: RelayTestMock;
    };
  };
  /** Callbacks captured from event registrations. */
  capturedCallbacks: {
    [E in RelayEvent]?: RelayEventCallbacks[E][];
  };
  /** Options passed to the relay under test. */
  options?: {
    connectionTimeout?: number;
    bufferFlushDelay?: number;
    autoReconnect?: boolean;
    maxReconnectAttempts?: number;
    maxReconnectDelay?: number;
  };
}
