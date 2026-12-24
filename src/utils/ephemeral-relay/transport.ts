import { EventEmitter } from "events";

const WS_OPEN = 1;
import type { RelayInfo } from "../../types/nostr.js";
import {
  InMemoryWebSocketServer,
  registerInMemoryServer,
  unregisterInMemoryServer,
} from "../inMemoryWebSocket.js";
import { asDiagnosticArgument } from "../diagnostics.js";
import type { DiagnosticLogger } from "../logger.js";
import { maybeUnref } from "../timers.js";

/** Structural HTTP server subset kept private to avoid leaking Node types into declarations. */
interface EphemeralHttpServer {
  readonly listening?: boolean;
  address(): unknown;
  listen(port: number, host: string): unknown;
  close(callback?: (err?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners(event?: string): unknown;
}

/** Structural WebSocket interface so `snstr/testing` declarations stay free of `ws` type imports. */
export interface EphemeralRelaySocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** Structural WebSocket server interface exposed by `NostrRelay.wss`. */
export interface EphemeralRelayServer {
  readonly clients: Set<EphemeralRelaySocket>;
  address(): unknown;
  close(callback?: (err?: Error) => void): void;
  emit(event: string, ...args: unknown[]): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners(event?: string): unknown;
}

export interface RelayTransport {
  readonly actualPort: number | null;
  readonly server: EphemeralRelayServer;
  start(): Promise<void>;
  broadcast(message: string, sender: EphemeralRelaySocket): void;
  close(
    closeSessions: () => Promise<void>,
    forceSessions: () => void,
  ): Promise<void>;
}

interface RelayTransportOptions {
  port: number;
  logger: DiagnosticLogger;
  onConnection(socket: EphemeralRelaySocket): void;
  getRelayInfo?(): RelayInfo;
}

/** Create one private owner for Relay connection and shutdown mechanics. */
export function createRelayTransport(
  options: RelayTransportOptions,
): RelayTransport {
  return new ManagedRelayTransport(options);
}

/** Owns native/in-memory selection, connections, and ordered shutdown. */
class ManagedRelayTransport implements RelayTransport {
  private readonly port: number;
  private readonly logger: DiagnosticLogger;
  private readonly onConnection: (socket: EphemeralRelaySocket) => void;
  private readonly getRelayInfo?: () => RelayInfo;
  private httpServer: EphemeralHttpServer | null = null;
  private webSocketServer: EphemeralRelayServer | null = null;
  private inMemoryServer: InMemoryWebSocketServer | null = null;
  private acceptingConnections = false;
  private boundPort: number | null = null;

  constructor(options: RelayTransportOptions) {
    this.port = options.port;
    this.logger = options.logger;
    this.onConnection = options.onConnection;
    this.getRelayInfo = options.getRelayInfo;
  }

  get actualPort(): number | null {
    return this.boundPort;
  }

  get server(): EphemeralRelayServer {
    if (!this.webSocketServer) {
      throw new Error("websocket server not initialized");
    }
    return this.webSocketServer;
  }

  async start(): Promise<void> {
    // Bun on Linux CI has shown flakiness with real TCP listeners (port 0 /
    // ephemeral ports). Prefer the in-memory transport for deterministic tests.
    if (
      this.port === 0 &&
      typeof (globalThis as unknown as { Bun?: unknown }).Bun !== "undefined"
    ) {
      await this.startInMemory();
      return;
    }

    let WebSocketServerCtor: new (opts: {
      server: unknown;
    }) => EphemeralRelayServer;
    let createHttpServer: (
      handler: (
        req: {
          method?: string;
          headers: Record<string, string | string[] | undefined>;
        },
        res: {
          writeHead(
            status: number,
            headers: Record<string, string | number>,
          ): void;
          end(body?: string): void;
        },
      ) => void,
    ) => EphemeralHttpServer;
    try {
      const [wsMod, httpMod] = (await Promise.all([
        import("ws"),
        import("node:http"),
      ])) as unknown as [
        {
          WebSocketServer: new (opts: {
            server: unknown;
          }) => EphemeralRelayServer;
        },
        {
          createServer: typeof createHttpServer;
        },
      ];
      WebSocketServerCtor = wsMod.WebSocketServer;
      createHttpServer = httpMod.createServer;
    } catch (error) {
      if (this.port === 0) {
        await this.startInMemory();
        return;
      }
      throw new Error(
        "snstr/testing TCP relay mode requires the optional peer dependency 'ws'. Install it with `npm install -D ws` or use port 0 for in-memory mode.",
        { cause: error },
      );
    }

    await new Promise<void>((resolve, reject) => {
      try {
        const httpServer = createHttpServer((req, res) => {
          const method = (req.method ?? "GET").toUpperCase();
          const acceptHeader = req.headers.accept;
          const accept = (
            Array.isArray(acceptHeader)
              ? acceptHeader.join(",")
              : (acceptHeader ?? "")
          ).toLowerCase();

          if (method === "OPTIONS") {
            res.writeHead(204, {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Headers": "*",
              "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            });
            res.end();
            return;
          }

          if (
            (method === "GET" || method === "HEAD") &&
            accept.includes("application/nostr+json")
          ) {
            const info = this.getRelayInfo ? this.getRelayInfo() : {};
            const body = JSON.stringify(info);
            res.writeHead(200, {
              "Content-Type": "application/nostr+json",
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Headers": "*",
              "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
              "Content-Length": Buffer.byteLength(body),
            });
            res.end(method === "HEAD" ? undefined : body);
            return;
          }

          res.writeHead(426, { "Content-Type": "text/plain" });
          res.end("Upgrade Required");
        });

        const server = new WebSocketServerCtor({
          server: httpServer,
        });
        this.httpServer = httpServer;
        this.webSocketServer = server;
        server.on("connection", (socket) =>
          this.accept(socket as EphemeralRelaySocket),
        );

        const cleanup = () => {
          httpServer.off("listening", onListening);
          httpServer.off("error", onError);
          server.off("error", onError);
        };

        const onListening = () => {
          cleanup();
          httpServer.on("error", (error) => this.handleRuntimeError(error));
          server.on("error", (error) => this.handleRuntimeError(error));
          const address = httpServer.address?.() ?? server.address?.();
          if (address && typeof address === "object" && "port" in address) {
            this.boundPort =
              typeof address.port === "number" && address.port > 0
                ? address.port
                : null;
          }

          // Some compatibility runtimes can bind port 0 without reporting the
          // selected port. Use the in-memory transport instead of exposing :0.
          if (this.port === 0 && !this.boundPort) {
            this.resetFailedWebSocketServer(server, httpServer);
            this.startInMemory().then(resolve).catch(reject);
            return;
          }

          this.acceptingConnections = true;
          resolve();
        };

        const onError = (error: unknown) => {
          cleanup();
          if (this.shouldFallbackToInMemory(error)) {
            this.resetFailedWebSocketServer(server, httpServer);
            this.startInMemory().then(resolve).catch(reject);
          } else {
            this.resetFailedWebSocketServer(server, httpServer);
            reject(error);
          }
        };

        httpServer.once("listening", onListening);
        httpServer.once("error", onError);
        server.once("error", onError);
        httpServer.listen(this.port, "127.0.0.1");
      } catch (error) {
        if (this.shouldFallbackToInMemory(error)) {
          this.startInMemory().then(resolve).catch(reject);
        } else {
          reject(error);
        }
      }
    });
  }

  broadcast(message: string, sender: EphemeralRelaySocket): void {
    this.server.clients.forEach((client) => {
      if (client !== sender && client.readyState === WS_OPEN) {
        client.send(message);
      }
    });
  }

  async close(
    closeSessions: () => Promise<void>,
    forceSessions: () => void,
  ): Promise<void> {
    this.acceptingConnections = false;

    const inMemoryServer = this.inMemoryServer;
    const httpServer = inMemoryServer ? null : this.httpServer;
    const webSocketServer = inMemoryServer ? null : this.webSocketServer;
    const transportShutdown = webSocketServer
      ? this.closeWebSocketTransport(webSocketServer, httpServer)
      : Promise.resolve();
    let sessionTimeout: NodeJS.Timeout | null = null;

    try {
      if (inMemoryServer) {
        unregisterInMemoryServer(this.boundPort || this.port);
        await closeSessions();
      } else if (webSocketServer) {
        const sessionShutdown = closeSessions();
        const timedOut = new Promise<boolean>((resolve) => {
          sessionTimeout = setTimeout(() => resolve(true), 1000);
          maybeUnref(sessionTimeout);
        });
        const sessionsClosed = sessionShutdown.then(() => false);

        if (await Promise.race([sessionsClosed, timedOut])) {
          this.logger.warn("Relay client close timed out; forcing cleanup");
          forceSessions();
          await sessionShutdown;
        }
        httpServer?.closeAllConnections?.();
      }
    } finally {
      if (sessionTimeout) clearTimeout(sessionTimeout);

      try {
        await transportShutdown;
        inMemoryServer?.removeAllListeners();
        webSocketServer?.removeAllListeners();
        httpServer?.removeAllListeners();
      } finally {
        this.inMemoryServer = null;
        this.httpServer = null;
        this.webSocketServer = null;
        this.boundPort = null;
      }
    }
  }

  private accept(socket: EphemeralRelaySocket): void {
    if (!this.acceptingConnections) {
      try {
        socket.terminate?.();
      } catch {
        try {
          socket.close(1001, "Relay shutting down");
        } catch {
          // The Relay is already closing; there is no session state to retain.
        }
      }
      return;
    }

    this.onConnection(socket);
  }

  private startInMemory(): Promise<void> {
    const { server, port } = registerInMemoryServer(
      this.port === 0 ? undefined : this.port,
    );

    this.inMemoryServer = server;
    this.webSocketServer = server as unknown as EphemeralRelayServer;
    this.boundPort = port;
    server.on("connection", (socket: EventEmitter) =>
      this.accept(socket as unknown as EphemeralRelaySocket),
    );
    server.on("error", (error) => this.handleRuntimeError(error));
    this.acceptingConnections = true;

    return new Promise((resolve) => queueMicrotask(resolve));
  }

  private shouldFallbackToInMemory(error: unknown): boolean {
    if (!error || typeof error !== "object") {
      return false;
    }
    const code =
      "code" in error && typeof (error as { code: unknown }).code === "string"
        ? (error as { code: string }).code
        : "";
    const message =
      "message" in error &&
      typeof (error as { message: unknown }).message === "string"
        ? (error as { message: string }).message
        : "";
    // In restricted runtimes, binding to port 0 may report EADDRINUSE even
    // though no specific port was requested; fall back to in-memory relay.
    const isDynamicPortConflict =
      this.port === 0 &&
      (code === "EADDRINUSE" || message.includes("EADDRINUSE"));
    return (
      isDynamicPortConflict ||
      code === "EACCES" ||
      code === "EPERM" ||
      code === "EADDRNOTAVAIL" ||
      message.includes("EPERM") ||
      message.includes("EACCES") ||
      message.includes("EADDRNOTAVAIL")
    );
  }

  private handleRuntimeError(error: unknown): void {
    this.logger.warn("Relay transport error", {
      error: asDiagnosticArgument(error),
    });
  }

  private resetFailedWebSocketServer(
    server: EphemeralRelayServer,
    httpServer?: EphemeralHttpServer | null,
  ): void {
    server.removeAllListeners();
    try {
      server.close();
    } catch {
      // A listener that failed to bind may already be fully closed.
    }
    if (httpServer) {
      httpServer.removeAllListeners();
      try {
        httpServer.close();
      } catch {
        // Ignore already-closed HTTP server errors.
      }
    }
    if (this.webSocketServer === server) this.webSocketServer = null;
    if (this.httpServer === httpServer) this.httpServer = null;
    this.boundPort = null;
    this.acceptingConnections = false;
  }

  private closeWebSocketTransport(
    server: EphemeralRelayServer,
    httpServer: EphemeralHttpServer | null,
  ): Promise<void> {
    return new Promise((resolve) => {
      let timeout: NodeJS.Timeout | null = null;
      let pending = httpServer ? 2 : 1;
      let done = false;

      const finish = () => {
        if (done) return;
        done = true;
        if (timeout) clearTimeout(timeout);
        timeout = null;
        resolve();
      };

      const stepDone = () => {
        pending -= 1;
        if (pending <= 0) {
          finish();
        }
      };

      timeout = setTimeout(() => {
        this.logger.warn("Relay transport close timed out; forcing cleanup");
        httpServer?.closeAllConnections?.();
        finish();
      }, 1000);
      maybeUnref(timeout);

      try {
        // Calling close immediately stops the transport accepting new sockets;
        // its callback still waits for tracked sessions to drain.
        server.close(stepDone);
      } catch (error) {
        this.logger.warn("Relay transport close failed", {
          error: asDiagnosticArgument(error),
        });
        stepDone();
      }

      if (httpServer) {
        try {
          httpServer.closeIdleConnections?.();
          if (httpServer.listening === false) {
            stepDone();
          } else {
            httpServer.close(stepDone);
          }
        } catch (error) {
          this.logger.warn("Relay HTTP transport close failed", {
            error: asDiagnosticArgument(error),
          });
          stepDone();
        }
      }
    });
  }
}
