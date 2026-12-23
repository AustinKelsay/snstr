import {
  getWebSocketImplementation,
  notifyRelayDisconnectObservers,
  registerRelayDisconnectObserver,
  resetWebSocketImplementation,
  useWebSocketImplementation,
} from "../../src/utils/websocket.js";

type WebSocketCtorTest = {
  new (...args: unknown[]): unknown;
  prototype: Record<string, unknown>;
};

let originalRuntimeWebSocket: unknown;

function createMockWebSocket(options: {
  hasBinaryTypeSetter: boolean;
  label: string;
}): WebSocketCtorTest {
  class MockWebSocket {
    public static label = options.label;
    public binaryTypeValue: string = "blob";

    send(): void {
      /* no-op */
    }

    close(): void {
      /* no-op */
    }
  }

  Object.defineProperty(MockWebSocket.prototype, "binaryType", {
    configurable: true,
    enumerable: true,
    get(this: MockWebSocket) {
      return this.binaryTypeValue;
    },
    ...(options.hasBinaryTypeSetter
      ? {
          set(this: MockWebSocket, value: string) {
            this.binaryTypeValue = value;
          },
        }
      : {}),
  });

  return MockWebSocket as unknown as WebSocketCtorTest;
}

beforeEach(() => {
  // Capture the runtime global WebSocket so each test can safely mutate it.
  originalRuntimeWebSocket = (globalThis as Record<string, unknown>).WebSocket;
});

afterEach(() => {
  // Always restore the runtime global WebSocket to avoid leakage between tests,
  // even if a test throws before it can clean up.
  (globalThis as Record<string, unknown>).WebSocket = originalRuntimeWebSocket;

  // Restore module-selected default after each test to avoid test leakage.
  resetWebSocketImplementation();
});

describe("utils/websocket", () => {
  test("returns a default implementation when available", () => {
    const implementation = getWebSocketImplementation();
    expect(implementation).toBeDefined();
  });

  test("useWebSocketImplementation overrides the current implementation", () => {
    const customWS = createMockWebSocket({
      hasBinaryTypeSetter: true,
      label: "custom",
    });

    useWebSocketImplementation(customWS as unknown as typeof WebSocket);

    expect(getWebSocketImplementation()).toBe(customWS);
  });

  test("resetWebSocketImplementation picks up runtime global WebSocket changes", () => {
    const runtimeWS = createMockWebSocket({
      hasBinaryTypeSetter: true,
      label: "runtime",
    });

    (globalThis as Record<string, unknown>).WebSocket =
      runtimeWS as unknown as typeof WebSocket;

    resetWebSocketImplementation();

    expect(getWebSocketImplementation()).toBe(runtimeWS);
  });

  test("throws when implementation is explicitly unset", () => {
    useWebSocketImplementation(undefined as unknown as typeof WebSocket);

    expect(() => getWebSocketImplementation()).toThrow(
      "WebSocket implementation not available. Use Node >= 22, a browser/Edge runtime with global WebSocket, or pass a custom `webSocket` option.",
    );
  });

  test("notifies every Relay disconnect observer when one observer throws", () => {
    const firstObserver = vi.fn(() => {
      throw new Error("observer failed");
    });
    const secondObserver = vi.fn();
    const unregisterFirst = registerRelayDisconnectObserver(
      "ws://127.0.0.1:45103",
      firstObserver,
    );
    const unregisterSecond = registerRelayDisconnectObserver(
      "ws://127.0.0.1:45103/",
      secondObserver,
    );

    try {
      expect(() =>
        notifyRelayDisconnectObservers("ws://127.0.0.1:45103"),
      ).not.toThrow();
      expect(firstObserver).toHaveBeenCalledTimes(1);
      expect(secondObserver).toHaveBeenCalledTimes(1);

      notifyRelayDisconnectObservers("ws://127.0.0.1:45103");
      expect(firstObserver).toHaveBeenCalledTimes(1);
      expect(secondObserver).toHaveBeenCalledTimes(1);
    } finally {
      unregisterFirst();
      unregisterSecond();
    }
  });
});
