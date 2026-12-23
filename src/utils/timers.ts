export function maybeUnref(handle: unknown): void {
  if (!handle || typeof handle !== "object") return;
  const unref = (handle as { unref?: unknown }).unref;
  if (typeof unref !== "function") return;

  // Timer#unref relies on `this` (it reads internal symbols), so it must be called as a method.
  (unref as (this: unknown) => void).call(handle);
}

/**
 * Combine zero or more AbortSignals into a single AbortSignal without relying
 * on `AbortSignal.any` (which is missing on React Native and Safari < 17.4).
 */
export function createCombinedAbortSignal(
  signals: ReadonlyArray<AbortSignal | undefined>,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const activeSignals = signals.filter(
    (s): s is AbortSignal => s !== undefined,
  );

  for (const s of activeSignals) {
    if (s.aborted) {
      controller.abort();
      return { signal: controller.signal, cleanup: () => {} };
    }
  }

  let cleaned = false;
  const onAbort = () => {
    cleanup();
    controller.abort();
  };
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const s of activeSignals) {
      s.removeEventListener("abort", onAbort);
    }
  };

  for (const s of activeSignals) {
    s.addEventListener("abort", onAbort, { once: true });
  }

  return { signal: controller.signal, cleanup };
}
