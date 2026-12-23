/**
 * NIP-57 Zap Client implementation
 * Provides high-level functionality for working with Lightning Zaps in Nostr:
 * - Checking zap support and generating zap invoices
 * - Fetching and validating zap receipts
 * - Calculating zap statistics
 * - Working with zap splits
 */

import type { NostrEvent, Filter } from "../types/nostr.js";
import type { LnurlSuccessAction, LnurlInvoiceResponse } from "./types.js";
import { createSignedEvent } from "../nip01/event.js";
import { getUnixTime } from "../utils/time.js";
import { getPublicKey } from "../utils/crypto.js";
import {
  createZapRequest,
  validateZapReceipt,
  type ZapRequestOptions,
  type ZapValidationResult,
  parseZapSplit,
  calculateZapSplitAmounts,
} from "./index.js";
import {
  fetchLnurlPayMetadata,
  supportsNostrZaps,
  buildZapCallbackUrl,
} from "./utils.js";
import { Logger, type DiagnosticLogger } from "../utils/logger.js";
import { reportNIP57Diagnostic } from "./diagnostics.js";

const LNURL_CACHE_CAPACITY = 256;
const LNURL_CALLBACK_TIMEOUT_MS = 10_000;

/**
 * Minimal relay client capability required by `NostrZapClient`.
 * Satisfied natively by `NostrClient`.
 */
export interface ZapRelayClient {
  fetchMany(
    filters: Filter[],
    options?: { timeout?: number; relays?: string[]; limit?: number },
  ): Promise<NostrEvent[]>;
  getPublicKey?(): Promise<string> | string | undefined;
}

/**
 * Options for configuring `NostrZapClient`.
 */
export interface ZapClientOptions {
  /** Relay client instance used to query zap receipts and optionally resolve sender identity */
  client: ZapRelayClient;

  /** Default relay URLs embedded in zap requests when not specified per call */
  defaultRelays?: string[];

  /** Receives NIP-57 diagnostics. Quiet by default. */
  logger?: DiagnosticLogger;

  /** Optional custom fetch implementation for LNURL callbacks */
  fetch?: typeof globalThis.fetch;
}

/**
 * Result of generating a zap invoice.
 */
export interface ZapInvoiceResult {
  /** The bolt11 invoice string */
  invoice: string;

  /** The zap request event that was used to generate the invoice */
  zapRequest: NostrEvent;

  /** Optional payment hash of the invoice */
  paymentHash?: string;

  /** Optional success action to be performed after payment */
  successAction?: LnurlSuccessAction;

  /** Error message if invoice generation failed */
  error?: string;
}

/**
 * Filter options for fetching zap receipts.
 */
export interface ZapFilterOptions {
  /** Maximum number of zaps to fetch */
  limit?: number;

  /** Fetch zaps created after this timestamp */
  since?: number;

  /** Fetch zaps created before this timestamp */
  until?: number;

  /** Filter zaps by these author pubkeys */
  authors?: string[];

  /** Filter zaps for these event IDs */
  events?: string[];

  /** Optional timeout in milliseconds for receipt queries */
  timeout?: number;
}

/**
 * Aggregate statistics about zaps for a user or event.
 */
export interface ZapStats {
  /** Total amount received in millisats */
  total: number;

  /** Number of valid zaps received */
  count: number;

  /** Largest single zap amount in millisats */
  largest?: number;

  /** Smallest single zap amount in millisats */
  smallest?: number;

  /** Average zap amount in millisats */
  average?: number;

  /** Earliest zap timestamp */
  firstAt?: number;

  /** Latest zap timestamp */
  latestAt?: number;
}

/**
 * Canonical Public Facade for NIP-57 Lightning Zaps.
 */
export class NostrZapClient {
  private readonly client: ZapRelayClient;
  private readonly defaultRelays: string[];
  private readonly logger: DiagnosticLogger;
  private readonly customFetch?: typeof globalThis.fetch;
  private readonly lnurlCache = new Map<
    string,
    { pubkey: string; lnurl: string; supportsZaps: boolean }
  >();

  constructor(options: ZapClientOptions) {
    this.client = options.client;
    this.defaultRelays = options.defaultRelays ?? [];
    this.logger = options.logger ?? new Logger({ silent: true });
    this.customFetch = options.fetch;
  }

  private callFetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const fn = this.customFetch;
    return fn ? fn(input, init) : globalThis.fetch(input, init);
  }

  private rememberLnurlResult(
    pubkey: string,
    lnurl: string,
    supportsZaps: boolean,
  ): void {
    this.lnurlCache.delete(pubkey);
    this.lnurlCache.set(pubkey, { pubkey, lnurl, supportsZaps });

    while (this.lnurlCache.size > LNURL_CACHE_CAPACITY) {
      const oldestPubkey = this.lnurlCache.keys().next().value;
      if (oldestPubkey === undefined) break;
      this.lnurlCache.delete(oldestPubkey);
    }
  }

  private async resolveSenderPubkey(): Promise<string | undefined> {
    if (!this.client.getPublicKey) return undefined;
    try {
      return await this.client.getPublicKey();
    } catch {
      return undefined;
    }
  }

  private buildReceiptFilter(
    options: ZapFilterOptions,
    target: { recipientPubkey?: string; eventId?: string } = {},
  ): Filter {
    const filter: Filter = {
      kinds: [9735],
      limit: options.limit ?? 20,
    };

    if (target.recipientPubkey) {
      filter["#p"] = [target.recipientPubkey];
    }
    if (target.eventId) {
      filter["#e"] = [target.eventId];
    } else if (
      !target.recipientPubkey &&
      options.events &&
      options.events.length > 0
    ) {
      filter["#e"] = options.events;
    }
    if (options.since !== undefined) {
      filter.since = options.since;
    }
    if (options.until !== undefined) {
      filter.until = options.until;
    }
    if (options.authors && options.authors.length > 0) {
      filter.authors = options.authors;
    }

    return filter;
  }

  /** Check whether a user's LNURL endpoint supports NIP-57 Nostr zaps. */
  async canReceiveZaps(pubkey: string, lnurl?: string): Promise<boolean> {
    try {
      const cached = this.lnurlCache.get(pubkey);
      if (cached && (!lnurl || cached.lnurl === lnurl)) {
        this.lnurlCache.delete(pubkey);
        this.lnurlCache.set(pubkey, cached);
        return cached.supportsZaps;
      }

      if (!lnurl) {
        return false;
      }

      const metadata = await fetchLnurlPayMetadata(
        lnurl,
        this.logger,
        this.customFetch,
      );
      if (!metadata) {
        this.rememberLnurlResult(pubkey, lnurl, false);
        return false;
      }

      const supportsZaps = supportsNostrZaps(metadata);
      this.rememberLnurlResult(pubkey, lnurl, supportsZaps);
      return supportsZaps;
    } catch (error) {
      reportNIP57Diagnostic(
        this.logger,
        "error",
        "Failed to check zap support",
        { error },
      );
      return false;
    }
  }

  /** Build and sign a zap request and request a bolt11 invoice from the LNURL callback. */
  async getZapInvoice(
    options: {
      recipientPubkey: string;
      lnurl: string;
      amount: number;
      comment?: string;
      eventId?: string;
      aTag?: string;
      relays?: string[];
      anonymousZap?: boolean;
    },
    privateKey: string,
  ): Promise<ZapInvoiceResult> {
    try {
      const senderPubkey = await this.resolveSenderPubkey();

      const metadata = await fetchLnurlPayMetadata(
        options.lnurl,
        this.logger,
        this.customFetch,
      );
      if (!metadata) {
        return {
          invoice: "",
          zapRequest: {} as NostrEvent,
          error: "Invalid LNURL or failed to fetch metadata",
        };
      }

      if (!supportsNostrZaps(metadata)) {
        return {
          invoice: "",
          zapRequest: {} as NostrEvent,
          error: "LNURL does not support Nostr zaps",
        };
      }

      if (
        options.amount < metadata.minSendable ||
        options.amount > metadata.maxSendable
      ) {
        return {
          invoice: "",
          zapRequest: {} as NostrEvent,
          error: `Amount out of range (${metadata.minSendable}-${metadata.maxSendable} millisats)`,
        };
      }

      const zapRequestOptions: ZapRequestOptions = {
        recipientPubkey: options.recipientPubkey,
        amount: options.amount,
        relays: options.relays || this.defaultRelays,
        content: options.comment || "",
        lnurl: options.lnurl,
      };

      if (options.eventId) zapRequestOptions.eventId = options.eventId;
      if (options.aTag) zapRequestOptions.aTag = options.aTag;
      if (options.anonymousZap && senderPubkey) {
        zapRequestOptions.senderPubkey = senderPubkey;
      }

      const signingPubkey = getPublicKey(privateKey);
      const requestTemplate = createZapRequest(
        zapRequestOptions,
        signingPubkey,
      );

      const signedZapRequest = await createSignedEvent(
        {
          ...requestTemplate,
          tags: requestTemplate.tags || [],
          pubkey: signingPubkey,
          created_at: getUnixTime(),
        },
        privateKey,
      );

      const callbackUrl = buildZapCallbackUrl(
        metadata.callback,
        JSON.stringify(signedZapRequest),
        options.amount,
      );

      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        LNURL_CALLBACK_TIMEOUT_MS,
      );
      let invoiceData: LnurlInvoiceResponse;
      try {
        const invoiceResponse = await this.callFetch(callbackUrl, {
          signal: controller.signal,
        });
        invoiceData = (await invoiceResponse.json()) as LnurlInvoiceResponse;
      } catch (error) {
        if (controller.signal.aborted) {
          return {
            invoice: "",
            zapRequest: signedZapRequest,
            error: "LNURL callback timed out",
          };
        }
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }

      if (invoiceData.status === "ERROR") {
        return {
          invoice: "",
          zapRequest: signedZapRequest,
          error: invoiceData.reason || "LNURL error",
        };
      }

      if (
        typeof invoiceData.pr !== "string" ||
        invoiceData.pr.trim().length === 0
      ) {
        return {
          invoice: "",
          zapRequest: signedZapRequest,
          error: "LNURL server returned an invalid invoice response",
        };
      }

      return {
        invoice: invoiceData.pr,
        zapRequest: signedZapRequest,
        paymentHash: invoiceData.payment_hash,
        successAction: invoiceData.successAction,
      };
    } catch (error) {
      reportNIP57Diagnostic(this.logger, "error", "Failed to get zap invoice", {
        error,
      });
      return {
        invoice: "",
        zapRequest: {} as NostrEvent,
        error: `Error: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** Build a zap request and return the invoice needed to send the zap. */
  async sendZap(
    options: {
      recipientPubkey: string;
      lnurl: string;
      amount: number;
      comment?: string;
      eventId?: string;
      aTag?: string;
      relays?: string[];
      anonymousZap?: boolean;
    },
    privateKey: string,
  ): Promise<{ success: boolean; invoice?: string; error?: string }> {
    const result = await this.getZapInvoice(options, privateKey);
    if (result.error) {
      return { success: false, error: result.error };
    }
    return { success: true, invoice: result.invoice };
  }

  /** Fetch zap receipts received by a user. */
  async fetchUserReceivedZaps(
    pubkey: string,
    options: ZapFilterOptions = {},
  ): Promise<NostrEvent[]> {
    return this.client.fetchMany(
      [this.buildReceiptFilter(options, { recipientPubkey: pubkey })],
      {
        timeout: options.timeout ?? 10_000,
        relays: this.defaultRelays.length > 0 ? this.defaultRelays : undefined,
        limit: options.limit,
      },
    );
  }

  /** Fetch zap receipts sent by a user. */
  async fetchUserSentZaps(
    pubkey: string,
    options: ZapFilterOptions = {},
  ): Promise<NostrEvent[]> {
    const allZapReceipts = await this.fetchZapReceipts(options);
    return allZapReceipts.filter((zapReceipt) => {
      try {
        const descriptionTag = zapReceipt.tags.find(
          (tag) =>
            Array.isArray(tag) && tag.length > 0 && tag[0] === "description",
        );
        if (
          !Array.isArray(descriptionTag) ||
          descriptionTag.length < 2 ||
          typeof descriptionTag[1] !== "string"
        ) {
          return false;
        }
        const zapRequest = JSON.parse(descriptionTag[1]);
        return zapRequest.pubkey === pubkey;
      } catch {
        return false;
      }
    });
  }

  /** Fetch zap receipts associated with a specific event. */
  async fetchEventZaps(
    eventId: string,
    options: ZapFilterOptions = {},
  ): Promise<NostrEvent[]> {
    return this.client.fetchMany(
      [this.buildReceiptFilter(options, { eventId })],
      {
        timeout: options.timeout ?? 10_000,
        relays: this.defaultRelays.length > 0 ? this.defaultRelays : undefined,
        limit: options.limit,
      },
    );
  }

  /** Fetch all zap receipts matching the supplied filter criteria. */
  async fetchZapReceipts(
    options: ZapFilterOptions = {},
  ): Promise<NostrEvent[]> {
    return this.client.fetchMany([this.buildReceiptFilter(options)], {
      timeout: options.timeout ?? 10_000,
      relays: this.defaultRelays.length > 0 ? this.defaultRelays : undefined,
      limit: options.limit,
    });
  }

  /** Validate a zap receipt and extract its amount when valid. */
  validateZapReceipt(
    zapReceipt: NostrEvent,
    lnurlPubkey?: string,
  ): ZapValidationResult {
    return validateZapReceipt(
      zapReceipt,
      lnurlPubkey || zapReceipt.pubkey,
      this.logger,
    );
  }

  private calculateZapStats(zaps: NostrEvent[]): ZapStats {
    if (zaps.length === 0) {
      return { total: 0, count: 0 };
    }

    const stats: ZapStats = {
      total: 0,
      count: 0,
      largest: 0,
      smallest: Number.MAX_SAFE_INTEGER,
      average: 0,
      firstAt: Number.MAX_SAFE_INTEGER,
      latestAt: 0,
    };

    for (const zap of zaps) {
      const validation = this.validateZapReceipt(zap);
      if (!validation.valid || !validation.amount) continue;

      stats.total += validation.amount;
      stats.count++;
      stats.largest = Math.max(stats.largest ?? 0, validation.amount);
      stats.smallest = Math.min(
        stats.smallest ?? Number.MAX_SAFE_INTEGER,
        validation.amount,
      );
      stats.firstAt = Math.min(
        stats.firstAt ?? Number.MAX_SAFE_INTEGER,
        zap.created_at,
      );
      stats.latestAt = Math.max(stats.latestAt ?? 0, zap.created_at);
    }

    if (stats.count === 0) return { total: 0, count: 0 };

    stats.average = Math.floor(stats.total / stats.count);
    return stats;
  }

  /** Calculate aggregate zap statistics for a user. */
  async getTotalZapsReceived(
    pubkey: string,
    options: ZapFilterOptions = {},
  ): Promise<ZapStats> {
    const zaps = await this.fetchUserReceivedZaps(pubkey, options);
    return this.calculateZapStats(zaps);
  }

  /** Calculate aggregate zap statistics for an event. */
  async getTotalZapsForEvent(
    eventId: string,
    options: ZapFilterOptions = {},
  ): Promise<ZapStats> {
    const zaps = await this.fetchEventZaps(eventId, options);
    return this.calculateZapStats(zaps);
  }

  /** Parse zap split recipients and weights from an event. */
  parseZapSplit(event: NostrEvent) {
    return parseZapSplit(event);
  }

  /** Calculate recipient amounts for parsed zap split information. */
  calculateZapSplitAmounts(
    totalAmount: number,
    splitInfo: ReturnType<typeof parseZapSplit>,
  ) {
    return calculateZapSplitAmounts(totalAmount, splitInfo);
  }

  /** Convenience helper combining parseZapSplit and calculateZapSplitAmounts. */
  getZapSplitAmounts(event: NostrEvent, totalAmount: number) {
    const splitInfo = this.parseZapSplit(event);
    return this.calculateZapSplitAmounts(totalAmount, splitInfo);
  }
}
