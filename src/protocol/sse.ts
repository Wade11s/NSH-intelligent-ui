/**
 * Incremental SSE decoder and async frame reader for `iui/1` (SPEC §3.9).
 *
 * Handles arbitrary byte/character chunk boundaries with a streaming UTF-8
 * TextDecoder, blank-line event separation (LF, CRLF and lone CR), multi-line
 * `data:` joined with `\n`, comment/keep-alive lines, ignored `event`/`id`/
 * `retry` fields, coalesced events and trailing-buffer flush. Invalid JSON or
 * frames produce `E_FRAME_INVALID` diagnostics and never throw. Buffers and
 * emitted diagnostics are bounded, and aborting/breaking out cancels the
 * underlying source promptly.
 */

import {
  createDiagnostic,
  DiagnosticCollector,
  E_FRAME_INVALID,
  MAX_DIAGNOSTICS,
  type Diagnostic,
} from "./diagnostics";
import { parseFrame, type Frame } from "./frames";

export const DEFAULT_MAX_SSE_LINE_CHARS = 65_536;
export const DEFAULT_MAX_SSE_EVENT_BYTES = 262_144;
export const DEFAULT_MAX_SSE_DATA_LINES = 256;

export type SseChunk = string | Uint8Array | ArrayBuffer | ArrayBufferView;

export interface SseDecoderOptions {
  /** Called for every diagnostic accepted by the bounded collector. */
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  /** Maximum diagnostics retained/emitted before `W_DIAGNOSTIC_LIMIT` (default 100). */
  maxDiagnostics?: number;
  /** Maximum characters in one SSE line before it is dropped (default 64K). */
  maxLineChars?: number;
  /** Maximum UTF-8 bytes in one event's joined data lines (default 256K). */
  maxEventBytes?: number;
  /** Maximum number of `data:` lines in one event (default 256). */
  maxDataLines?: number;
}

function truncateText(value: string, max = 64): string {
  return value.length <= max ? value : value.slice(0, max);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "unknown error";
}

function normalizeLimit(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function bytesFromChunk(
  chunk: Exclude<SseChunk, string>,
): Uint8Array | undefined {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return undefined;
}

/**
 * Pure incremental SSE decoder. Feed chunks with `push` (bytes or text) and
 * call `flush` once at end-of-stream; both return the Frames completed by
 * that call.
 */
export class SseDecoder {
  readonly maxLineChars: number;
  readonly maxEventBytes: number;
  readonly maxDataLines: number;

  private decoder: TextDecoder;
  private lineChunks: string[] = [];
  private lineChars = 0;
  private lineOverflow = false;
  private skipLF = false;
  private dataLines: string[] = [];
  private eventBytes = 0;
  private eventOverflow = false;
  private readonly collector: DiagnosticCollector;
  private readonly onDiagnostic: ((diagnostic: Diagnostic) => void) | undefined;

  constructor(options: SseDecoderOptions = {}) {
    this.decoder = new TextDecoder("utf-8");
    this.maxLineChars = normalizeLimit(
      options.maxLineChars,
      DEFAULT_MAX_SSE_LINE_CHARS,
    );
    this.maxEventBytes = normalizeLimit(
      options.maxEventBytes,
      DEFAULT_MAX_SSE_EVENT_BYTES,
    );
    this.maxDataLines = normalizeLimit(
      options.maxDataLines,
      DEFAULT_MAX_SSE_DATA_LINES,
    );
    this.collector = new DiagnosticCollector({
      maxDiagnostics: normalizeLimit(options.maxDiagnostics, MAX_DIAGNOSTICS),
    });
    this.onDiagnostic = options.onDiagnostic;
  }

  /** Feed one chunk (arbitrary byte or string boundary); returns new Frames. */
  push(chunk: SseChunk): Frame[] {
    const frames: Frame[] = [];
    if (typeof chunk === "string") {
      if (chunk.length > 0) this.consumeText(chunk, frames);
      return frames;
    }
    const bytes = bytesFromChunk(chunk);
    if (bytes === undefined) return frames;
    const text = this.decoder.decode(bytes, { stream: true });
    if (text.length > 0) this.consumeText(text, frames);
    return frames;
  }

  /** Alias for `push`. */
  feed(chunk: SseChunk): Frame[] {
    return this.push(chunk);
  }

  /**
   * Flush decoder state, a trailing unterminated line, and any pending event.
   * Idempotent after the buffer is drained.
   */
  flush(): Frame[] {
    const frames: Frame[] = [];
    const tail = this.decoder.decode();
    if (tail.length > 0) this.consumeText(tail, frames);
    this.skipLF = false;
    if (
      this.lineChars > 0 ||
      this.lineChunks.length > 0 ||
      this.lineOverflow
    ) {
      this.finishLine(frames);
    }
    this.dispatchEvent(frames);
    return frames;
  }

  /** Alias for `flush`. */
  end(): Frame[] {
    return this.flush();
  }

  /** Snapshot of the bounded diagnostics collected so far. */
  diagnostics(): Diagnostic[] {
    return this.collector.list();
  }

  /** Reset buffered text, event data and diagnostics. */
  reset(): void {
    this.decoder = new TextDecoder("utf-8");
    this.lineChunks = [];
    this.lineChars = 0;
    this.lineOverflow = false;
    this.skipLF = false;
    this.dataLines = [];
    this.eventBytes = 0;
    this.eventOverflow = false;
    this.collector.clear();
  }

  /**
   * Record one diagnostic with the same dedupe/cap semantics as
   * `AnswerStore.reportDiagnostic`: callbacks fire only for accepted entries,
   * plus one trailing `W_DIAGNOSTIC_LIMIT` when the cap is reached.
   */
  reportDiagnostic(diagnostic: Diagnostic): boolean {
    const wasLimit = this.collector.limitReached;
    const added = this.collector.add(diagnostic);
    if (added) {
      const items = this.collector.list();
      this.emitDiagnostic(items[items.length - 1]);
      return true;
    }
    if (!wasLimit && this.collector.limitReached) {
      const items = this.collector.list();
      this.emitDiagnostic(items[items.length - 1]);
    }
    return false;
  }

  private emitDiagnostic(diagnostic: Diagnostic): void {
    const callback = this.onDiagnostic;
    if (callback === undefined) return;
    try {
      callback(diagnostic);
    } catch {
      // Host diagnostic callbacks must never break stream decoding.
    }
  }

  private consumeText(text: string, frames: Frame[]): void {
    const length = text.length;
    let pos = 0;
    if (this.skipLF) {
      this.skipLF = false;
      if (text.charCodeAt(0) === 10) pos = 1;
    }
    let segmentStart = pos;
    while (pos < length) {
      const code = text.charCodeAt(pos);
      if (code === 10) {
        this.appendLineSegment(text, segmentStart, pos);
        this.finishLine(frames);
        pos += 1;
        segmentStart = pos;
      } else if (code === 13) {
        this.appendLineSegment(text, segmentStart, pos);
        this.finishLine(frames);
        if (pos + 1 < length && text.charCodeAt(pos + 1) === 10) {
          pos += 2;
        } else {
          pos += 1;
          if (pos >= length) this.skipLF = true;
        }
        segmentStart = pos;
      } else {
        pos += 1;
      }
    }
    if (segmentStart < length) {
      this.appendLineSegment(text, segmentStart, length);
    }
  }

  private appendLineSegment(text: string, start: number, end: number): void {
    const length = end - start;
    if (length <= 0) return;
    if (this.lineOverflow) return;
    if (this.lineChars + length > this.maxLineChars) {
      this.overflowLine();
      return;
    }
    this.lineChunks.push(text.slice(start, end));
    this.lineChars += length;
  }

  private overflowLine(): void {
    this.lineOverflow = true;
    this.lineChunks = [];
    this.lineChars = 0;
    if (!this.eventOverflow) {
      this.overflowEvent(
        `SSE line exceeds maxLineChars (${this.maxLineChars}); dropping line`,
        { kind: "line", limit: this.maxLineChars },
      );
    }
  }

  private overflowEvent(message: string, detail: unknown): void {
    if (!this.eventOverflow) {
      this.reportDiagnostic(
        createDiagnostic(E_FRAME_INVALID, truncateText(message, 100), {
          detail,
        }),
      );
    }
    this.eventOverflow = true;
    this.dataLines = [];
    this.eventBytes = 0;
  }

  private resetEvent(): void {
    this.dataLines = [];
    this.eventBytes = 0;
    this.eventOverflow = false;
  }

  private finishLine(frames: Frame[]): void {
    if (this.lineOverflow) {
      this.lineOverflow = false;
      this.lineChunks = [];
      this.lineChars = 0;
      return;
    }
    const line = this.lineChunks.length === 0 ? "" : this.lineChunks.join("");
    this.lineChunks = [];
    this.lineChars = 0;
    this.processLine(line, frames);
  }

  private processLine(line: string, frames: Frame[]): void {
    if (line.length === 0) {
      this.dispatchEvent(frames);
      return;
    }
    if (this.eventOverflow) return;
    if (line.charAt(0) === ":") {
      // SSE comment / keep-alive.
      return;
    }
    let field: string;
    let value: string;
    const colon = line.indexOf(":");
    if (colon < 0) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colon);
      value = line.slice(colon + 1);
      if (value.charAt(0) === " ") value = value.slice(1);
    }
    if (field !== "data") {
      // `event`, `id`, `retry` and unknown fields are tolerated and ignored.
      return;
    }
    const bytes =
      utf8ByteLength(value) + (this.dataLines.length > 0 ? 1 : 0);
    if (this.dataLines.length >= this.maxDataLines) {
      this.overflowEvent(
        `SSE event exceeds maxDataLines (${this.maxDataLines}); dropping event`,
        { kind: "data-lines", limit: this.maxDataLines },
      );
      return;
    }
    if (this.eventBytes + bytes > this.maxEventBytes) {
      this.overflowEvent(
        `SSE event exceeds maxEventBytes (${this.maxEventBytes}); dropping event`,
        { kind: "event-bytes", limit: this.maxEventBytes },
      );
      return;
    }
    this.dataLines.push(value);
    this.eventBytes += bytes;
  }

  private dispatchEvent(frames: Frame[]): void {
    if (this.eventOverflow) {
      this.resetEvent();
      return;
    }
    if (this.dataLines.length === 0) return;
    const payload = this.dataLines.join("\n");
    this.resetEvent();
    const result = parseFrame(payload);
    for (const diagnostic of result.diagnostics) {
      this.reportDiagnostic(diagnostic);
    }
    if (result.ok && result.frame !== undefined) {
      frames.push(result.frame);
    }
  }
}

/** Alias matching the protocol name in docs/tests. */
export const SSEDecoder = SseDecoder;

export interface ReadAnswerFramesOptions extends SseDecoderOptions {
  /** Stop reading when aborted; cancels the underlying source promptly. */
  signal?: AbortSignal;
  /** Called for each accepted Frame before it is yielded. */
  onFrame?: (frame: Frame) => void;
  /**
   * When true, transport read/open failures (as opposed to malformed individual
   * SSE data frames) throw after reporting `E_FRAME_INVALID` to `onDiagnostic`.
   * Default false preserves the non-throwing diagnostic-and-stop contract.
   */
  throwOnStreamError?: boolean;
}

interface AsyncIteratorLike<T> {
  [Symbol.asyncIterator](): AsyncIterator<T>;
}

interface IteratorLike<T> {
  [Symbol.iterator](): Iterator<T>;
}

interface ReaderLike<T> {
  read(): Promise<{ done: boolean; value?: T }>;
  cancel?(): Promise<unknown> | unknown;
  releaseLock?(): void;
}

interface ReadableStreamLike<T> {
  getReader(): ReaderLike<T>;
}

interface ChunkResult {
  done: boolean;
  value?: SseChunk;
}

interface ChunkCursor {
  next(): Promise<ChunkResult>;
  cancel(): void;
}

const ABORTED = Symbol("aborted");
type Aborted = typeof ABORTED;

interface AbortState {
  readonly promise: Promise<void>;
  aborted(): boolean;
  dispose(): void;
}

function createAbortState(signal?: AbortSignal): AbortState {
  let aborted = signal !== undefined && signal.aborted;
  let resolveAbort!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveAbort = resolve;
  });
  const onAbort = (): void => {
    if (aborted) return;
    aborted = true;
    resolveAbort();
  };
  if (signal !== undefined) {
    if (signal.aborted) {
      resolveAbort();
    } else {
      signal.addEventListener("abort", onAbort);
    }
  }
  return {
    promise,
    aborted: () => aborted || (signal !== undefined && signal.aborted),
    dispose: () => {
      if (signal !== undefined) {
        try {
          signal.removeEventListener("abort", onAbort);
        } catch {
          // Listener cleanup must never break teardown.
        }
      }
    },
  };
}

async function raceAbort<T>(
  promise: Promise<T>,
  abort: AbortState,
): Promise<T | Aborted> {
  if (abort.aborted()) return ABORTED;
  // Ensure late rejections after an abort win never go unhandled.
  promise.catch(() => {});
  const result = await Promise.race([
    promise.then((value) => ({ kind: "value" as const, value })),
    abort.promise.then(() => ({ kind: "aborted" as const })),
  ]);
  return result.kind === "aborted" ? ABORTED : result.value;
}

function hasAsyncIterator(value: unknown): value is AsyncIteratorLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { [Symbol.asyncIterator]?: unknown };
  return typeof candidate[Symbol.asyncIterator] === "function";
}

function hasIterator(value: unknown): value is IteratorLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { [Symbol.iterator]?: unknown };
  return typeof candidate[Symbol.iterator] === "function";
}

function isReadableStreamLike(value: unknown): value is ReadableStreamLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { getReader?: unknown };
  return typeof candidate.getReader === "function";
}

function emptyCursor(): ChunkCursor {
  return {
    next: () => Promise.resolve({ done: true }),
    cancel: () => {},
  };
}

function singleCursor(chunk: SseChunk): ChunkCursor {
  let sent = false;
  return {
    next: () => {
      if (sent) return Promise.resolve({ done: true });
      sent = true;
      return Promise.resolve({ done: false, value: chunk });
    },
    cancel: () => {
      sent = true;
    },
  };
}

function asyncCursor(iterable: AsyncIteratorLike<unknown>): ChunkCursor {
  const iterator = iterable[Symbol.asyncIterator]();
  let closed = false;
  return {
    next: () => {
      try {
        return Promise.resolve(iterator.next()).then((result) =>
          result.done === true
            ? { done: true }
            : { done: false, value: result.value as SseChunk },
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    cancel: () => {
      if (closed) return;
      closed = true;
      if (typeof iterator.return === "function") {
        try {
          const pending = iterator.return();
          if (
            pending !== undefined &&
            pending !== null &&
            typeof (pending as Promise<unknown>).catch === "function"
          ) {
            (pending as Promise<unknown>).catch(() => {});
          }
        } catch {
          // Cancellation failures must not break teardown.
        }
      }
    },
  };
}

function syncCursor(iterable: IteratorLike<unknown>): ChunkCursor {
  const iterator = iterable[Symbol.iterator]();
  let closed = false;
  return {
    next: () => {
      try {
        const result = iterator.next();
        return Promise.resolve(
          result.done === true
            ? { done: true }
            : { done: false, value: result.value as SseChunk },
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    cancel: () => {
      if (closed) return;
      closed = true;
      if (typeof iterator.return === "function") {
        try {
          iterator.return();
        } catch {
          // Cancellation failures must not break teardown.
        }
      }
    },
  };
}

function streamCursor(stream: ReadableStreamLike<unknown>): ChunkCursor {
  const reader = stream.getReader();
  let closed = false;
  let released = false;
  const release = (): void => {
    if (released) return;
    try {
      if (typeof reader.releaseLock === "function") reader.releaseLock();
      released = true;
    } catch {
      // Retry once the cancel promise settles if a read was pending.
    }
  };
  return {
    next: () => {
      try {
        return Promise.resolve(reader.read()).then((result) =>
          result.done === true
            ? { done: true }
            : { done: false, value: result.value as SseChunk },
        );
      } catch (error) {
        return Promise.reject(error);
      }
    },
    cancel: () => {
      if (closed) {
        release();
        return;
      }
      closed = true;
      let pending: Promise<unknown> | undefined;
      try {
        if (typeof reader.cancel === "function") {
          pending = Promise.resolve(reader.cancel());
        }
      } catch {
        // Cancellation failures must not break teardown.
      }
      release();
      if (!released && pending !== undefined) {
        pending.then(release, release);
      } else if (pending !== undefined) {
        pending.catch(() => {});
      }
    },
  };
}

function cursorForBody(body: unknown): ChunkCursor {
  if (typeof body === "string") return singleCursor(body);
  if (isReadableStreamLike(body)) return streamCursor(body);
  if (hasAsyncIterator(body)) return asyncCursor(body);
  if (hasIterator(body)) return syncCursor(body);
  return emptyCursor();
}

/**
 * Accepts a Response-like object with a `body`, a direct ReadableStream /
 * async iterable / iterable of chunks, or a raw SSE string.
 */
export type AnswerFrameSource =
  | string
  | AsyncIteratorLike<SseChunk>
  | IteratorLike<SseChunk>
  | ReadableStreamLike<SseChunk>
  | {
      readonly body?: unknown;
      readonly text?: () => Promise<string>;
    };

async function openCursor(
  source: AnswerFrameSource,
  abort: AbortState,
): Promise<ChunkCursor | undefined> {
  if (abort.aborted()) return undefined;
  if (typeof source === "string") return singleCursor(source);
  if (typeof source === "object" && source !== null) {
    const container = source as { body?: unknown; text?: unknown };
    if ("body" in container) {
      const body = container.body;
      if (body !== undefined && body !== null) return cursorForBody(body);
      if (typeof container.text === "function") {
        const textFn = container.text as () => Promise<string>;
        const pending = Promise.resolve(textFn());
        const result = await raceAbort(pending, abort);
        if (result === ABORTED) return undefined;
        if (typeof result === "string" && result.length > 0) {
          return singleCursor(result);
        }
        return emptyCursor();
      }
      return emptyCursor();
    }
  }
  return cursorForBody(source);
}

type NextOutcome =
  | { kind: "chunk"; value?: SseChunk }
  | { kind: "done" }
  | { kind: "aborted" };

async function nextChunk(
  cursor: ChunkCursor,
  abort: AbortState,
): Promise<NextOutcome> {
  if (abort.aborted()) return { kind: "aborted" };
  const pending = cursor.next();
  const result = await raceAbort(pending, abort);
  if (result === ABORTED) return { kind: "aborted" };
  return result.done
    ? { kind: "done" }
    : { kind: "chunk", value: result.value };
}

function reportStreamFailure(decoder: SseDecoder, error: unknown): void {
  const message = truncateText(errorText(error));
  decoder.reportDiagnostic(
    createDiagnostic(
      E_FRAME_INVALID,
      `SSE stream read failed: ${message}`,
      { detail: { reason: message } },
    ),
  );
}

function emitFrame(
  frame: Frame,
  options: ReadAnswerFramesOptions,
): void {
  if (options.onFrame === undefined) return;
  try {
    options.onFrame(frame);
  } catch {
    // Host frame callbacks must never break stream reading.
  }
}

/**
 * Read `iui/1` Frames from a Response-like body or chunk iterable. Yields
 * every valid Frame in arrival order; invalid JSON/frames are reported via
 * `options.onDiagnostic` and skipped without throwing. Transport read/open
 * failures are reported via `onDiagnostic` and stop iteration without throwing
 * unless `options.throwOnStreamError` is true. Aborting or breaking out of
 * iteration cancels the underlying reader/iterator promptly.
 */
export async function* readAnswerFrames(
  source: AnswerFrameSource,
  options: ReadAnswerFramesOptions = {},
): AsyncGenerator<Frame, void, unknown> {
  const abort = createAbortState(options.signal);
  const decoder = new SseDecoder(options);
  let cursor: ChunkCursor | undefined;
  let failed = false;

  try {
    if (abort.aborted()) return;
    try {
      cursor = await openCursor(source, abort);
    } catch (error) {
      if (abort.aborted()) return;
      reportStreamFailure(decoder, error);
      if (options.throwOnStreamError) throw error;
      return;
    }
    if (cursor === undefined || abort.aborted()) return;

    while (true) {
      if (abort.aborted()) return;
      let next: NextOutcome;
      try {
        next = await nextChunk(cursor, abort);
      } catch (error) {
        if (abort.aborted()) return;
        reportStreamFailure(decoder, error);
        if (options.throwOnStreamError) throw error;
        failed = true;
        break;
      }
      if (next.kind === "aborted") return;
      if (next.kind === "done") break;
      if (next.value !== undefined && next.value !== null) {
        const frames = decoder.push(next.value as SseChunk);
        for (const frame of frames) {
          if (abort.aborted()) return;
          emitFrame(frame, options);
          yield frame;
        }
      }
    }

    if (failed || abort.aborted()) return;
    const frames = decoder.flush();
    for (const frame of frames) {
      if (abort.aborted()) return;
      emitFrame(frame, options);
      yield frame;
    }
  } finally {
    if (cursor !== undefined) cursor.cancel();
    abort.dispose();
  }
}
