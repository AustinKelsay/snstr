import { beforeEach, vi } from "vitest";
import { WebSocket as WSWebSocket } from "ws";
import {
  useWebSocketImplementation,
  resetWebSocketImplementation,
} from "../src/utils/websocket.js";

process.env.NODE_ENV = "test";

if (typeof window !== "undefined") {
  window.open = vi.fn(() => null) as unknown as typeof window.open;
}

const wsImpl = WSWebSocket as unknown as typeof WebSocket;
(globalThis as Record<string, unknown>).WebSocket = wsImpl;
useWebSocketImplementation(wsImpl);
resetWebSocketImplementation();

const noop = () => {};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(noop);
  vi.spyOn(console, "warn").mockImplementation(noop);
});
