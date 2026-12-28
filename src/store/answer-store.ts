/**
 * AnswerStore: per-answer reactive state, data slots, raw text/reasoning,
 * frame ingestion, action execution, diagnostics, and lifecycle
 * (SPEC §3.5, §3.6, §3.8, §3.9, §4.2).
 */

import {
  batch as nshBatch,
  signal,
  untracked,
  type Accessor,
  type Signal,
} from "nsh";
import {
  createDiagnostic,
  DiagnosticCollector,
  E_ANSWER_TOO_LARGE,
  E_FRAME_INVALID,
  W_ACTION_FAILED,
  W_INVALID_ACTION,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticInit,
  type DiagnosticInput,
} from "../protocol/diagnostics";
import { isValidNodeId } from "../protocol/ids";
import {
  isFinishReason,
  parseFrame,
  type AnswerMeta,
  type AnswerMetaFrame,
  type AnswerPatchFrame,
  type AnswerUsage,
  type FinishReason,
  type Frame,
} from "../protocol/frames";
import { isValidStateKey } from "../expr/security";
import type { NodePlan } from "../stream/stream-lexer";
import {
  buildBindPlan,
  executeAction as executeActionPlan,
  executeActionSource,
  type ActionEvent,
  type ActionFunction,
  type ActionPlan,
  type ActionResult,
  type ActionRuntimeOptions,
  type ActionTool,
  type BindPlan,
} from "../expr/action";
import type {
  DiagnosticSink,
  ExprAnswerState,
  ExprBudgetOptions,
  ExprCallable,
  Scope,
} from "../expr/evaluator";
import { combineAbortSignals } from "./abort";
import { measureJsonBytes } from "./measure";
import {
  normalizeSourceSchedulers,
  type SourceScheduler,
  type SourceSchedulerInput,
} from "./source";

export const DEFAULT_MAX_ANSWER_CHARS = 100_000;
export const DEFAULT_MAX_REASONING_CHARS = 65_536;
export const DEFAULT_MAX_STATE_KEYS = 200;
export const DEFAULT_MAX_DATA_SLOT_BYTES = 1_048_576;
export const DEFAULT_MAX_DATA_SLOTS = 500;
export const DEFAULT_MAX_DIAGNOSTICS = 100;


export interface AnswerStoreOptions {
  maxAnswerChars?: number;
  maxReasoningChars?: number;
  maxStateKeys?: number;
  maxDataSlots?: number;
  maxDataSlotBytes?: number;
  maxDiagnostics?: number;
  /** Host client tools used by `call(...)` actions and client sources. */
  tools?: Record<string, ActionTool>;
  /** Optional SourceScheduler hook(s) attached to this answer lifecycle. */
  sources?: SourceSchedulerInput;
  /** Convenience alias for a single scheduler. */
  sourceScheduler?: SourceScheduler;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  onEvent?: (event: ActionEvent) => void | Promise<void>;
}

export interface StoreScopeOptions {
  data?: unknown;
  props?: Record<string, unknown>;
  functions?: Record<string, ExprCallable>;
  locals?: Record<string, unknown>;
  key?: string;
  allowFunctions?: readonly string[];
}

export interface StoreActionOptions {
  key?: string;
  attr?: string;
  value?: unknown;
  event?: Record<string, unknown>;
  data?: unknown;
  props?: Record<string, unknown>;
  locals?: Record<string, unknown>;
  functions?: Record<string, ActionFunction>;
  exprFunctions?: Record<string, ExprCallable>;
  tools?: Record<string, ActionTool>;
  onEvent?: (event: ActionEvent) => void | Promise<void>;
  budget?: ExprBudgetOptions;
  allowFunctions?: readonly string[];
  signal?: AbortSignal;
  readOnly?: boolean;
  initialValues?: Record<string, unknown>;
}

export interface StoreBindOptions extends StoreActionOptions {
  initial?: unknown;
}

export interface StoreStateApi {
  get(key: string): unknown;
  set(key: string, value: unknown): boolean | void;
  has(key: string): boolean;
  reset(key: string): void;
  getInitial(key: string): unknown;
  /** Remove a dynamically created cell completely (used for transaction rollback). */
  delete?(key: string): void;
}

interface StateCell {
  readonly signal: Signal<unknown>;
  readonly initial: unknown;
}

type DataSlotValue =
  | { readonly kind: "data"; readonly value: unknown }
  | {
      readonly kind: "error";
      readonly error: string;
      readonly object: { readonly error: string };
    };

interface DataSlot {
  readonly signal: Signal<DataSlotValue>;
}

function normalizeLimit(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "unknown error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}


function isActionPlan(value: unknown): value is ActionPlan {
  if (!isRecord(value)) return false;
  return (
    value.kind === "action" &&
    typeof value.source === "string" &&
    isRecord(value.ast)
  );
}

function isBindPlan(value: unknown): value is BindPlan {
  if (!isRecord(value)) return false;
  return (
    typeof value.bind === "string" &&
    typeof value.path === "string" &&
    isActionPlan(value.onChange)
  );
}


export class AnswerStore {
  readonly maxAnswerChars: number;
  readonly maxReasoningChars: number;
  readonly maxStateKeys: number;
  readonly maxDataSlots: number;
  readonly maxDataSlotBytes: number;
  readonly maxDiagnostics: number;

  /** Reactive raw answer text signal accessor. */
  readonly text: Accessor<string>;
  /** Alias for `text`, matching SPEC §3.3 naming. */
  readonly raw: Accessor<string>;
  /** Reactive reasoning text signal accessor. */
  readonly reasoning: Accessor<string>;
  /** Reactive finished flag (true after `finish` or `answer.error`). */
  readonly finished: Accessor<boolean>;
  /** Alias for `finished`. */
  readonly done: Accessor<boolean>;
  /** Reactive streaming flag (true until finished or disposed). */
  readonly streaming: Accessor<boolean>;
  /** Reactive error message from `answer.error`/`fail`. */
  readonly error: Accessor<string | undefined>;
  /** Reactive error code from `answer.error`/`fail`. */
  readonly errorCode: Accessor<string | undefined>;
  /** Reactive finish reason. */
  readonly finishReason: Accessor<FinishReason | undefined>;
  /** Reactive usage metadata from `answer.done`. */
  readonly usage: Accessor<AnswerUsage | undefined>;
  /** Reactive answer metadata from `answer.meta`. */
  readonly meta: Accessor<AnswerMeta | undefined>;

  /** ActionStateApi-compatible view (reset(key) resets one cell). */
  readonly stateApi: StoreStateApi;

  private readonly collector: DiagnosticCollector;
  private readonly tools: Record<string, ActionTool>;
  private readonly onDiagnostic: ((diagnostic: Diagnostic) => void) | undefined;
  private readonly diagnosticListeners = new Set<(diagnostic: Diagnostic) => void>();
  private readonly onEvent: ((event: ActionEvent) => void | Promise<void>) | undefined;
  private readonly schedulers: SourceScheduler[];
  private readonly serverPatchedKeys = new Set<string>();

  private controller: AbortController;
  private generation = 0;
  private disposed = false;

  private cells!: Map<string, StateCell>;
  private slots!: Map<string, DataSlot>;
  private missingStateVersion!: Signal<number>;
  private missingDataVersion!: Signal<number>;
  private missingStateSignals!: Map<string, Signal<number>>;
  private missingDataSignals!: Map<string, Signal<number>>;
  private textSignal!: Signal<string>;
  private reasoningSignal!: Signal<string>;
  private finishedSignal!: Signal<boolean>;
  private disposedSignal!: Signal<boolean>;
  private errorSignal!: Signal<string | undefined>;
  private errorCodeSignal!: Signal<string | undefined>;
  private finishReasonSignal!: Signal<FinishReason | undefined>;
  private usageSignal!: Signal<AnswerUsage | undefined>;
  private metaSignal!: Signal<AnswerMeta | undefined>;
  private readonly lifecycleVersionSignal: Signal<number>;

  private readonly stateProxy: Record<string, unknown>;
  private readonly dataProxy: Record<string, unknown>;
  private readonly answerProxy: Record<string, unknown>;

  private cleanups: Array<() => void> = [];
  private timers = new Set<number>();

  constructor(options: AnswerStoreOptions = {}) {
    this.maxAnswerChars = normalizeLimit(
      options.maxAnswerChars,
      DEFAULT_MAX_ANSWER_CHARS,
    );
    this.maxReasoningChars = normalizeLimit(
      options.maxReasoningChars,
      DEFAULT_MAX_REASONING_CHARS,
    );
    this.maxStateKeys = normalizeLimit(options.maxStateKeys, DEFAULT_MAX_STATE_KEYS);
    this.maxDataSlots = normalizeLimit(options.maxDataSlots, DEFAULT_MAX_DATA_SLOTS);
    this.maxDataSlotBytes = normalizeLimit(
      options.maxDataSlotBytes,
      DEFAULT_MAX_DATA_SLOT_BYTES,
    );
    this.maxDiagnostics = Math.max(
      1,
      normalizeLimit(options.maxDiagnostics, DEFAULT_MAX_DIAGNOSTICS),
    );

    this.collector = new DiagnosticCollector(this.maxDiagnostics);
    this.tools = { ...(options.tools ?? {}) };
    this.onDiagnostic = options.onDiagnostic;
    this.onEvent = options.onEvent;
    this.schedulers = normalizeSourceSchedulers(
      options.sources,
      options.sourceScheduler,
    );
    this.controller = new AbortController();

    this.lifecycleVersionSignal = signal(0);
    this.initSignals();
    this.stateProxy = this.createStateProxy();
    this.dataProxy = this.createDataProxy();
    this.answerProxy = this.createAnswerProxy();

    this.text = () => this.textSignal();
    this.raw = () => this.textSignal();
    this.reasoning = () => this.reasoningSignal();
    this.finished = () => this.finishedSignal();
    this.done = () => this.finishedSignal();
    this.streaming = () => !this.finishedSignal() && !this.disposedSignal();
    this.error = () => this.errorSignal();
    this.errorCode = () => this.errorCodeSignal();
    this.finishReason = () => this.finishReasonSignal();
    this.usage = () => this.usageSignal();
    this.meta = () => this.metaSignal();

    this.stateApi = {
      get: (key) => this.get(key),
      set: (key, value) => this.set(key, value),
      has: (key) => this.has(key),
      reset: (key) => {
        this.resetCell(key);
      },
      getInitial: (key) => this.getInitial(key),
      delete: (key) => {
        this.removeStateCell(key);
      },
    };

    this.attachSchedulers();
  }

  /** Reactive state scope object for IU-Expr (`state.x` / `state['x']`). */
  get state(): Record<string, unknown> {
    return this.stateProxy;
  }

  /** Reactive data slots scope object (`data.slot`). */
  get data(): Record<string, unknown> {
    return this.dataProxy;
  }

  /** Reactive answer state object (`answer.done` / `answer.error`). */
  get answer(): Record<string, unknown> {
    return this.answerProxy;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  // -------------------------------------------------------------------------
  // State cells
  // -------------------------------------------------------------------------

  /** Read a state cell reactively; missing cells read `undefined`. */
  get(key: string): unknown {
    if (typeof key !== "string") return undefined;
    if (!isValidStateKey(key)) return undefined;
    if (this.disposed) return undefined;
    const cell = this.cells.get(key);
    if (cell !== undefined) return cell.signal();
    this.trackMissingState(key);
    return undefined;
  }

  /** Read a state cell without creating reactive dependencies. */
  peek(key: string): unknown {
    return untracked(() => this.get(key));
  }

  has(key: string): boolean {
    if (typeof key !== "string" || !isValidStateKey(key)) return false;
    return this.cells.has(key);
  }

  getInitial(key: string): unknown {
    if (typeof key !== "string") return undefined;
    const cell = this.cells.get(key);
    return cell === undefined ? undefined : cell.initial;
  }

  /** Write a state cell; creates the cell if absent within `maxStateKeys`. */
  set(key: string, value: unknown): boolean {
    if (this.disposed) return false;
    if (typeof key !== "string" || !isValidStateKey(key)) {
      this.report(W_ACTION_FAILED, `Invalid state key "${String(key)}"`, {
        ...(typeof key === "string" ? { key } : {}),
        detail: { key },
      });
      return false;
    }
    const existing = this.cells.get(key);
    if (existing !== undefined) {
      existing.signal.set(value);
      return true;
    }
    if (this.cells.size >= this.maxStateKeys) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `State key limit reached (${this.maxStateKeys})`,
        { key, detail: { limit: this.maxStateKeys, key } },
      );
      return false;
    }
    const cell: StateCell = {
      signal: signal<unknown>(value),
      initial: value,
    };
    this.cells.set(key, cell);
    this.notifyStateKeyCreated(key);
    return true;
  }

  /** Update an existing cell (or create it) using the previous value. */
  update(key: string, updater: (previous: unknown) => unknown): boolean {
    if (this.disposed) return false;
    if (typeof updater !== "function") {
      this.report(W_ACTION_FAILED, "State update requires a function");
      return false;
    }
    if (typeof key !== "string" || !isValidStateKey(key)) {
      this.report(W_ACTION_FAILED, `Invalid state key "${String(key)}"`, {
        ...(typeof key === "string" ? { key } : {}),
        detail: { key },
      });
      return false;
    }
    const existing = this.cells.get(key);
    if (existing !== undefined) {
      try {
        existing.signal.update((previous) => updater(previous));
      } catch (error) {
        this.report(W_ACTION_FAILED, `State update failed: ${errorMessage(error)}`, {
          key,
          detail: { key },
        });
        return false;
      }
      return true;
    }
    if (this.cells.size >= this.maxStateKeys) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `State key limit reached (${this.maxStateKeys})`,
        { key, detail: { limit: this.maxStateKeys, key } },
      );
      return false;
    }
    let next: unknown;
    try {
      next = updater(undefined);
    } catch (error) {
      this.report(W_ACTION_FAILED, `State update failed: ${errorMessage(error)}`, {
        key,
        detail: { key },
      });
      return false;
    }
    this.cells.set(key, { signal: signal<unknown>(next), initial: next });
    this.notifyStateKeyCreated(key);
    return true;
  }

  /**
   * Initialize a cell only when it is absent (SPEC §3.5 `bind`/`initial`).
   * Never overwrites an existing cell; returns true when the value was written.
   */
  initializeCell(key: string, initial: unknown): boolean {
    if (this.disposed) return false;
    if (typeof key !== "string" || !isValidStateKey(key)) {
      this.report(W_ACTION_FAILED, `Invalid state key "${String(key)}"`, {
        ...(typeof key === "string" ? { key } : {}),
        detail: { key },
      });
      return false;
    }
    if (initial === undefined) return false;
    if (this.cells.has(key)) return false;
    if (this.cells.size >= this.maxStateKeys) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `State key limit reached (${this.maxStateKeys})`,
        { key, detail: { limit: this.maxStateKeys, key } },
      );
      return false;
    }
    this.cells.set(key, { signal: signal<unknown>(initial), initial });
    this.notifyStateKeyCreated(key);
    return true;
  }

  /** Alias matching the IU-Action `initializeBoundCell` helper name. */
  initializeBoundCell(key: string, initial: unknown): boolean {
    return this.initializeCell(key, initial);
  }

  /**
   * Remove a state cell entirely (used to roll back creation of a new key in a
   * failed transaction so no phantom `undefined` cell or budget slot remains).
   */
  removeStateCell(key: string): boolean {
    if (this.disposed || typeof key !== "string" || !isValidStateKey(key)) return false;
    const cell = this.cells.get(key);
    if (cell === undefined) return false;
    this.cells.delete(key);
    // Notify old cell readers after removal so they re-subscribe as missing.
    cell.signal.set(undefined);
    const tracker = this.missingStateSignals.get(key);
    if (tracker !== undefined) tracker.update((version) => version + 1);
    this.missingStateVersion.update((version) => version + 1);
    return true;
  }

  /** Reset one cell to its initial value (used by `reset('path')` actions). */
  resetCell(key: string): boolean {
    if (this.disposed) return false;
    if (typeof key !== "string" || !isValidStateKey(key)) return false;
    const cell = this.cells.get(key);
    if (cell === undefined) return false;
    cell.signal.set(cell.initial);
    return true;
  }

  /** Run synchronous writes as one NSH batch. */
  batch<T>(fn: () => T): T {
    return nshBatch(fn);
  }

  // -------------------------------------------------------------------------
  // Data slots
  // -------------------------------------------------------------------------

  /**
   * Patch a data slot for node key `key`. Patches are cached even when the
   * node is not rendered yet; later patches win. Passing an `Error` writes an
   * error slot (`getData` returns `{ error }`).
   */
  patch(key: string, dataOrError: unknown): boolean {
    if (this.disposed) return false;
    if (!isValidNodeId(key)) {
      this.report(W_ACTION_FAILED, `Invalid data slot key "${String(key)}"`, {
        detail: { key },
      });
      return false;
    }
    const measured = measureJsonBytes(dataOrError, this.maxDataSlotBytes);
    if (!measured.ok) {
      if (measured.reason === "too-large") {
        this.report(
          E_ANSWER_TOO_LARGE,
          `Data slot "${key}" exceeds maxDataSlotBytes (${this.maxDataSlotBytes})`,
          { key, detail: { key, limit: this.maxDataSlotBytes } },
        );
      } else {
        this.report(
          W_ACTION_FAILED,
          `Data slot "${key}" must be a JSON value`,
          { key, detail: { key } },
        );
      }
      return false;
    }
    return this.setDataSlot(key, { kind: "data", value: dataOrError });
  }

  /** Write an error variant into a data slot; `getData` returns `{ error }`. */
  patchError(key: string, error: string | Error): boolean {
    if (this.disposed) return false;
    if (!isValidNodeId(key)) {
      this.report(W_ACTION_FAILED, `Invalid data slot key "${String(key)}"`, {
        detail: { key },
      });
      return false;
    }
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : String(error);
    const measured = measureJsonBytes(message, this.maxDataSlotBytes);
    if (!measured.ok) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `Data slot "${key}" exceeds maxDataSlotBytes (${this.maxDataSlotBytes})`,
        { key, detail: { key, limit: this.maxDataSlotBytes } },
      );
      return false;
    }
    return this.setDataSlot(key, {
      kind: "error",
      error: message,
      object: { error: message },
    });
  }

  /** Read a data slot reactively (error slots return `{ error }`). */
  getData(key: string): unknown {
    if (typeof key !== "string") return undefined;
    if (this.disposed) return undefined;
    const slot = this.slots.get(key);
    if (slot !== undefined) {
      const value = slot.signal();
      return value.kind === "data" ? value.value : value.object;
    }
    this.trackMissingData(key);
    return undefined;
  }

  /** Reactive error string for a slot (undefined for data/absent slots). */
  getDataError(key: string): string | undefined {
    if (typeof key !== "string") return undefined;
    if (this.disposed) return undefined;
    const slot = this.slots.get(key);
    if (slot === undefined) {
      this.trackMissingData(key);
      return undefined;
    }
    const value = slot.signal();
    return value.kind === "error" ? value.error : undefined;
  }

  hasData(key: string): boolean {
    if (typeof key !== "string") return false;
    return this.slots.has(key);
  }

  /**
   * True once a server `answer.patch` frame successfully wrote this slot (and
   * not cleared by `reset()`). Used by SPEC §3.6 client source coordination to
   * never duplicate a server-managed request.
   */
  isServerPatched(key: string): boolean {
    return this.serverPatchedKeys.has(key);
  }

  /** Reactive store lifecycle epoch: increments on reset() and dispose(). */
  lifecycleVersion(): number {
    return this.lifecycleVersionSignal();
  }

  /** True when at least one SourceScheduler is currently registered. */
  hasSourceSchedulers(): boolean {
    return this.schedulers.length > 0;
  }

  /**
   * Attach an additional SourceScheduler after store creation (e.g. a runtime
   * client source scheduler owned by `<IntelligentAnswer>`). Returns a detach
   * cleanup that removes and disposes the scheduler; `reset()` re-attaches it.
   */
  attachSourceScheduler(scheduler: SourceScheduler): () => void {
    if (
      this.disposed ||
      scheduler === undefined ||
      scheduler === null ||
      typeof scheduler !== "object"
    ) {
      return () => {};
    }
    if (!this.schedulers.includes(scheduler)) this.schedulers.push(scheduler);
    if (typeof scheduler.attach === "function") {
      try {
        scheduler.attach(this);
      } catch (error) {
        this.report(
          W_ACTION_FAILED,
          `SourceScheduler attach failed: ${errorMessage(error)}`,
        );
      }
    }
    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      const index = this.schedulers.indexOf(scheduler);
      if (index >= 0) this.schedulers.splice(index, 1);
      if (typeof scheduler.dispose === "function") {
        try {
          scheduler.dispose();
        } catch {
          // Disposal must not break component cleanup.
        }
      }
    };
  }

  /** Forward current StreamLexer NodePlans to plan-aware source schedulers. */
  syncSourcePlans(plans: ReadonlyMap<string, NodePlan>): void {
    if (this.disposed) return;
    for (const scheduler of this.schedulers.slice()) {
      if (scheduler == null || typeof scheduler.syncPlans !== "function") continue;
      try {
        scheduler.syncPlans(plans);
      } catch (error) {
        this.report(
          W_ACTION_FAILED,
          `SourceScheduler sync failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  dataKeys(): string[] {
    return Array.from(this.slots.keys());
  }

  // -------------------------------------------------------------------------
  // Raw text / reasoning / lifecycle
  // -------------------------------------------------------------------------

  getText(): string {
    return untracked(() => this.textSignal());
  }

  getReasoning(): string {
    return untracked(() => this.reasoningSignal());
  }

  /** Append answer text, enforcing `maxAnswerChars`. */
  pushDelta(text: string): boolean {
    if (this.disposed) return false;
    if (this.finishedSignal()) return false;
    if (typeof text !== "string") {
      this.report(E_FRAME_INVALID, "pushDelta expects a string");
      return false;
    }
    if (text.length === 0) return true;
    const current = untracked(() => this.textSignal());
    if (current.length + text.length > this.maxAnswerChars) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `Answer text exceeds maxAnswerChars (${this.maxAnswerChars})`,
        { detail: { limit: this.maxAnswerChars } },
      );
      return false;
    }
    this.textSignal.set(current + text);
    return true;
  }

  /** Append reasoning text, enforcing `maxReasoningChars`. */
  pushReasoning(text: string): boolean {
    if (this.disposed) return false;
    if (this.finishedSignal()) return false;
    if (typeof text !== "string") {
      this.report(E_FRAME_INVALID, "pushReasoning expects a string");
      return false;
    }
    if (text.length === 0) return true;
    const current = untracked(() => this.reasoningSignal());
    if (current.length + text.length > this.maxReasoningChars) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `Reasoning text exceeds maxReasoningChars (${this.maxReasoningChars})`,
        { detail: { limit: this.maxReasoningChars } },
      );
      return false;
    }
    this.reasoningSignal.set(current + text);
    return true;
  }

  /** Mark the answer finished. Idempotent; ignored after dispose. */
  finish(reason: FinishReason | string = "stop", usage?: AnswerUsage): boolean {
    if (this.disposed) return false;
    if (this.finishedSignal()) return false;
    const normalized: FinishReason = isFinishReason(reason) ? reason : "stop";
    this.finishReasonSignal.set(normalized);
    if (usage !== undefined) {
      const copy: { inputTokens?: number; outputTokens?: number } = {};
      if (usage.inputTokens !== undefined) copy.inputTokens = usage.inputTokens;
      if (usage.outputTokens !== undefined) copy.outputTokens = usage.outputTokens;
      this.usageSignal.set(copy);
    }
    this.finishedSignal.set(true);
    return true;
  }

  /** Mark the answer finished with an error (`answer.error`). */
  fail(code: string, message: string): boolean {
    if (this.disposed) return false;
    if (this.finishedSignal()) return false;
    this.errorSignal.set(message);
    this.errorCodeSignal.set(code);
    this.finishReasonSignal.set("error");
    this.finishedSignal.set(true);
    return true;
  }

  // -------------------------------------------------------------------------
  // Frame ingestion (SPEC §3.9)
  // -------------------------------------------------------------------------

  /**
   * Ingest one protocol frame. Validation and normalization are shared with
   * the frame codec (`parseFrame`): malformed frames and unknown types record
   * `E_FRAME_INVALID` and return false without throwing; unknown fields are
   * ignored with an info diagnostic; frames after finish/dispose are ignored.
   */
  ingest(frame: unknown): boolean {
    if (this.disposed) return false;
    if (this.finishedSignal()) return false;
    const parsed = parseFrame(frame);
    for (const diagnostic of parsed.diagnostics) {
      this.reportDiagnostic(diagnostic);
    }
    if (!parsed.ok || parsed.frame === undefined) return false;
    return this.applyFrame(parsed.frame);
  }

  private applyFrame(frame: Frame): boolean {
    switch (frame.type) {
      case "answer.meta":
        return this.applyMetaFrame(frame);
      case "answer.delta":
        return this.pushDelta(frame.text);
      case "reasoning.delta":
        return this.pushReasoning(frame.text);
      case "answer.patch":
        return this.applyPatchFrame(frame);
      case "answer.done":
        return this.finish(frame.finishReason, frame.usage);
      case "answer.error":
        return this.fail(frame.code, frame.message);
    }
  }

  private applyMetaFrame(frame: AnswerMetaFrame): boolean {
    const current = untracked(() => this.metaSignal());
    const next: {
      protocol: string;
      id?: string;
      model?: string;
      tools?: unknown;
    } = { protocol: frame.protocol };
    if (current !== undefined) {
      if (current.id !== undefined) next.id = current.id;
      if (current.model !== undefined) next.model = current.model;
      if (current.tools !== undefined) next.tools = current.tools;
    }
    if (frame.id !== undefined) next.id = frame.id;
    if (frame.model !== undefined) next.model = frame.model;
    if (frame.tools !== undefined) next.tools = frame.tools;
    this.metaSignal.set(next);
    return true;
  }

  private applyPatchFrame(frame: AnswerPatchFrame): boolean {
    // Mark server ownership BEFORE mutating the slot signal: slot subscribers
    // (including in-flight client source schedulers) re-run synchronously during
    // patch() and must already observe isServerPatched() === true to cancel.
    // Roll back the mark if the patch itself is rejected so client fallback can
    // still fetch an unwritten slot.
    const validKey = isValidNodeId(frame.key);
    const wasPatched = validKey && this.serverPatchedKeys.has(frame.key);
    if (validKey) this.serverPatchedKeys.add(frame.key);
    let ok = false;
    if (frame.error !== undefined) {
      ok = this.patchError(frame.key, frame.error);
    } else if ("data" in frame) {
      ok = this.patch(frame.key, frame.data);
    } else {
      this.report(E_FRAME_INVALID, "answer.patch requires data or error");
    }
    if (!ok && validKey && !wasPatched) this.serverPatchedKeys.delete(frame.key);
    return ok;
  }

  // -------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------

  diagnostics(): Diagnostic[] {
    return this.collector.list();
  }

  hasDiagnostic(code: DiagnosticCode): boolean {
    return this.collector.hasCode(code);
  }

  /**
   * Subscribe to diagnostics accepted by this store's bounded collector
   * (including the merged `W_DIAGNOSTIC_LIMIT` entry). Duplicates and
   * suppressed overflow diagnostics are never emitted. Returns an
   * unsubscribe function; subscriptions end when the store is disposed.
   */
  subscribeDiagnostic(listener: (diagnostic: Diagnostic) => void): () => void {
    if (typeof listener !== "function") return () => {};
    if (this.disposed) return () => {};
    this.diagnosticListeners.add(listener);
    return () => {
      this.diagnosticListeners.delete(listener);
    };
  }

  report(
    code: DiagnosticCode,
    message: string,
    init: DiagnosticInit = {},
  ): boolean {
    return this.reportDiagnostic(createDiagnostic(code, message, init));
  }

  reportDiagnostic(input: Diagnostic | DiagnosticInput): boolean {
    if (this.disposed) return false;
    const wasLimit = this.collector.limitReached;
    const added = this.collector.add(input);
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
    if (callback !== undefined) {
      try {
        callback(diagnostic);
      } catch {
        // Host diagnostic callbacks must never break the store.
      }
    }
    if (this.diagnosticListeners.size === 0) return;
    for (const listener of Array.from(this.diagnosticListeners)) {
      try {
        listener(diagnostic);
      } catch {
        // Subscriber failures must never break the store.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Expression scope / action execution
  // -------------------------------------------------------------------------

  /** Build an IU-Expr `Scope` bound to this store. */
  scope(options: StoreScopeOptions = {}): Scope {
    const scope: Scope = {
      state: this.stateProxy,
      data: options.data,
      answer: this.answerProxy as unknown as ExprAnswerState,
      diagnostics: this.actionDiagnosticSink(this.generation),
    };
    if (options.props !== undefined) scope.props = options.props;
    if (options.functions !== undefined) scope.functions = options.functions;
    if (options.locals !== undefined) scope.locals = options.locals;
    if (options.key !== undefined) scope.key = options.key;
    if (options.allowFunctions !== undefined) scope.allowFunctions = options.allowFunctions;
    return scope;
  }

  /**
   * Execute a parsed action plan or action source bound to this store's
   * state, tools, diagnostics and event callback. Never throws.
   */
  async executeAction(
    actionOrSource: string | ActionPlan,
    options: StoreActionOptions = {},
  ): Promise<ActionResult> {
    if (this.disposed) return { status: "failed", diagnostics: [] };
    const isPlan = !(typeof actionOrSource === "string");
    if (isPlan && !isActionPlan(actionOrSource)) {
      const diagnostic = createDiagnostic(
        W_INVALID_ACTION,
        "Action must be an ActionPlan or action source string",
      );
      this.reportDiagnostic(diagnostic);
      return { status: "failed", diagnostics: [diagnostic] };
    }

    const generation = this.generation;
    const tools: Record<string, ActionTool> =
      options.tools !== undefined
        ? { ...this.tools, ...options.tools }
        : this.tools;
    const hostOnEvent = options.onEvent ?? this.onEvent;
    const onEvent =
      hostOnEvent === undefined
        ? undefined
        : (event: ActionEvent): void | Promise<void> => {
            if (this.disposed || generation !== this.generation) return;
            return hostOnEvent(event);
          };

    const combined = combineAbortSignals(this.controller.signal, options.signal);
    try {
      const runtime: ActionRuntimeOptions = {
        state: this.createActionState(generation),
        data: options.data,
        answer: this.getAnswerSnapshot(),
        props: options.props,
        locals: options.locals,
        functions: options.functions,
        exprFunctions: options.exprFunctions,
        tools,
        onEvent,
        diagnostics: this.actionDiagnosticSink(generation),
        budget: options.budget,
        key: options.key,
        attr: options.attr,
        allowFunctions: options.allowFunctions,
        signal: combined.signal,
        initialValues: options.initialValues,
        value: options.value,
        event: options.event,
        readOnly: options.readOnly,
      };

      const result =
        typeof actionOrSource === "string"
          ? await executeActionSource(actionOrSource, runtime, {
              key: options.key,
              attr: options.attr,
            })
          : await executeActionPlan(actionOrSource, runtime);

      if (!this.disposed && generation === this.generation) {
        for (const diagnostic of result.diagnostics) {
          this.reportDiagnostic(diagnostic);
        }
      }
      return result;
    } finally {
      combined.cleanup();
    }
  }

  /** Initialize a bind plan's cell from `initial` (first mount only). */
  initializeBind(plan: BindPlan): boolean {
    if (plan.initial === undefined) return false;
    return this.initializeCell(plan.path, plan.initial);
  }

  /**
   * Bind sugar helper: initialize `initial` on first mount, then execute the
   * bind's `onChange` action with `value`.
   */
  async executeBind(
    bindOrPlan: string | BindPlan,
    value: unknown,
    options: StoreBindOptions = {},
  ): Promise<ActionResult> {
    if (this.disposed) return { status: "failed", diagnostics: [] };
    let plan: BindPlan;
    if (typeof bindOrPlan === "string") {
      const built = buildBindPlan(bindOrPlan, options.initial, {
        key: options.key,
        attr: options.attr ?? "bind",
      });
      if (!built.ok || built.plan === undefined) {
        if (!this.disposed) {
          for (const diagnostic of built.diagnostics) this.reportDiagnostic(diagnostic);
        }
        return { status: "failed", diagnostics: built.diagnostics };
      }
      plan = built.plan;
    } else if (isBindPlan(bindOrPlan)) {
      plan = bindOrPlan;
    } else {
      const diagnostic = createDiagnostic(
        W_INVALID_ACTION,
        "executeBind requires a bind path or BindPlan",
      );
      this.reportDiagnostic(diagnostic);
      return { status: "failed", diagnostics: [diagnostic] };
    }

    if (plan.initial !== undefined) {
      this.initializeCell(plan.path, plan.initial);
    }
    return this.executeAction(plan.onChange, { ...options, value });
  }

  // -------------------------------------------------------------------------
  // Cleanup / timers / lifecycle
  // -------------------------------------------------------------------------

  /** Register a cleanup run on `dispose()` and `reset()` (exactly once). */
  registerCleanup(fn: () => void): () => void {
    if (this.disposed || typeof fn !== "function") return () => {};
    this.cleanups.push(fn);
    return () => {
      const index = this.cleanups.indexOf(fn);
      if (index >= 0) this.cleanups.splice(index, 1);
    };
  }

  /** Alias for `registerCleanup`. */
  onDispose(fn: () => void): () => void {
    return this.registerCleanup(fn);
  }

  /**
   * Schedule a timeout owned by this answer. The timer is cleared on
   * `dispose()`/`reset()`; the returned function cancels it early.
   */
  scheduleTimeout(callback: () => void, ms: number): () => void {
    if (this.disposed) return () => {};
    const delay = Number.isFinite(ms) && ms > 0 ? ms : 0;
    let id = 0;
    id = setTimeout(() => {
      this.timers.delete(id);
      if (this.disposed) return;
      try {
        callback();
      } catch (error) {
        this.report(W_ACTION_FAILED, `Timer callback failed: ${errorMessage(error)}`);
      }
    }, delay);
    this.timers.add(id);
    return () => {
      if (this.timers.delete(id)) clearTimeout(id);
    };
  }

  /**
   * Restore fresh empty state for a new answer on the same store object.
   * Top-level signals keep their identities so existing effects/views stay
   * subscribed; per-answer cell/slot maps are cleared by `teardownAnswer()` and
   * old per-cell readers remain isolated to the previous answer generation.
   */
  reset(): boolean {
    if (this.disposed) return false;
    this.generation += 1;
    this.teardownAnswer();
    this.controller = new AbortController();
    this.collector.clear();
    this.lifecycleVersionSignal.update((version) => version + 1);
    this.textSignal.set("");
    this.reasoningSignal.set("");
    this.finishedSignal.set(false);
    this.disposedSignal.set(false);
    this.errorSignal.set(undefined);
    this.errorCodeSignal.set(undefined);
    this.finishReasonSignal.set(undefined);
    this.usageSignal.set(undefined);
    this.metaSignal.set(undefined);
    this.missingStateVersion.update((version) => version + 1);
    this.missingDataVersion.update((version) => version + 1);
    this.attachSchedulers();
    return true;
  }

  /** Idempotently release cells, data, timers, cleanups, schedulers, calls. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.lifecycleVersionSignal.update((version) => version + 1);
    this.disposedSignal.set(true);
    this.teardownAnswer();
    this.diagnosticListeners.clear();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private initSignals(): void {
    this.cells = new Map<string, StateCell>();
    this.slots = new Map<string, DataSlot>();
    this.missingStateVersion = signal(0);
    this.missingDataVersion = signal(0);
    this.missingStateSignals = new Map<string, Signal<number>>();
    this.missingDataSignals = new Map<string, Signal<number>>();
    this.textSignal = signal("");
    this.reasoningSignal = signal("");
    this.finishedSignal = signal(false);
    this.disposedSignal = signal(false);
    this.errorSignal = signal<string | undefined>(undefined);
    this.errorCodeSignal = signal<string | undefined>(undefined);
    this.finishReasonSignal = signal<FinishReason | undefined>(undefined);
    this.usageSignal = signal<AnswerUsage | undefined>(undefined);
    this.metaSignal = signal<AnswerMeta | undefined>(undefined);
  }

  private teardownAnswer(): void {
    try {
      this.controller.abort();
    } catch {
      // Abort listeners must not break teardown.
    }
    this.clearTimers();
    this.runCleanups();
    this.disposeSchedulers();
    this.cells.clear();
    this.slots.clear();
    this.serverPatchedKeys.clear();
  }

  private clearTimers(): void {
    if (this.timers.size === 0) return;
    const ids = Array.from(this.timers);
    this.timers.clear();
    for (const id of ids) {
      try {
        clearTimeout(id);
      } catch {
        // ignore timer cleanup failures
      }
    }
  }

  private runCleanups(): void {
    if (this.cleanups.length === 0) return;
    const list = this.cleanups;
    this.cleanups = [];
    for (const fn of list) {
      try {
        fn();
      } catch {
        // One failing cleanup must not stop the remaining cleanups.
      }
    }
  }

  private attachSchedulers(): void {
    for (const scheduler of this.schedulers) {
      if (scheduler == null || typeof scheduler.attach !== "function") continue;
      try {
        scheduler.attach(this);
      } catch (error) {
        this.report(
          W_ACTION_FAILED,
          `SourceScheduler attach failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  private disposeSchedulers(): void {
    for (const scheduler of this.schedulers) {
      if (scheduler == null || typeof scheduler.dispose !== "function") continue;
      try {
        scheduler.dispose();
      } catch {
        // Scheduler disposal must not break store teardown.
      }
    }
  }

  private actionDiagnosticSink(generation: number): DiagnosticSink {
    return (diagnostic: Diagnostic): void => {
      if (this.disposed || generation !== this.generation) return;
      this.reportDiagnostic(diagnostic);
    };
  }

  private createActionState(generation: number): StoreStateApi {
    return {
      get: (key) => {
        if (this.disposed || generation !== this.generation) return undefined;
        return this.get(key);
      },
      set: (key, value) => {
        if (this.disposed || generation !== this.generation) return false;
        return this.set(key, value);
      },
      has: (key) => {
        if (this.disposed || generation !== this.generation) return false;
        return this.has(key);
      },
      reset: (key) => {
        if (this.disposed || generation !== this.generation) return;
        this.resetCell(key);
      },
      getInitial: (key) => {
        if (this.disposed || generation !== this.generation) return undefined;
        return this.getInitial(key);
      },
      delete: (key) => {
        if (this.disposed || generation !== this.generation) return;
        this.removeStateCell(key);
      },
    };
  }

  private getAnswerSnapshot(): ExprAnswerState {
    const done = untracked(() => this.finishedSignal());
    const error = untracked(() => this.errorSignal());
    return error === undefined ? { done } : { done, error };
  }

  private setDataSlot(key: string, value: DataSlotValue): boolean {
    const existing = this.slots.get(key);
    if (existing !== undefined) {
      existing.signal.set(value);
      return true;
    }
    if (this.slots.size >= this.maxDataSlots) {
      this.report(
        E_ANSWER_TOO_LARGE,
        `Data slot limit reached (${this.maxDataSlots})`,
        { key, detail: { limit: this.maxDataSlots, key } },
      );
      return false;
    }
    this.slots.set(key, { signal: signal<DataSlotValue>(value) });
    this.notifyDataKeyCreated(key);
    return true;
  }

  private notifyStateKeyCreated(key: string): void {
    const tracker = this.missingStateSignals.get(key);
    if (tracker !== undefined) {
      tracker.update((version) => version + 1);
      this.missingStateSignals.delete(key);
    }
    this.missingStateVersion.update((version) => version + 1);
  }

  private notifyDataKeyCreated(key: string): void {
    const tracker = this.missingDataSignals.get(key);
    if (tracker !== undefined) {
      tracker.update((version) => version + 1);
      this.missingDataSignals.delete(key);
    }
    this.missingDataVersion.update((version) => version + 1);
  }

  private trackMissingState(key: string): void {
    const existing = this.missingStateSignals.get(key);
    if (existing !== undefined) {
      existing();
      return;
    }
    if (this.missingStateSignals.size >= Math.max(1, this.maxStateKeys)) {
      this.missingStateVersion();
      return;
    }
    const tracker = signal(0);
    this.missingStateSignals.set(key, tracker);
    tracker();
  }

  private trackMissingData(key: string): void {
    const existing = this.missingDataSignals.get(key);
    if (existing !== undefined) {
      existing();
      return;
    }
    if (this.missingDataSignals.size >= Math.max(1, this.maxStateKeys)) {
      this.missingDataVersion();
      return;
    }
    const tracker = signal(0);
    this.missingDataSignals.set(key, tracker);
    tracker();
  }

  private readStateKey(key: string): unknown {
    if (this.disposed) return undefined;
    if (!isValidStateKey(key)) return undefined;
    const cell = this.cells.get(key);
    if (cell !== undefined) return cell.signal();
    this.trackMissingState(key);
    return undefined;
  }

  private createStateProxy(): Record<string, unknown> {
    const target = Object.create(null) as Record<string, unknown>;
    return new Proxy(target, {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return this.readStateKey(property);
      },
      has: (_target, property) => {
        if (typeof property !== "string") return false;
        return isValidStateKey(property) && this.cells.has(property);
      },
      ownKeys: () => Array.from(this.cells.keys()),
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        if (!isValidStateKey(property)) return undefined;
        if (!this.cells.has(property)) return undefined;
        return {
          value: this.readStateKey(property),
          enumerable: true,
          configurable: true,
          writable: false,
        };
      },
      set: () => false,
      deleteProperty: () => false,
    });
  }

  private createDataProxy(): Record<string, unknown> {
    const target = Object.create(null) as Record<string, unknown>;
    return new Proxy(target, {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return this.getData(property);
      },
      has: (_target, property) => {
        if (typeof property !== "string") return false;
        return this.slots.has(property);
      },
      ownKeys: () => Array.from(this.slots.keys()),
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        if (!this.slots.has(property)) return undefined;
        return {
          value: this.getData(property),
          enumerable: true,
          configurable: true,
          writable: false,
        };
      },
      set: () => false,
      deleteProperty: () => false,
    });
  }

  private createAnswerProxy(): Record<string, unknown> {
    const target = {} as Record<string, unknown>;
    const keys = ["done", "error", "finishReason", "streaming"];
    const read = (property: string): unknown => {
      switch (property) {
        case "done":
          return this.finishedSignal();
        case "error":
          return this.errorSignal();
        case "finishReason":
          return this.finishReasonSignal();
        case "streaming":
          return !this.finishedSignal() && !this.disposedSignal();
        default:
          return undefined;
      }
    };
    return new Proxy(target, {
      get: (_target, property) => {
        if (typeof property !== "string") return undefined;
        return read(property);
      },
      has: (_target, property) => {
        return typeof property === "string" && keys.indexOf(property) >= 0;
      },
      ownKeys: () => keys.slice(),
      getOwnPropertyDescriptor: (_target, property) => {
        if (typeof property !== "string") return undefined;
        if (keys.indexOf(property) < 0) return undefined;
        return {
          value: read(property),
          enumerable: true,
          configurable: true,
          writable: false,
        };
      },
      set: () => false,
      deleteProperty: () => false,
    });
  }
}

export function createAnswerStore(options: AnswerStoreOptions = {}): AnswerStore {
  return new AnswerStore(options);
}

export type { SourceScheduler, SourceSchedulerInput };
