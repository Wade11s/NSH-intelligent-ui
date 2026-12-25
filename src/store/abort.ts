/**
 * Combine two AbortSignals without relying on `AbortSignal.any`.
 *
 * The returned signal aborts when either input aborts; listeners are removed
 * by `cleanup()` (call it when the action finishes) and automatically when an
 * input aborts.
 */

export interface CombinedAbortSignal {
  readonly signal: AbortSignal;
  cleanup(): void;
}

export function combineAbortSignals(
  primary: AbortSignal,
  secondary?: AbortSignal,
): CombinedAbortSignal {
  if (secondary === undefined) {
    return { signal: primary, cleanup: () => {} };
  }
  const controller = new AbortController();
  const removers: Array<() => void> = [];
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    for (const remove of removers) {
      try {
        remove();
      } catch {
        // Listener cleanup must not throw.
      }
    }
    removers.length = 0;
  };
  const forward = (source: AbortSignal): void => {
    if (source.aborted) {
      if (!controller.signal.aborted) controller.abort(source.reason);
      return;
    }
    if (controller.signal.aborted) return;
    const onAbort = (): void => {
      controller.abort(source.reason);
      cleanup();
    };
    source.addEventListener("abort", onAbort, { once: true });
    removers.push(() => {
      source.removeEventListener("abort", onAbort);
    });
  };
  forward(primary);
  forward(secondary);
  if (controller.signal.aborted) cleanup();
  return { signal: controller.signal, cleanup };
}
