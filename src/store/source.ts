/**
 * Client-side source scheduling hook (SPEC §3.6, §3.9).
 *
 * The full source fetch/dedup/abort scheduler is implemented in IU-033; the
 * store only defines the lifecycle contract so hosts and later issues can
 * attach schedulers without coupling to the store internals.
 */

import type { AnswerStore } from "./answer-store";

export interface SourceScheduler {
  /**
   * Called once when the store is created (and again after `store.reset()`).
   * The scheduler may call `store.registerCleanup`, read `store.getData`, or
   * patch data slots through the store.
   */
  attach?(store: AnswerStore): void;
  /**
   * Called once on `store.dispose()` (and before re-attaching on reset).
   * Must release timers, abort in-flight requests, and drop references.
   */
  dispose?(): void;
}

export type SourceSchedulerInput =
  | SourceScheduler
  | readonly SourceScheduler[]
  | undefined;

export function normalizeSourceSchedulers(
  sources: SourceSchedulerInput,
  sourceScheduler: SourceScheduler | undefined,
): SourceScheduler[] {
  const list: SourceScheduler[] = [];
  if (Array.isArray(sources)) {
    for (const item of sources) {
      if (item !== null && typeof item === "object") list.push(item);
    }
  } else if (sources !== undefined && sources !== null && typeof sources === "object") {
    list.push(sources as SourceScheduler);
  }
  if (sourceScheduler !== undefined && sourceScheduler !== null && typeof sourceScheduler === "object") {
    list.push(sourceScheduler);
  }
  return list;
}
