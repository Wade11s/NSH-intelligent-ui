/**
 * Deterministic timed chunk replay helper for the lab performance and
 * state-preservation tests (IU-012).
 *
 * The helper is intentionally small and pure: it turns an answer (or explicit
 * parts) into timed chunks and schedules them with `setTimeout` on the app's
 * clock. Under `nsh test` with `open(entry, { clock: {} })`, the manual clock
 * drives those timers (`app.clock.fastForward` / `app.wait`), so chunk
 * boundaries are repeatable and never depend on wall-clock speed.
 *
 * Full gateway Trace JSONL replay (header + Frame lines with `t` offsets) is
 * out of scope here and remains IU-013 / IU-031.
 */

export interface TimedChunk {
  /** Text appended to the raw answer when this chunk fires. */
  readonly text: string;
  /** Delay in milliseconds after the previous chunk (0 for the first chunk). */
  readonly delayMs: number;
}

export interface ReplayState {
  /** Cumulative raw answer text so far. */
  readonly raw: string;
  /** Number of chunks applied so far. */
  readonly chunkIndex: number;
  /** Total chunks in the replay. */
  readonly totalChunks: number;
  /** True while later chunks are still pending. */
  readonly streaming: boolean;
  /** True once every chunk has been applied. */
  readonly done: boolean;
}

/** Split `text` into `chunkCount` roughly equal chunks (Unicode-safe). */
export function splitIntoChunks(text: string, chunkCount: number): string[] {
  const chars = Array.from(text);
  if (chars.length === 0) return [""];
  const count = Math.max(1, Math.min(Math.floor(chunkCount), chars.length));
  const size = Math.ceil(chars.length / count);
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    chunks.push(chars.slice(index, index + size).join(""));
  }
  return chunks;
}

/** Build timed chunks from an answer, splitting it into equal chunks. */
export function timedChunksFromText(
  text: string,
  options: { chunkCount?: number; delayMs?: number } = {},
): TimedChunk[] {
  const delayMs = options.delayMs ?? 1000;
  const parts = splitIntoChunks(text, options.chunkCount ?? 10);
  return timedChunks(parts, delayMs);
}

/** Build timed chunks from explicit parts; the first chunk fires immediately. */
export function timedChunks(
  parts: readonly string[],
  delayMs: number,
): TimedChunk[] {
  return parts.map((text, index) => ({
    text,
    delayMs: index === 0 ? 0 : delayMs,
  }));
}

/**
 * Start replaying `chunks`. The first chunk applies synchronously, then each
 * later chunk fires `delayMs` after the previous one on the current clock.
 * Returns a cleanup function that cancels any pending timer.
 */
export function startTimedReplay(
  chunks: readonly TimedChunk[],
  onState: (state: ReplayState) => void,
): () => void {
  let raw = "";
  let index = 0;
  let streaming = chunks.length > 0;
  let timer: number | undefined;
  let disposed = false;

  const emit = (): void => {
    onState({
      raw,
      chunkIndex: index,
      totalChunks: chunks.length,
      streaming,
      done: !streaming,
    });
  };

  const scheduleNext = (): void => {
    if (disposed || index >= chunks.length) return;
    const chunk = chunks[index];
    if (index === 0) {
      apply(chunk);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      apply(chunk);
    }, chunk.delayMs);
  };

  const apply = (chunk: TimedChunk): void => {
    if (disposed) return;
    raw += chunk.text;
    index += 1;
    streaming = index < chunks.length;
    emit();
    scheduleNext();
  };

  emit();
  scheduleNext();

  return () => {
    disposed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
