import { Relay } from "./relay.js";
import {
  NostrEvent,
  Filter,
  PublishOptions,
  PublishResponse,
} from "../types/nostr.js";
import { RelayConnectionOptions } from "../types/protocol.js";
import { normalizeRelayUrl as normalizeRelayUrlUtil } from "../utils/relayUrl.js";
import type { DiagnosticLogger } from "../utils/logger.js";
import {
  createDefaultDiagnosticLogger,
  diagnosticFailureType,
  protectDiagnosticLogger,
  safeRelayDiagnostic,
} from "../utils/diagnostics.js";

/**
 * Result enum for removeRelay operations to provide clear error diagnostics
 */
export enum RemoveRelayResult {
  /** The relay was successfully removed */
  Removed = "removed",
  /** No relay was found with the given URL */
  NotFound = "not_found",
  /** The provided URL is invalid and cannot be normalized */
  InvalidUrl = "invalid_url",
}

export class RelayPool {
  private relays: Map<string, Relay> = new Map();
  private relayOptions?: RelayConnectionOptions;
  private logger: DiagnosticLogger;

  constructor(
    relayUrls: string[] = [],
    options?: {
      relayOptions?: RelayConnectionOptions;
      /** Optional canonical logger used by the pool and child Relays. */
      logger?: DiagnosticLogger;
    },
  ) {
    this.logger = options?.logger
      ? protectDiagnosticLogger(options.logger)
      : createDefaultDiagnosticLogger({ prefix: "RelayPool" });
    const relayLogger =
      options?.relayOptions?.logger ?? options?.logger ?? this.logger;
    this.relayOptions = {
      ...(options?.relayOptions ?? {}),
      logger: relayLogger,
    };
    relayUrls.forEach((url) => {
      try {
        this.addRelay(url);
      } catch (error) {
        this.logger.warn("Failed to add relay during pool construction", {
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(url),
        });
      }
    });
  }

  /**
   * Normalize a relay URL by preprocessing, case normalizing, and validating.
   * This ensures consistent URL keys in the relay map and prevents duplicates.
   *
   * @param url - The input URL string to normalize
   * @returns The canonicalized URL
   * @throws Error if the URL is invalid or normalization fails
   */
  private normalizeRelayUrl(url: string): string {
    const normalizedUrl = normalizeRelayUrlUtil(url);

    // Guard against unexpected undefined/null return values or invalid types
    if (
      normalizedUrl === undefined ||
      normalizedUrl === null ||
      typeof normalizedUrl !== "string"
    ) {
      throw new Error(
        `Failed to normalize relay URL "${url}": received invalid result`,
      );
    }

    // Additional safeguard: ensure the result is a non-empty string
    if (normalizedUrl.length === 0) {
      throw new Error(
        `Failed to normalize relay URL "${url}": received empty string`,
      );
    }

    return normalizedUrl;
  }

  /**
   * Add a relay to the pool or update an existing relay's configuration.
   *
   * @param url - The relay URL to add
   * @param options - Connection options for the relay
   * @returns The relay instance (new or existing)
   *
   * Note: If the relay already exists, most options will be merged into the existing
   * relay's configuration. However, `bufferFlushDelay` can only be set during
   * relay construction and will be ignored for existing relays.
   */
  public addRelay(url: string, options?: RelayConnectionOptions): Relay {
    const normalizedUrl = this.normalizeRelayUrl(url);
    let relay = this.relays.get(normalizedUrl);
    if (!relay) {
      const relayOptions = options
        ? {
            ...options,
            logger: options.logger ?? this.relayOptions?.logger,
          }
        : this.relayOptions;
      relay = new Relay(normalizedUrl, relayOptions);
      this.relays.set(normalizedUrl, relay);
    } else if (options) {
      // Merge the new options into the existing relay's configuration
      if (options.logger !== undefined) {
        relay.setLogger(options.logger);
      }
      if (options.connectionTimeout !== undefined) {
        relay.setConnectionTimeout(options.connectionTimeout);
      }
      if (options.autoReconnect !== undefined) {
        relay.setAutoReconnect(options.autoReconnect);
      }
      if (options.maxReconnectAttempts !== undefined) {
        relay.setMaxReconnectAttempts(options.maxReconnectAttempts);
      }
      if (options.maxReconnectDelay !== undefined) {
        relay.setMaxReconnectDelay(options.maxReconnectDelay);
      }
      // Note: bufferFlushDelay cannot be updated after construction as it requires internal state changes
    }
    return relay;
  }

  public removeRelay(url: string): RemoveRelayResult {
    let normalizedUrl: string;

    // First, attempt to normalize the URL - this is where input validation errors occur
    try {
      normalizedUrl = this.normalizeRelayUrl(url);
    } catch (error) {
      // URL normalization failed - this is a user input error, not a programmer bug
      this.logger.warn("Invalid relay URL", {
        failureType: diagnosticFailureType(error),
        relay: safeRelayDiagnostic(url),
      });
      return RemoveRelayResult.InvalidUrl;
    }

    // Check if the relay exists in our pool
    const relay = this.relays.get(normalizedUrl);
    if (!relay) {
      return RemoveRelayResult.NotFound;
    }

    // Relay exists, disconnect and remove it
    // Note: relay.disconnect() handles errors internally and doesn't throw
    try {
      relay.disconnect();
      this.relays.delete(normalizedUrl);
      return RemoveRelayResult.Removed;
    } catch (error) {
      // This should be rare since disconnect() handles errors internally,
      // but if it does occur, it's likely a programmer bug and should be re-thrown
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      throw new Error(
        `Unexpected error during relay removal for "${url}": ${errorMessage}`,
      );
    }
  }

  public async ensureRelay(url: string): Promise<Relay> {
    const relay = this.addRelay(url);
    await relay.connect();
    return relay;
  }

  /**
   * Close relay connections. Invalid relay URLs are ignored.
   * @param relayUrls Optional array of relay URLs to close. If not provided, all relays are closed.
   */
  public async close(relayUrls?: string[]): Promise<void> {
    if (relayUrls) {
      relayUrls.forEach((url) => {
        try {
          // Normalize URL to match the key used in the map
          const normalizedUrl = this.normalizeRelayUrl(url);
          const relay = this.relays.get(normalizedUrl);
          if (relay) relay.disconnect();
        } catch (error) {
          // Log the error for debugging purposes, but continue processing other URLs
          this.logger.warn("Failed to close relay", {
            failureType: diagnosticFailureType(error),
            relay: safeRelayDiagnostic(url),
          });
        }
      });
    } else {
      this.relays.forEach((relay) => relay.disconnect());
    }

    // Add a small delay to ensure WebSocket connections have time to close properly
    // This helps prevent Jest open handle warnings
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  public publish(
    relays: string[],
    event: NostrEvent,
    options?: PublishOptions,
  ): Promise<PublishResponse>[] {
    return relays.map(async (url) => {
      const relay = await this.ensureRelay(url);
      return relay.publish(event, options);
    });
  }

  public async subscribe(
    relays: string[],
    filters: Filter[],
    onEvent: (event: NostrEvent, relay: string) => void,
    onEOSE?: () => void,
  ): Promise<{ close: () => void }> {
    const subscriptions: { relay: Relay; id: string; ready: boolean }[] = [];
    let eoseCount = 0;
    let isClosed = false;
    let successfulRelayCount = 0;
    let eoseSent = false;

    // Safe event handler that catches and logs errors
    const safeOnEvent = (event: NostrEvent, relayUrl: string) => {
      if (isClosed) return; // Don't process events after close
      try {
        onEvent(event, relayUrl);
      } catch (eventError) {
        this.logger.warn("RelayPool event callback failed", {
          eventId: event.id,
          eventKind: event.kind,
          failureType: diagnosticFailureType(eventError),
          relay: safeRelayDiagnostic(relayUrl),
        });
      }
    };

    // Track subscription promises individually to handle partial failures
    const subscriptionPromises = relays.map(
      async (
        url,
      ): Promise<
        | { success: true; url: string; relay: Relay }
        | { success: false; url: string; error: string }
      > => {
        try {
          const relay = await this.ensureRelay(url);
          // We'll set up the subscription with EOSE handler after we know the final count
          return { success: true, url, relay };
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          this.logger.warn("Failed to subscribe to relay", {
            failureType: diagnosticFailureType(error),
            relay: safeRelayDiagnostic(url),
          });
          return { success: false, url, error: errorMessage };
        }
      },
    );

    // Wait for all subscription attempts to complete (success or failure)
    const results = await Promise.all(subscriptionPromises);

    // Process results to determine successful relays
    const successfulRelays: { url: string; relay: Relay }[] = [];
    results.forEach((result) => {
      if (result.success) {
        successfulRelays.push({ url: result.url, relay: result.relay });
      }
    });

    // Now we know the exact count of successful relays
    successfulRelayCount = successfulRelays.length;

    // Safe EOSE handler - now created with accurate successful relay count
    const safeOnEOSE = () => {
      if (isClosed || eoseSent) return;
      eoseCount++;
      if (eoseCount >= successfulRelayCount && onEOSE) {
        try {
          eoseSent = true;
          onEOSE();
        } catch (eoseError) {
          this.logger.warn("RelayPool EOSE callback failed", {
            failureType: diagnosticFailureType(eoseError),
          });
        }
      }
    };

    // Now create subscriptions with the correct EOSE handler
    successfulRelays.forEach(({ url, relay }) => {
      try {
        const id = relay.subscribe(
          filters,
          (ev) => safeOnEvent(ev, url),
          safeOnEOSE,
        );

        // Mark as ready and add to subscriptions
        const subscription = { relay, id, ready: true };
        subscriptions.push(subscription);
      } catch (error) {
        this.logger.warn("Failed to create relay subscription", {
          failureType: diagnosticFailureType(error),
          relay: safeRelayDiagnostic(url),
        });
        // Decrease successful count since this relay actually failed, but prevent going negative
        if (successfulRelayCount > 0) {
          successfulRelayCount--;
          // Check if we've now reached the condition where EOSE should be called
          if (
            eoseCount >= successfulRelayCount &&
            onEOSE &&
            !isClosed &&
            !eoseSent
          ) {
            try {
              eoseSent = true;
              onEOSE();
            } catch (eoseError) {
              this.logger.warn(
                "RelayPool EOSE callback failed after subscription failure",
                { failureType: diagnosticFailureType(eoseError) },
              );
            }
          }
        }
      }
    });

    // If all relays failed, trigger onEOSE immediately to prevent hanging
    if (successfulRelayCount === 0 && onEOSE && !isClosed && !eoseSent) {
      try {
        eoseSent = true;
        onEOSE();
      } catch (eoseError) {
        this.logger.warn(
          "RelayPool EOSE callback failed after all relays failed",
          {
            failureType: diagnosticFailureType(eoseError),
          },
        );
      }
    }

    // Immediate close function that doesn't wait for connections
    const immediateClose = () => {
      if (isClosed) return; // Prevent multiple closes
      isClosed = true;

      // Unsubscribe from ready subscriptions immediately
      subscriptions.forEach(({ relay, id, ready }) => {
        if (ready) {
          try {
            relay.unsubscribe(id);
          } catch (unsubError) {
            this.logger.warn("RelayPool unsubscribe failed", {
              failureType: diagnosticFailureType(unsubError),
            });
          }
        }
      });

      // Clear the subscriptions array
      subscriptions.length = 0;
    };

    return {
      close: immediateClose,
    };
  }

  public async querySync(
    relays: string[],
    filter: Filter,
    options: { timeout?: number } = {},
  ): Promise<NostrEvent[]> {
    return new Promise((resolve, reject) => {
      const events: NostrEvent[] = [];
      let timer: NodeJS.Timeout | null = null;
      let sub: { close: () => void } | null = null;
      let isResolved = false;

      // Cleanup function to ensure resources are always freed
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (sub) {
          try {
            sub.close();
          } catch (cleanupError) {
            // Ignore cleanup errors, but log them if needed
            this.logger.warn("RelayPool subscription cleanup failed", {
              failureType: diagnosticFailureType(cleanupError),
            });
          }
          sub = null;
        }
      };

      // Safe resolve function that ensures cleanup and prevents multiple resolves
      const safeResolve = (result: NostrEvent[]) => {
        if (!isResolved) {
          isResolved = true;
          cleanup();
          resolve(result);
        }
      };

      // Safe reject function that ensures cleanup and prevents multiple rejects
      const safeReject = (error: Error) => {
        if (!isResolved) {
          isResolved = true;
          cleanup();
          reject(error);
        }
      };

      try {
        this.subscribe(
          relays,
          [filter],
          (ev) => {
            try {
              events.push(ev);
            } catch (eventError) {
              this.logger.warn("RelayPool query event processing failed", {
                eventId: ev.id,
                eventKind: ev.kind,
                failureType: diagnosticFailureType(eventError),
              });
              // Continue processing other events instead of failing completely
            }
          },
          () => {
            // EOSE callback - all relays finished sending stored events
            safeResolve(events);
          },
        )
          .then((subscription) => {
            try {
              sub = subscription;
              if (options.timeout && options.timeout > 0) {
                timer = setTimeout(() => {
                  safeResolve(events);
                }, options.timeout);
              }
            } catch (subscriptionError) {
              safeReject(
                new Error(
                  `Failed to setup subscription: ${subscriptionError instanceof Error ? subscriptionError.message : String(subscriptionError)}`,
                ),
              );
            }
          })
          .catch((subscribeError) => {
            safeReject(
              new Error(
                `Failed to subscribe to relays: ${subscribeError.message}`,
              ),
            );
          });
      } catch (error) {
        safeReject(
          new Error(
            `Failed to initialize querySync: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    });
  }

  public async get(
    relays: string[],
    filter: Filter,
    options: { timeout?: number } = {},
  ): Promise<NostrEvent | null> {
    const f = { ...filter, limit: 1 };
    const events = await this.querySync(relays, f, options);
    events.sort((a, b) => b.created_at - a.created_at);
    return events[0] || null;
  }
}
