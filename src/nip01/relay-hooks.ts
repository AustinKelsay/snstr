const unsubscribeListeners = new WeakMap<
  object,
  Set<(subId: string) => void>
>();
const subUnsubscribeListeners = new WeakMap<
  object,
  Map<string, Set<(subId: string) => void>>
>();
const replayListeners = new WeakMap<object, Set<(subId: string) => void>>();
const subReplayListeners = new WeakMap<
  object,
  Map<string, Set<(subId: string) => void>>
>();

export interface RelayStateAccessor {
  hasSubscription: (subId: string) => boolean;
  getDisconnectGeneration: () => number;
}

const relayStateAccessors = new WeakMap<object, RelayStateAccessor>();

export interface InternalSubscribeHooks {
  onRelayReplayed?: (relayUrl: string) => void;
  onRelayDispatched?: (relayUrl: string) => void;
  skipLateConnect?: boolean;
}

const subscribeHooksMap = new WeakMap<object, InternalSubscribeHooks>();

/** Register internal O(1) state accessors for a `Relay` instance. */
export function registerRelayStateAccessor(
  relay: object,
  accessor: RelayStateAccessor,
): void {
  relayStateAccessors.set(relay, accessor);
}

/** Constant-time subscription membership check with fallback for test doubles. */
export function hasRelaySubscription(
  relay: { getSubscriptionIds(): Set<string> },
  subId: string,
): boolean {
  const accessor = relayStateAccessors.get(relay);
  if (accessor) {
    return accessor.hasSubscription(subId);
  }
  return relay.getSubscriptionIds().has(subId);
}

/** Read a `Relay` instance's disconnect generation (or `undefined` for test doubles). */
export function getRelayDisconnectGeneration(
  relay: object,
): number | undefined {
  return relayStateAccessors.get(relay)?.getDisconnectGeneration();
}

/**
 * Subscribe to synchronous local `Relay.unsubscribe(id)` notifications without
 * altering the public `RelayEvent` contract (which reserves `Closed` for
 * relay-originated NIP-01 CLOSED frames). Pass `subId` for O(1) indexed dispatch.
 */
export function onRelayUnsubscribe(
  relay: object,
  listener: (subId: string) => void,
  subId?: string,
): () => void {
  if (subId !== undefined) {
    let bySub = subUnsubscribeListeners.get(relay);
    if (!bySub) {
      bySub = new Map();
      subUnsubscribeListeners.set(relay, bySub);
    }
    let listeners = bySub.get(subId);
    if (!listeners) {
      listeners = new Set();
      bySub.set(subId, listeners);
    }
    listeners.add(listener);
    return () => {
      const currentMap = subUnsubscribeListeners.get(relay);
      const currentSet = currentMap?.get(subId);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        currentMap!.delete(subId);
        if (currentMap!.size === 0) {
          subUnsubscribeListeners.delete(relay);
        }
      }
    };
  }

  let listeners = unsubscribeListeners.get(relay);
  if (!listeners) {
    listeners = new Set();
    unsubscribeListeners.set(relay, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = unsubscribeListeners.get(relay);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      unsubscribeListeners.delete(relay);
    }
  };
}

/** Notify internal observers that a local subscription was removed on `relay`. */
export function notifyRelayUnsubscribe(relay: object, subId: string): void {
  const indexed = subUnsubscribeListeners.get(relay)?.get(subId);
  if (indexed && indexed.size > 0) {
    for (const listener of [...indexed]) {
      try {
        listener(subId);
      } catch {
        // Isolate observer failures from relay unsubscribe cleanup
      }
    }
  }
  const broadcast = unsubscribeListeners.get(relay);
  if (broadcast && broadcast.size > 0) {
    for (const listener of [...broadcast]) {
      try {
        listener(subId);
      } catch {
        // Isolate observer failures from relay unsubscribe cleanup
      }
    }
  }
}

/**
 * Subscribe to synchronous `Relay` reconnect replay notifications right before
 * `REQ` is re-sent for a stored subscription during `socket.onopen`.
 * Pass `subId` for O(1) indexed dispatch.
 */
export function onRelayReplay(
  relay: object,
  listener: (subId: string) => void,
  subId?: string,
): () => void {
  if (subId !== undefined) {
    let bySub = subReplayListeners.get(relay);
    if (!bySub) {
      bySub = new Map();
      subReplayListeners.set(relay, bySub);
    }
    let listeners = bySub.get(subId);
    if (!listeners) {
      listeners = new Set();
      bySub.set(subId, listeners);
    }
    listeners.add(listener);
    return () => {
      const currentMap = subReplayListeners.get(relay);
      const currentSet = currentMap?.get(subId);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        currentMap!.delete(subId);
        if (currentMap!.size === 0) {
          subReplayListeners.delete(relay);
        }
      }
    };
  }

  let listeners = replayListeners.get(relay);
  if (!listeners) {
    listeners = new Set();
    replayListeners.set(relay, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = replayListeners.get(relay);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      replayListeners.delete(relay);
    }
  };
}

/** Notify internal observers that `relay` is replaying `subId` on reconnect. */
export function notifyRelayReplay(relay: object, subId: string): void {
  const indexed = subReplayListeners.get(relay)?.get(subId);
  if (indexed && indexed.size > 0) {
    for (const listener of [...indexed]) {
      try {
        listener(subId);
      } catch {
        // Isolate observer failures from relay reconnect replay
      }
    }
  }
  const broadcast = replayListeners.get(relay);
  if (broadcast && broadcast.size > 0) {
    for (const listener of [...broadcast]) {
      try {
        listener(subId);
      } catch {
        // Isolate observer failures from relay reconnect replay
      }
    }
  }
}

/** Attach internal per-subscribe hooks to a `PoolSubscribeOptions` object. */
export function attachSubscribeHooks<T extends object>(
  options: T,
  hooks: InternalSubscribeHooks,
): T {
  subscribeHooksMap.set(options, hooks);
  return options;
}

/** Read internal per-subscribe hooks attached to `options`, if any. */
export function getSubscribeHooks(
  options: object,
): InternalSubscribeHooks | undefined {
  return subscribeHooksMap.get(options);
}
