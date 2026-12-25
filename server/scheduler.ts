/**
 * Server-side early-trigger source scheduler (SPEC §7.3, §3.6, §3.9; IU-033).
 *
 * Pure, deterministic, and injectable: tools, clock, timers, and the frame
 * sink are supplied by the caller. The scheduler never imports NSH modules and
 * never executes model-authored code: `args` ASTs are evaluated through the
 * shared IU-Expr AST interpreter against an empty (runtime-free) scope.
 *
 * Semantics:
 * - Trigger requires a valid explicit `id`, `event.serverSafe === true`, and a
 *   registered tool name. Unsafe/runtime-dependent args are skipped silently
 *   (`skippedUnsafeArgs`); the client remains responsible for them. Source
 *   names not registered in `tools` are skipped silently (`skippedUnknownTool`)
 *   with NO `answer.patch`: marking a slot server-managed would block client
 *   tool fallback/configuration (SPEC §3.6, §7.3).
 * - `args` are evaluated to plain JSON only, canonicalized with sorted object
 *   keys, and rejected when larger than `maxArgsBytes` (default 64 KiB) as
 *   measured with the shared UTF-8 JSON byte helper (`measureJsonBytes`).
 * - Dedupe key is `(id, source, canonicalArgsJson)` for the whole answer:
 *   each unique key triggers at most once. Duplicate events increment
 *   `deduped` and never call the tool or emit a second patch.
 * - Concurrency is capped (default 4) with a FIFO queue.
 * - Timeout defaults to 10 s (per-tool `timeoutMs` may override). On timeout
 *   the tool's per-call AbortController is aborted, one sanitized error patch
 *   `{ key: id, error: "Source request timed out" }` is emitted, and any late
 *   resolution/rejection is ignored.
 * - Errors become sanitized patches: only allowlisted fixed messages are
 *   forwarded; every other error maps to `"Source request failed"` so raw
 *   messages, URLs, stack traces, and secrets never reach the client.
 * - `finish()` is called at normal answer end; `abort(reason?)` on client
 *   disconnect/user stop (`dispose()` is a documented alias for `abort()`).
 *   Both are idempotent, abort every in-flight controller, clear timers and
 *   the queue, discard late tool results without emitting error patches, and
 *   emit a final summary exactly once (`onSummary`).
 */

import type { SourceTagEvent } from "./lib/compiler-pass.ts";
import { evaluateExpressionResult } from "../src/expr/evaluator.ts";
import {
  parseFrame,
  type AnswerPatchFrame,
  type Frame,
} from "../src/protocol/frames.ts";
import { isValidNodeId } from "../src/protocol/ids.ts";
import { measureJsonBytes } from "../src/store/measure.ts";
import type {
  ToolCallContext,
  ToolDef,
  ToolEntry,
  ToolFn,
} from "./tools/types.ts";

export type { ToolCallContext, ToolDef, ToolEntry, ToolFn };

export const DEFAULT_MAX_CONCURRENCY = 4;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_ARGS_BYTES = 64 * 1024;
/**
 * Slightly below the client store's `maxDataSlotBytes` (1 MiB) so the SSE
 * envelope always fits and the client never rejects an emitted patch.
 */
export const DEFAULT_MAX_RESULT_BYTES = 1024 * 1024 - 4096;

export const SAFE_ERROR_GENERIC = "Source request failed";
export const SAFE_ERROR_TIMEOUT = "Source request timed out";
export const SAFE_ERROR_INVALID_ARGS = "Invalid source arguments";

/**
 * Fixed messages that server tools may surface to clients. Any other error
 * message is replaced with `SAFE_ERROR_GENERIC`.
 */
export const SAFE_TOOL_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  "City not found",
  "Invalid weather arguments",
  "Weather service unavailable",
  "Image search unavailable",
  "Invalid image query",
  "Image search failed",
  SAFE_ERROR_GENERIC,
  SAFE_ERROR_TIMEOUT,
  SAFE_ERROR_INVALID_ARGS,
]);

export interface ServerSourceSchedulerOptions {
  /** Registered host tools keyed by source name (e.g. `weather.forecast`). */
  tools: Record<string, ToolEntry>;
  /** Maximum simultaneously running tools (default 4). */
  maxConcurrency?: number;
  /** Default per-call timeout in ms (default 10_000). */
  timeoutMs?: number;
  /** Clock for record timestamps (default `Date.now`). */
  now?: () => number;
  /** Timer injection for deterministic timeout tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  /** Timer cleanup injection (paired with `setTimer`). */
  clearTimer?: (handle: unknown) => void;
  /** Maximum canonical JSON args size in UTF-8 bytes (default 64 KiB). */
  maxArgsBytes?: number;
  /** Maximum JSON result size in UTF-8 bytes (default 1 MiB - 4 KiB). */
  maxResultBytes?: number;
  /** Optional frame sink; can also be supplied per trigger context. */
  emitFrame?: (frame: Frame) => boolean;
  /** External AbortSignal; aborting it cancels all work (disconnect/stop). */
  signal?: AbortSignal;
  /** Called exactly once when the scheduler finishes or aborts. */
  onSummary?: (summary: SourceSchedulerSummary) => void;
}

export interface SourceTriggerContext {
  emitFrame?: (frame: Frame) => boolean;
  signal?: AbortSignal;
  traceId?: string;
  model?: string;
}

export interface SourceSchedulerCounters {
  triggered: number;
  deduped: number;
  skippedUnsafeArgs: number;
  skippedUnknownTool: number;
  active: number;
  queued: number;
  completed: number;
  failed: number;
  cancelled: number;
  timedOut: number;
}

export type SourceTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "timedOut"
  | "cancelled";

export interface SourceTaskRecord {
  id: string;
  source: string;
  startT?: number;
  patchT?: number;
  active: boolean;
  status: SourceTaskStatus;
  error?: string;
}

export type SchedulerState = "open" | "finished" | "aborted";

export interface SourceSchedulerSummary {
  state: SchedulerState;
  reason: string;
  counters: SourceSchedulerCounters;
  records: SourceTaskRecord[];
}

/** Shape compatible with `buildSystemPrompt({ tools })` (SPEC §7.4). */
export interface PromptToolSpec {
  name: string;
  description?: string;
  args?: unknown;
  parameters?: unknown;
}

function normalizeToolEntry(entry: ToolEntry): ToolDef | undefined {
  if (typeof entry === "function") return { run: entry };
  if (
    entry !== null &&
    typeof entry === "object" &&
    typeof entry.run === "function"
  ) {
    return entry;
  }
  return undefined;
}

/** Describe registered tools for the system prompt (sorted by name). */
export function buildPromptTools(
  tools: Record<string, ToolEntry>,
): PromptToolSpec[] {
  const specs: PromptToolSpec[] = [];
  if (tools === null || typeof tools !== "object") return specs;
  for (const name of Object.keys(tools).sort()) {
    if (name.length === 0) continue;
    const entry = normalizeToolEntry(tools[name]);
    const spec: PromptToolSpec = { name };
    if (entry?.description !== undefined) {
      const description = String(entry.description).replace(/\s+/g, " ").trim();
      if (description.length > 0) spec.description = description;
    }
    if (entry?.args !== undefined) spec.args = entry.args;
    if (entry?.parameters !== undefined) spec.parameters = entry.parameters;
    specs.push(spec);
  }
  return specs;
}

/** Sanitize a tool error to an allowlisted fixed message. */
export function sanitizeToolError(error: unknown): string {
  let message = "";
  if (error instanceof Error && typeof error.message === "string") {
    message = error.message;
  } else if (typeof error === "string") {
    message = error;
  }
  if (SAFE_TOOL_ERROR_MESSAGES.has(message)) return message;
  return SAFE_ERROR_GENERIC;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

interface CanonicalStock {
  nodes: number;
  bytes: number;
  maxBytes: number;
}

/**
 * Serialize a value to canonical JSON (sorted object keys) with strict JSON
 * compatibility and size limits. Returns `undefined` for unsupported values
 * (undefined members, functions, symbols, bigint, non-finite numbers, cycles,
 * non-plain objects) or when `maxBytes` is exceeded.
 */
function canonicalJsonInner(
  value: unknown,
  depth: number,
  stock: CanonicalStock,
  seen: Set<object>,
): string | undefined {
  if (stock.bytes > stock.maxBytes) return undefined;
  stock.nodes += 1;
  if (stock.nodes > 4096) return undefined;
  if (depth > 32) return undefined;
  if (value === null) {
    stock.bytes += 4;
    return "null";
  }
  const kind = typeof value;
  if (kind === "string") {
    const rendered = JSON.stringify(value);
    stock.bytes += rendered.length;
    return stock.bytes > stock.maxBytes ? undefined : rendered;
  }
  if (kind === "boolean") {
    const rendered = value ? "true" : "false";
    stock.bytes += rendered.length;
    return rendered;
  }
  if (kind === "number") {
    if (!Number.isFinite(value as number)) return undefined;
    const rendered = JSON.stringify(value);
    stock.bytes += rendered.length;
    return rendered;
  }
  if (kind !== "object") return undefined;
  const object = value as object;
  if (seen.has(object)) return undefined;
  if (Array.isArray(object)) {
    if (object.length > 1024) return undefined;
    seen.add(object);
    const parts: string[] = [];
    for (let i = 0; i < object.length; i++) {
      const rendered = canonicalJsonInner(object[i], depth + 1, stock, seen);
      if (rendered === undefined) {
        seen.delete(object);
        return undefined;
      }
      parts.push(rendered);
      if (stock.bytes > stock.maxBytes) {
        seen.delete(object);
        return undefined;
      }
    }
    seen.delete(object);
    stock.bytes += 2 + Math.max(0, parts.length - 1);
    if (stock.bytes > stock.maxBytes) return undefined;
    return `[${parts.join(",")}]`;
  }
  if (!isPlainRecord(object)) return undefined;
  let keys: string[];
  try {
    keys = Object.keys(object).sort();
  } catch {
    return undefined;
  }
  if (keys.length > 1024) return undefined;
  seen.add(object);
  const parts: string[] = [];
  for (const key of keys) {
    if (FORBIDDEN_JSON_KEYS.has(key)) {
      seen.delete(object);
      return undefined;
    }
    let member: unknown;
    try {
      member = object[key];
    } catch {
      seen.delete(object);
      return undefined;
    }
    if (member === undefined) {
      seen.delete(object);
      return undefined;
    }
    const rendered = canonicalJsonInner(member, depth + 1, stock, seen);
    if (rendered === undefined) {
      seen.delete(object);
      return undefined;
    }
    const renderedKey = JSON.stringify(key);
    stock.bytes += renderedKey.length + 1;
    parts.push(`${renderedKey}:${rendered}`);
    if (stock.bytes > stock.maxBytes) {
      seen.delete(object);
      return undefined;
    }
  }
  seen.delete(object);
  stock.bytes += 2 + Math.max(0, parts.length - 1);
  if (stock.bytes > stock.maxBytes) return undefined;
  return `{${parts.join(",")}}`;
}

export interface CanonicalArgsResult {
  ok: boolean;
  /** Canonical JSON string (`"undefined"` for absent args). */
  json?: string;
  /** Plain JSON clone passed to the tool. */
  value?: unknown;
}

export function canonicalizeArgs(
  args: unknown,
  maxBytes = DEFAULT_MAX_ARGS_BYTES,
): CanonicalArgsResult {
  if (args === undefined) {
    return { ok: true, json: "undefined", value: undefined };
  }
  // Use the store's exact bounded UTF-8 JSON measurement (stops early before
  // allocating a canonical string for oversized CJK/emoji payloads).
  const measured = measureJsonBytes(args, maxBytes);
  if (!measured.ok) return { ok: false };
  const stock: CanonicalStock = {
    nodes: 0,
    bytes: 0,
    maxBytes: Number.POSITIVE_INFINITY,
  };
  const json = canonicalJsonInner(args, 0, stock, new Set());
  if (json === undefined) return { ok: false };
  try {
    return { ok: true, json, value: JSON.parse(json) };
  } catch {
    return { ok: false };
  }
}

function sanitizeResult(
  value: unknown,
  maxBytes: number,
): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined) return { ok: true, value: null };
  const canonical = canonicalizeArgs(value, maxBytes);
  if (!canonical.ok) return { ok: false };
  return { ok: true, value: canonical.value };
}

interface TaskState {
  event: SourceTagEvent;
  tool: ToolDef;
  args: unknown;
  sink: (frame: Frame) => boolean;
  controller?: AbortController;
  timer?: unknown;
  settled: boolean;
  record: SourceTaskRecord;
}

const EMPTY_EXPR_SCOPE = Object.freeze({
  state: Object.freeze({}),
  data: undefined,
  answer: Object.freeze({ done: false }),
});

const ARGS_EXPR_BUDGET = Object.freeze({
  maxNodes: 128,
  maxDepth: 24,
  maxSteps: 1000,
  maxSourceLength: 16_384,
});

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

export class ServerSourceScheduler {
  private readonly tools: Record<string, ToolEntry>;
  private readonly maxConcurrency: number;
  private readonly timeoutMs: number;
  private readonly maxArgsBytes: number;
  private readonly maxResultBytes: number;
  private readonly now: () => number;
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (handle: unknown) => void;
  private readonly defaultSink: ((frame: Frame) => boolean) | undefined;
  private readonly onSummary:
    | ((summary: SourceSchedulerSummary) => void)
    | undefined;

  private stateValue: SchedulerState = "open";
  private terminalReason = "";
  private summaryEmitted = false;
  private readonly dedupe = new Set<string>();
  private readonly queue: TaskState[] = [];
  private readonly running = new Set<TaskState>();
  private readonly records: SourceTaskRecord[] = [];
  private readonly signalBindings = new Map<AbortSignal, () => void>();
  private readonly counters = {
    triggered: 0,
    deduped: 0,
    skippedUnsafeArgs: 0,
    skippedUnknownTool: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    timedOut: 0,
  };

  constructor(options: ServerSourceSchedulerOptions) {
    this.tools =
      options !== null &&
      typeof options === "object" &&
      options.tools !== null &&
      typeof options.tools === "object"
        ? options.tools
        : {};
    this.maxConcurrency = positiveInteger(
      options.maxConcurrency,
      DEFAULT_MAX_CONCURRENCY,
    );
    this.timeoutMs = positiveNumber(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.maxArgsBytes = positiveInteger(
      options.maxArgsBytes,
      DEFAULT_MAX_ARGS_BYTES,
    );
    this.maxResultBytes = positiveInteger(
      options.maxResultBytes,
      DEFAULT_MAX_RESULT_BYTES,
    );
    this.now = typeof options.now === "function" ? options.now : Date.now;
    this.setTimerFn =
      typeof options.setTimer === "function"
        ? options.setTimer
        : (fn, ms) => setTimeout(fn, ms);
    this.clearTimerFn =
      typeof options.clearTimer === "function"
        ? options.clearTimer
        : (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>);
    this.defaultSink =
      typeof options.emitFrame === "function" ? options.emitFrame : undefined;
    this.onSummary =
      typeof options.onSummary === "function" ? options.onSummary : undefined;
    if (options.signal !== undefined) {
      this.bindSignal(options.signal);
    }
  }

  get state(): SchedulerState {
    return this.stateValue;
  }

  getCounters(): SourceSchedulerCounters {
    return {
      ...this.counters,
      active: this.running.size,
      queued: this.queue.length,
    };
  }

  getRecords(): SourceTaskRecord[] {
    return this.records.map((record) => ({ ...record }));
  }

  summary(): SourceSchedulerSummary {
    return {
      state: this.stateValue,
      reason: this.terminalReason,
      counters: this.getCounters(),
      records: this.getRecords(),
    };
  }

  /** Normal answer end: cancel any incomplete tools and discard late results. */
  finish(): void {
    this.terminate("finished", "finish");
  }

  /** Client disconnect / user stop: cancel all work and discard late results. */
  abort(reason = "abort"): void {
    this.terminate("aborted", reason);
  }

  /** Alias for `abort("dispose")`; safe to call repeatedly. */
  dispose(): void {
    this.abort("dispose");
  }

  trigger(event: SourceTagEvent, context?: SourceTriggerContext): void {
    if (this.stateValue !== "open") return;
    if (context?.signal !== undefined) {
      this.bindSignal(context.signal);
      if (this.stateValue !== "open") return;
    }
    if (
      event === null ||
      typeof event !== "object" ||
      typeof event.id !== "string" ||
      !isValidNodeId(event.id) ||
      typeof event.source !== "string" ||
      event.source.length === 0
    ) {
      this.counters.skippedUnsafeArgs += 1;
      return;
    }
    const tool = Object.prototype.hasOwnProperty.call(this.tools, event.source)
      ? normalizeToolEntry(this.tools[event.source])
      : undefined;
    if (tool === undefined) {
      // Unregistered server tools are skipped silently: writing an error patch
      // would mark the slot server-managed and block client tool fallback.
      this.counters.skippedUnknownTool += 1;
      return;
    }

    if (event.serverSafe !== true) {
      // Runtime-dependent args stay client-managed (SPEC §7.3).
      this.counters.skippedUnsafeArgs += 1;
      return;
    }

    const sink = context?.emitFrame ?? this.defaultSink ?? (() => true);

    // Evaluate pure args against an empty scope: no runtime state exists here.
    let evaluatedArgs: unknown = undefined;
    if (event.argsAst !== undefined) {
      let result;
      try {
        result = evaluateExpressionResult(
          event.argsAst,
          EMPTY_EXPR_SCOPE,
          { silent: true, budget: ARGS_EXPR_BUDGET },
        );
      } catch {
        result = undefined;
      }
      if (result === undefined || !result.ok || result.value === undefined) {
        this.counters.skippedUnsafeArgs += 1;
        this.emitInvalidArgs(event.id, event.source, sink);
        return;
      }
      evaluatedArgs = result.value;
    }

    const canonical = canonicalizeArgs(evaluatedArgs, this.maxArgsBytes);
    if (!canonical.ok || canonical.json === undefined) {
      this.counters.skippedUnsafeArgs += 1;
      this.emitInvalidArgs(event.id, event.source, sink);
      return;
    }

    const dedupeKey = `${event.id}\u0000${event.source}\u0000${canonical.json}`;
    if (this.dedupe.has(dedupeKey)) {
      this.counters.deduped += 1;
      return;
    }
    this.dedupe.add(dedupeKey);

    this.counters.triggered += 1;

    const record: SourceTaskRecord = {
      id: event.id,
      source: event.source,
      active: false,
      status: "queued",
    };
    this.records.push(record);
    this.queue.push({
      event,
      tool,
      args: canonical.value,
      sink,
      settled: false,
      record,
    });
    this.pump();
  }

  private emitInvalidArgs(
    id: string,
    source: string,
    sink: (frame: Frame) => boolean,
  ): void {
    const nowT = this.now();
    this.records.push({
      id,
      source,
      startT: nowT,
      patchT: nowT,
      active: false,
      status: "failed",
      error: SAFE_ERROR_INVALID_ARGS,
    });
    this.counters.failed += 1;
    this.emitPatch(sink, {
      type: "answer.patch",
      key: id,
      error: SAFE_ERROR_INVALID_ARGS,
    });
  }

  private emitPatch(
    sink: (frame: Frame) => boolean,
    patch: AnswerPatchFrame,
  ): boolean {
    let parsed;
    try {
      parsed = parseFrame(patch);
    } catch {
      return false;
    }
    if (!parsed.ok || parsed.frame === undefined) return false;
    try {
      return sink(parsed.frame) !== false;
    } catch {
      return false;
    }
  }

  private pump(): void {
    while (
      this.stateValue === "open" &&
      this.running.size < this.maxConcurrency &&
      this.queue.length > 0
    ) {
      const task = this.queue.shift();
      if (task === undefined) break;
      if (task.settled) continue;
      this.startTask(task);
    }
  }

  private startTask(task: TaskState): void {
    if (this.stateValue !== "open" || task.settled) return;
    this.running.add(task);
    task.record.status = "running";
    task.record.startT = this.now();
    task.record.active = true;
    const controller = new AbortController();
    task.controller = controller;

    const toolTimeout =
      typeof task.tool.timeoutMs === "number" &&
      Number.isFinite(task.tool.timeoutMs) &&
      task.tool.timeoutMs > 0
        ? task.tool.timeoutMs
        : this.timeoutMs;
    if (toolTimeout > 0) {
      try {
        task.timer = this.setTimerFn(() => this.handleTimeout(task), toolTimeout);
      } catch {
        task.timer = undefined;
      }
    }

    const callContext: ToolCallContext = {
      signal: controller.signal,
      id: task.event.id,
      source: task.event.source,
    };
    let result: Promise<unknown>;
    try {
      result = Promise.resolve(task.tool.run(task.args, callContext));
    } catch (error) {
      this.handleFailure(task, error);
      return;
    }
    result.then(
      (value) => this.handleSuccess(task, value),
      (error) => this.handleFailure(task, error),
    );
  }

  private clearTaskTimer(task: TaskState): void {
    if (task.timer === undefined) return;
    const handle = task.timer;
    task.timer = undefined;
    try {
      this.clearTimerFn(handle);
    } catch {
      // Ignore timer cleanup failures.
    }
  }

  private releaseTask(task: TaskState): void {
    this.clearTaskTimer(task);
    task.record.active = false;
    if (this.running.delete(task)) {
      this.pump();
    }
  }

  private handleSuccess(task: TaskState, value: unknown): void {
    if (task.settled || this.stateValue !== "open") return;
    task.settled = true;
    const safe = sanitizeResult(value, this.maxResultBytes);
    if (!safe.ok) {
      task.record.status = "failed";
      task.record.error = SAFE_ERROR_GENERIC;
      task.record.patchT = this.now();
      this.counters.failed += 1;
      this.emitPatch(task.sink, {
        type: "answer.patch",
        key: task.event.id,
        error: SAFE_ERROR_GENERIC,
      });
      this.releaseTask(task);
      return;
    }
    const frame: AnswerPatchFrame = {
      type: "answer.patch",
      key: task.event.id,
      data: safe.value,
    };
    task.record.patchT = this.now();
    const emitted = this.emitPatch(task.sink, frame);
    if (emitted) {
      task.record.status = "completed";
      this.counters.completed += 1;
    } else {
      task.record.status = "cancelled";
      this.counters.cancelled += 1;
    }
    this.releaseTask(task);
  }

  private handleFailure(task: TaskState, error: unknown): void {
    if (task.settled || this.stateValue !== "open") return;
    task.settled = true;
    const message = sanitizeToolError(error);
    task.record.status = "failed";
    task.record.error = message;
    task.record.patchT = this.now();
    this.counters.failed += 1;
    this.emitPatch(task.sink, {
      type: "answer.patch",
      key: task.event.id,
      error: message,
    });
    this.releaseTask(task);
  }

  private handleTimeout(task: TaskState): void {
    if (task.settled || this.stateValue !== "open") return;
    task.settled = true;
    task.timer = undefined;
    try {
      task.controller?.abort();
    } catch {
      // Ignore abort failures.
    }
    task.record.status = "timedOut";
    task.record.error = SAFE_ERROR_TIMEOUT;
    task.record.patchT = this.now();
    this.counters.timedOut += 1;
    this.counters.failed += 1;
    this.emitPatch(task.sink, {
      type: "answer.patch",
      key: task.event.id,
      error: SAFE_ERROR_TIMEOUT,
    });
    this.releaseTask(task);
  }

  private bindSignal(signal: AbortSignal): void {
    if (this.signalBindings.has(signal)) return;
    if (signal.aborted) {
      this.abort("signal");
      return;
    }
    const onAbort = (): void => {
      this.abort("signal");
    };
    try {
      signal.addEventListener("abort", onAbort, { once: true });
      this.signalBindings.set(signal, onAbort);
    } catch {
      // Ignore signal listener failures.
    }
  }

  private cleanupSignals(): void {
    for (const [signal, listener] of this.signalBindings) {
      try {
        signal.removeEventListener("abort", listener);
      } catch {
        // Ignore listener cleanup failures.
      }
    }
    this.signalBindings.clear();
  }

  private terminate(nextState: SchedulerState, reason: string): void {
    if (this.stateValue !== "open") return;
    this.stateValue = nextState;
    this.terminalReason = reason;

    for (const task of Array.from(this.running)) {
      if (!task.settled) {
        task.settled = true;
        task.record.status = "cancelled";
        task.record.active = false;
        try {
          task.controller?.abort();
        } catch {
          // Ignore abort failures.
        }
        this.clearTaskTimer(task);
        this.counters.cancelled += 1;
      }
    }
    this.running.clear();

    for (const task of this.queue) {
      if (!task.settled) {
        task.settled = true;
        task.record.status = "cancelled";
        task.record.active = false;
        this.counters.cancelled += 1;
      }
    }
    this.queue.length = 0;
    this.cleanupSignals();

    if (!this.summaryEmitted) {
      this.summaryEmitted = true;
      if (this.onSummary !== undefined) {
        try {
          this.onSummary(this.summary());
        } catch {
          // Summary callbacks must never throw into the answer pipeline.
        }
      }
    }
  }
}
