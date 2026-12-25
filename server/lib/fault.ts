/**
 * Fault injection configuration, clamping, and the streaming delta emitter
 * used by `POST /answer` (SPEC §8.2, Issue #18 / IU-031).
 *
 * Fault semantics (documented for tests and the lab):
 * - `chunk`: split every outgoing `answer.delta` text into slices of at most
 *   N Unicode code points (clamped 1..10000). Concatenation is identical.
 * - `burst`: group up to K outgoing delta slices into one `answer.delta`
 *   emission by concatenating them (clamped 1..1000). Concatenation is
 *   identical. Applied after `chunk` slicing.
 * - `jitter`: random delay in [0, jitter] ms before every `answer.delta`
 *   emission after the first (clamped 0..2000). Timers are cleared on abort.
 * - `abortAt`: after M answer characters (code points) have been emitted,
 *   abort mid-stream (truncating at exactly M characters). `abortMode` is
 *   `"clean"` (default: emit `answer.done` with `finishReason: "abort"` then
 *   close) or `"hard"` (terminate the stream without a done frame).
 * - `maxTokens`: overrides upstream `max_tokens` (clamped 1..200000).
 */

export type AbortMode = "clean" | "hard";

export interface FaultConfig {
  chunk?: number;
  jitter: number;
  burst: number;
  abortAt?: number;
  maxTokens?: number;
  abortMode: AbortMode;
}

export interface FaultInput {
  chunk?: unknown;
  jitter?: unknown;
  burst?: unknown;
  abortAt?: unknown;
  maxTokens?: unknown;
  abortMode?: unknown;
}

export const FAULT_LIMITS = {
  chunkMin: 1,
  chunkMax: 10_000,
  jitterMin: 0,
  jitterMax: 2_000,
  burstMin: 1,
  burstMax: 1_000,
  abortAtMin: 0,
  abortAtMax: 10_000_000,
  maxTokensMin: 1,
  maxTokensMax: 200_000,
} as const;

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function clampInt(value: number, min: number, max: number): number {
  const rounded = Math.floor(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function clampNumber(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function parseAbortMode(value: unknown): AbortMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "hard") return "hard";
  if (normalized === "clean") return "clean";
  return undefined;
}

/**
 * Parse a partial fault input (body `fault` object or query parameters).
 * Unknown keys and non-numeric values are ignored; numeric values are
 * clamped to their documented ranges.
 */
export function parseFaultPartial(input: unknown): Partial<FaultConfig> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const record = input as Record<string, unknown>;
  const partial: Partial<FaultConfig> = {};
  const chunk = toFiniteNumber(record.chunk);
  if (chunk !== undefined) {
    partial.chunk = clampInt(chunk, FAULT_LIMITS.chunkMin, FAULT_LIMITS.chunkMax);
  }
  const jitter = toFiniteNumber(record.jitter);
  if (jitter !== undefined) {
    partial.jitter = clampNumber(
      jitter,
      FAULT_LIMITS.jitterMin,
      FAULT_LIMITS.jitterMax,
    );
  }
  const burst = toFiniteNumber(record.burst);
  if (burst !== undefined) {
    partial.burst = clampInt(burst, FAULT_LIMITS.burstMin, FAULT_LIMITS.burstMax);
  }
  const abortAt = toFiniteNumber(record.abortAt);
  if (abortAt !== undefined) {
    partial.abortAt = clampInt(
      abortAt,
      FAULT_LIMITS.abortAtMin,
      FAULT_LIMITS.abortAtMax,
    );
  }
  const maxTokens = toFiniteNumber(record.maxTokens);
  if (maxTokens !== undefined) {
    partial.maxTokens = clampInt(
      maxTokens,
      FAULT_LIMITS.maxTokensMin,
      FAULT_LIMITS.maxTokensMax,
    );
  }
  const abortMode = parseAbortMode(record.abortMode);
  if (abortMode !== undefined) partial.abortMode = abortMode;
  return partial;
}

/** Parse fault injection values from `/answer` query parameters. */
export function parseFaultQuery(params: URLSearchParams): Partial<FaultConfig> {
  const record: Record<string, unknown> = {};
  for (const key of [
    "chunk",
    "jitter",
    "burst",
    "abortAt",
    "maxTokens",
    "abortMode",
  ]) {
    if (params.has(key)) {
      const value = params.get(key);
      if (value !== null) record[key] = value;
    }
  }
  return parseFaultPartial(record);
}

/** Merge body + query fault partials (query wins) into a full config. */
export function normalizeFault(
  ...partials: Array<Partial<FaultConfig> | undefined>
): FaultConfig {
  const merged: FaultConfig = { jitter: 0, burst: 1, abortMode: "clean" };
  for (const partial of partials) {
    if (partial === undefined) continue;
    if (partial.chunk !== undefined) merged.chunk = partial.chunk;
    if (partial.jitter !== undefined) merged.jitter = partial.jitter;
    if (partial.burst !== undefined) merged.burst = partial.burst;
    if (partial.abortAt !== undefined) merged.abortAt = partial.abortAt;
    if (partial.maxTokens !== undefined) merged.maxTokens = partial.maxTokens;
    if (partial.abortMode !== undefined) merged.abortMode = partial.abortMode;
  }
  return merged;
}

/** Abort-aware sleep; clears its timer immediately when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  if (signal !== undefined && signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      if (signal !== undefined) {
        try {
          signal.removeEventListener("abort", onAbort);
        } catch {
          // Ignore listener cleanup failures.
        }
      }
    };
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      cleanup();
      resolve();
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    if (signal !== undefined) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export interface FaultEmitterOptions {
  fault: FaultConfig;
  /** Called with each outgoing (possibly batched) `answer.delta` text. */
  emit: (text: string) => Promise<void> | void;
  signal?: AbortSignal;
  random?: () => number;
}

/**
 * Stateful delta emitter applying chunk slicing, burst batching, jitter and
 * abortAt truncation. `push()` accepts upstream content deltas; `finish()`
 * flushes any pending burst; `aborted` / `hardAbort` report abortAt state.
 */
export class FaultDeltaEmitter {
  private readonly fault: FaultConfig;
  private readonly emitFn: (text: string) => Promise<void> | void;
  private readonly signal: AbortSignal | undefined;
  private readonly random: () => number;
  private pending: string[] = [];
  private acceptedChars = 0;
  private emittedDeltaCount = 0;
  private abortedFlag = false;
  private hardFlag = false;
  private finished = false;

  constructor(options: FaultEmitterOptions) {
    this.fault = options.fault;
    this.emitFn = options.emit;
    this.signal = options.signal;
    this.random = options.random ?? Math.random;
  }

  get aborted(): boolean {
    return this.abortedFlag;
  }

  get hardAbort(): boolean {
    return this.hardFlag;
  }

  get emittedChars(): number {
    return this.acceptedChars;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  private isStopped(): boolean {
    return this.signal !== undefined && this.signal.aborted;
  }

  /** Feed one upstream content delta through the fault pipeline. */
  async push(text: string): Promise<void> {
    if (this.abortedFlag || this.finished || this.isStopped()) return;
    if (typeof text !== "string" || text.length === 0) return;
    const points = Array.from(text);
    let limit = points.length;
    let truncate = false;
    if (this.fault.abortAt !== undefined) {
      const remaining = this.fault.abortAt - this.acceptedChars;
      if (remaining <= 0) {
        this.abortedFlag = true;
        this.hardFlag = this.fault.abortMode === "hard";
        return;
      }
      if (limit > remaining) {
        limit = remaining;
        truncate = true;
      }
    }
    let index = 0;
    while (index < limit) {
      if (this.isStopped()) return;
      const chunkSize = this.fault.chunk ?? limit - index;
      const take = Math.min(chunkSize, limit - index);
      const slice = points.slice(index, index + take).join("");
      index += take;
      this.acceptedChars += take;
      this.pending.push(slice);
      if (this.pending.length >= this.fault.burst) {
        await this.flush();
        if (this.abortedFlag || this.isStopped()) return;
      }
    }
    const reachedAbortAt =
      truncate ||
      (this.fault.abortAt !== undefined &&
        this.acceptedChars >= this.fault.abortAt);
    if (reachedAbortAt) {
      await this.flush();
      this.abortedFlag = true;
      this.hardFlag = this.fault.abortMode === "hard";
    }
  }

  /** Emit any buffered burst slices now (used before reasoning frames). */
  async flushPending(): Promise<void> {
    if (this.abortedFlag || this.finished || this.isStopped()) return;
    await this.flush();
  }

  /** Flush remaining buffered slices at end of upstream stream. */
  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    if (this.abortedFlag || this.isStopped()) return;
    await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.pending.length === 0) return;
    if (this.isStopped()) {
      this.pending = [];
      return;
    }
    const text = this.pending.join("");
    this.pending = [];
    if (this.emittedDeltaCount > 0 && this.fault.jitter > 0) {
      const raw = this.random();
      const fraction = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
      await sleep(fraction * this.fault.jitter, this.signal);
    }
    if (this.isStopped()) return;
    this.emittedDeltaCount += 1;
    await this.emitFn(text);
  }
}
