/**
 * IU-Logic AST interpreter (SPEC §3.5.1).
 *
 * Pure AST interpretation: no `eval`, no dynamic functions, no host globals.
 * Supports three execution modes:
 *   - action: transactional state writes + queued `call`/`emit` effects,
 *     committed/dispatched only after a normal return;
 *   - readonly: used by IU-Expr; any state write/action/Canvas command aborts
 *     with `W_LOGIC_WRITE_IN_EXPR` and leaves no effects;
 *   - canvas: read-only for state/actions, but Canvas recorder commands are
 *     buffered and flushed to the injected sink on normal return.
 *
 * All loops, calls and expression evaluations share hard step/depth budgets,
 * so a worst-case call always terminates within `maxLogicSteps`.
 */

import {
  type ActionEvent,
  type ActionTool,
} from "../expr/action";
import { type ExprAst, deepFreeze } from "../expr/ast";
import {
  BUILTIN_MAX_OUTPUT_LENGTH,
  isPlainObject,
  truthy,
} from "../expr/builtins";
import {
  createReactiveState,
  evaluateExpressionResult,
  ExprRuntimeError,
  type DiagnosticSink,
  type ExprCallable,
  type Scope,
} from "../expr/evaluator";
import { isForbiddenPropertyName, isValidStateKey } from "../expr/security";
import {
  createDiagnostic,
  type Diagnostic,
  type DiagnosticCode,
  DiagnosticCollector,
  E_CANVAS_BUDGET,
  E_EXPR_BUDGET,
  E_LOGIC_BUDGET,
  W_ACTION_FAILED,
  W_CANVAS_INVALID,
  W_LOGIC_ERROR,
  W_LOGIC_WRITE_IN_EXPR,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_TOOL,
} from "../protocol/diagnostics";
import {
  type LogicActionNode,
  type LogicBlock,
  type LogicCanvasCommandName,
  type LogicFunctionDecl,
  type LogicStatement,
  isLogicCanvasCommandName,
} from "./ast";
import {
  type LogicBudgetOptions,
  type ResolvedLogicBudget,
  mergeLogicBudget,
} from "./budget";
import {
  isValidCanvasColorValue,
  isValidCanvasRadius,
  isValidCanvasStrokeWidth,
} from "./canvas-rules";

export type LogicExecutionMode = "action" | "readonly" | "canvas";

export interface LogicStateApi {
  get(key: string): unknown;
  set(key: string, value: unknown): boolean | void;
  has?(key: string): boolean;
  reset?(key: string): void;
  getInitial?(key: string): unknown;
  delete?(key: string): void;
}

export type LogicStateInput = LogicStateApi | Record<string, unknown>;

export interface LogicCanvasCommand {
  readonly op: LogicCanvasCommandName;
  readonly [key: string]: unknown;
}

export type LogicCanvasSink =
  | ((command: LogicCanvasCommand) => void)
  | {
      record?: (command: LogicCanvasCommand) => void;
      command?: (command: LogicCanvasCommand) => void;
      push?: (command: LogicCanvasCommand) => void;
    };

export interface LogicCallEffect {
  readonly kind: "call";
  readonly toolId: string;
  readonly args: Record<string, unknown>;
  readonly intoKey?: string;
}

export interface LogicEmitEffect {
  readonly kind: "emit";
  readonly eventName: string;
  readonly payload?: unknown;
}

export type LogicEffect = LogicCallEffect | LogicEmitEffect;

export interface LogicInvokeOptions {
  /** Execution mode (default "action"). */
  mode?: LogicExecutionMode;
  /** State source: an API object or a plain object (default empty object). */
  state?: LogicStateInput;
  /** Optional shared mutable step counter (used for nested expr/logic calls). */
  stepCounter?: { steps: number };
  getState?: (key: string) => unknown;
  setState?: (key: string, value: unknown) => boolean | void;
  resetState?: (key: string) => void;
  getInitialState?: (key: string) => unknown;
  initialValues?: Record<string, unknown>;
  /** Tools available to queued `call` effects (action mode). */
  tools?: Record<string, ActionTool>;
  /** Event callback for queued `emit` effects (action mode). */
  onEvent?: (event: ActionEvent) => void | Promise<void>;
  /** Canvas command sink (canvas mode). */
  canvas?: LogicCanvasSink;
  signal?: AbortSignal;
  key?: string;
  attr?: string;
  diagnostics?: DiagnosticSink;
  budget?: LogicBudgetOptions;
  /** Set false to keep queued effects in the result without dispatching them. */
  dispatchEffects?: boolean;
}

export interface LogicInvokeResult {
  ok: boolean;
  value?: unknown;
  diagnostics: Diagnostic[];
  effects: LogicEffect[];
  commands: LogicCanvasCommand[];
  steps: number;
  committed: boolean;
  error?: { code: DiagnosticCode; message: string; detail?: unknown };
}

class LogicAbortError extends ExprRuntimeError {
  constructor(code: DiagnosticCode, message: string, detail?: unknown) {
    super(code, message, detail);
    this.name = "LogicAbortError";
  }
}

class LogicReturnSignal {
  constructor(readonly value: unknown) {}
}

class LogicBreakSignal {}

class LogicContinueSignal {}

interface Binding {
  value: unknown;
  readonly isConst: boolean;
}

interface ScopeFrame {
  readonly bindings: Map<string, Binding>;
}

interface PendingWrite {
  readonly kind: "set" | "reset";
  readonly value?: unknown;
}

interface StateAdapter {
  get(key: string): unknown;
  set(key: string, value: unknown): boolean | void;
  reset(key: string): void;
  getInitial(key: string): unknown;
  has?(key: string): boolean;
  delete?(key: string): void;
}

interface ExecContext {
  readonly functions: ReadonlyMap<string, LogicFunctionDecl>;
  readonly mode: LogicExecutionMode;
  readonly budget: ResolvedLogicBudget;
  readonly key?: string;
  readonly attr?: string;
  readonly signal?: AbortSignal;
  readonly state: StateAdapter;
  readonly stateView: Record<string, unknown>;
  readonly stepCounter: { steps: number };
  readonly exprFunctions: Record<string, ExprCallable>;
  readonly scopes: ScopeFrame[];
  readonly reporter: LogicReporter;
  readonly pendingWrites: Map<string, PendingWrite>;
  readonly effects: LogicEffect[];
  readonly canvasCommands: LogicCanvasCommand[];
  readonly canvasSink?: LogicCanvasSink;
  /** First scope index visible to the current function invocation. */
  scopeBase: number;
  steps: number;
  depth: number;
  canvasOps: number;
}

class LogicReporter {
  readonly local = new DiagnosticCollector(100);
  readonly external: DiagnosticSink | undefined;
  readonly key?: string;
  readonly attr?: string;

  constructor(sink: DiagnosticSink | undefined, key?: string, attr?: string) {
    this.external = sink;
    this.key = key;
    this.attr = attr;
  }

  report(code: DiagnosticCode, message: string, detail?: unknown): void {
    const diagnostic = createDiagnostic(code, message, {
      key: this.key,
      attr: this.attr,
      detail,
    });
    this.local.add(diagnostic);
    const sink = this.external;
    if (sink === undefined) return;
    try {
      if (typeof sink === "function") {
        sink(diagnostic);
        return;
      }
      if (typeof (sink as { add?: unknown }).add === "function") {
        (sink as { add(d: Diagnostic): unknown }).add(diagnostic);
        return;
      }
      if (typeof (sink as { report?: unknown }).report === "function") {
        (sink as {
          report(code: DiagnosticCode, message: string, init?: unknown): unknown;
        }).report(diagnostic.code, diagnostic.message, {
          key: diagnostic.key,
          attr: diagnostic.attr,
          detail: diagnostic.detail,
        });
      }
    } catch {
      // Host diagnostic callbacks must never break logic execution.
    }
  }

  list(): Diagnostic[] {
    return this.local.list();
  }
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function setOwn(record: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function abortBudget(
  ctx: ExecContext,
  message: string,
  detail?: unknown,
): LogicAbortError {
  return new LogicAbortError(E_LOGIC_BUDGET, message, detail);
}

function abortRuntime(message: string, detail?: unknown): LogicAbortError {
  return new LogicAbortError(W_LOGIC_ERROR, message, detail);
}

function abortWrite(message: string, detail?: unknown): LogicAbortError {
  return new LogicAbortError(W_LOGIC_WRITE_IN_EXPR, message, detail);
}

function checkAbortSignal(ctx: ExecContext): void {
  if (ctx.signal !== undefined && ctx.signal.aborted) {
    throw abortRuntime("Logic call was aborted", { reason: "aborted" });
  }
}

function spendSteps(ctx: ExecContext, count = 1): void {
  ctx.steps += count;
  if (ctx.steps > ctx.budget.maxLogicSteps) {
    throw abortBudget(
      ctx,
      `Logic call exceeded step budget ${ctx.budget.maxLogicSteps}`,
      { limit: ctx.budget.maxLogicSteps, steps: ctx.steps },
    );
  }
}

// ---------------------------------------------------------------------------
// State adapter
// ---------------------------------------------------------------------------

function isStateApi(value: unknown): value is LogicStateApi {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<LogicStateApi>;
  return typeof candidate.get === "function" && typeof candidate.set === "function";
}

function createStateAdapter(options: LogicInvokeOptions): StateAdapter {
  const explicitGet = options.getState;
  const explicitSet = options.setState;
  const explicitReset = options.resetState;
  const explicitInitial = options.getInitialState;
  const state = options.state;
  const initialValues = options.initialValues;

  if (explicitGet !== undefined || explicitSet !== undefined) {
    const fallback = state;
    const get =
      explicitGet ??
      ((key: string) => {
        if (isStateApi(fallback)) return fallback.get(key);
        if (fallback !== null && typeof fallback === "object") {
          return hasOwn(fallback, key)
            ? (fallback as Record<string, unknown>)[key]
            : undefined;
        }
        return undefined;
      });
    const set: (key: string, value: unknown) => boolean | void =
      explicitSet ??
      ((key: string, value: unknown): boolean | void => {
        if (isStateApi(fallback)) {
          return fallback.set(key, value);
        }
        if (fallback !== null && typeof fallback === "object") {
          setOwn(fallback as Record<string, unknown>, key, value);
          return true;
        }
        return false;
      });
    const getInitial =
      explicitInitial ??
      ((key: string): unknown => {
        if (isStateApi(fallback) && typeof fallback.getInitial === "function") {
          return fallback.getInitial(key);
        }
        if (initialValues !== undefined && hasOwn(initialValues, key)) {
          return initialValues[key];
        }
        return undefined;
      });
    const reset =
      explicitReset ??
      ((key: string) => {
        if (isStateApi(fallback) && typeof fallback.reset === "function") {
          fallback.reset(key);
          return;
        }
        set(key, getInitial(key));
      });
    const fbApi = isStateApi(fallback) ? fallback : undefined;
    const hasFn =
      fbApi !== undefined && typeof fbApi.has === "function"
        ? fbApi.has.bind(fbApi)
        : fbApi === undefined && fallback !== null && typeof fallback === "object"
          ? (key: string) => hasOwn(fallback, key)
          : undefined;
    const deleteFn =
      fbApi !== undefined && typeof fbApi.delete === "function"
        ? fbApi.delete.bind(fbApi)
        : undefined;
    return { get, set, reset, getInitial, has: hasFn, delete: deleteFn };
  }

  if (isStateApi(state)) {
    const api = state;
    const getInitial =
      explicitInitial ??
      ((key: string): unknown =>
        typeof api.getInitial === "function" ? api.getInitial(key) : undefined);
    return {
      get: (key) => api.get(key),
      set: (key, value) => api.set(key, value),
      reset:
        explicitReset ??
        ((key) => {
          if (typeof api.reset === "function") {
            api.reset(key);
            return;
          }
          api.set(key, getInitial(key));
        }),
      getInitial,
      // Only expose has/delete when they are genuine key operations — never
      // synthesize has from get() !== undefined (wrong for undefined values)
      // or delete from reset() (reset may recreate an initial value).
      has: typeof api.has === "function" ? api.has.bind(api) : undefined,
      delete: typeof api.delete === "function" ? api.delete.bind(api) : undefined,
    };
  }

  const record: Record<string, unknown> =
    state !== null && typeof state === "object"
      ? (state as Record<string, unknown>)
      : {};
  const snapshot = new Map<string, unknown>();
  for (const key of Object.keys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor !== undefined && "value" in descriptor) {
      snapshot.set(key, descriptor.value);
    }
  }
  const getInitial =
    explicitInitial ??
    ((key: string): unknown => {
      if (initialValues !== undefined && hasOwn(initialValues, key)) {
        return initialValues[key];
      }
      return snapshot.get(key);
    });
  return {
    get: (key) => {
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (descriptor === undefined || !("value" in descriptor)) return undefined;
      return descriptor.value;
    },
    set: (key, value) => {
      setOwn(record, key, value);
      return true;
    },
    has: (key) => hasOwn(record, key),
    delete: (key) => {
      try {
        delete record[key];
      } catch {
        setOwn(record, key, undefined);
      }
    },
    reset:
      explicitReset ??
      ((key) => {
        const initial = getInitial(key);
        if (initial === undefined) {
          // Best-effort delete for plain objects.
          try {
            delete record[key];
          } catch {
            setOwn(record, key, undefined);
          }
          return;
        }
        setOwn(record, key, initial);
      }),
    getInitial,
  };
}

function resolveCanvasSink(
  sink: LogicCanvasSink | undefined,
): ((command: LogicCanvasCommand) => void) | undefined {
  if (sink === undefined) return undefined;
  if (typeof sink === "function") return sink;
  if (sink !== null && typeof sink === "object") {
    if (typeof sink.record === "function") return (c) => sink.record?.(c);
    if (typeof sink.command === "function") return (c) => sink.command?.(c);
    if (typeof sink.push === "function") return (c) => sink.push?.(c);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// State reads / transactional writes
// ---------------------------------------------------------------------------

function initialValueFor(ctx: ExecContext, key: string): unknown {
  try {
    return ctx.state.getInitial(key);
  } catch {
    return undefined;
  }
}

function readState(ctx: ExecContext, key: string): unknown {
  if (!isValidStateKey(key)) return undefined;
  if (ctx.mode === "action") {
    const pending = ctx.pendingWrites.get(key);
    if (pending !== undefined) {
      if (pending.kind === "set") return pending.value;
      return initialValueFor(ctx, key);
    }
  }
  try {
    return ctx.state.get(key);
  } catch {
    return undefined;
  }
}

function queueStateSet(ctx: ExecContext, key: string, value: unknown): void {
  if (ctx.mode !== "action") {
    throw abortWrite(
      `State writes are not allowed in ${ctx.mode} mode`,
      { key },
    );
  }
  if (!isValidStateKey(key)) {
    throw abortRuntime(`Invalid state key "${key}"`, { key });
  }
  ctx.pendingWrites.set(key, { kind: "set", value });
}

function queueStateReset(ctx: ExecContext, key: string): void {
  if (ctx.mode !== "action") {
    throw abortWrite(
      `State writes are not allowed in ${ctx.mode} mode`,
      { key },
    );
  }
  if (!isValidStateKey(key)) {
    throw abortRuntime(`Invalid state key "${key}"`, { key });
  }
  ctx.pendingWrites.set(key, { kind: "reset" });
}

function commitWrites(ctx: ExecContext): void {
  if (ctx.pendingWrites.size === 0) return;
  const applied: Array<{ key: string; previous: unknown; hadPrevious: boolean }> = [];
  try {
    for (const [key, pending] of ctx.pendingWrites) {
      const previous = ctx.state.get(key);
      const hadPrevious =
        typeof ctx.state.has === "function"
          ? ctx.state.has(key)
          : previous !== undefined;
      // Record prior state before applying so rollback also covers custom
      // adapters that throw or return false after mutating the key.
      applied.push({ key, previous, hadPrevious });
      let written: boolean | void = undefined;
      if (pending.kind === "set") {
        written = ctx.state.set(key, pending.value);
      } else {
        ctx.state.reset(key);
      }
      const missingAfter =
        pending.kind === "set" &&
        typeof ctx.state.has === "function" &&
        !ctx.state.has(key);
      if (written === false || missingAfter) {
        throw new LogicAbortError(
          W_ACTION_FAILED,
          `State write to "${key}" was rejected by the store`,
          { key },
        );
      }
    }
  } catch (error) {
    // Roll back already-applied writes to exact prior values and key presence.
    for (let i = applied.length - 1; i >= 0; i--) {
      const item = applied[i];
      try {
        if (item.hadPrevious) {
          ctx.state.set(item.key, item.previous);
        } else if (typeof ctx.state.delete === "function") {
          ctx.state.delete(item.key);
        } else {
          ctx.state.set(item.key, undefined);
        }
      } catch {
        // ignore rollback failures
      }
    }
    if (error instanceof LogicAbortError) throw error;
    const message = error instanceof Error ? error.message : "state commit failed";
    throw abortRuntime(`State commit failed: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// Lexical scopes
// ---------------------------------------------------------------------------

function currentFrame(ctx: ExecContext): ScopeFrame {
  const frame = ctx.scopes[ctx.scopes.length - 1];
  if (frame === undefined) {
    throw abortRuntime("No active logic scope");
  }
  return frame;
}

function findBinding(
  ctx: ExecContext,
  name: string,
): Binding | undefined {
  for (let i = ctx.scopes.length - 1; i >= ctx.scopeBase; i--) {
    const binding = ctx.scopes[i].bindings.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

function declareBinding(
  ctx: ExecContext,
  name: string,
  value: unknown,
  isConst: boolean,
): void {
  const frame = currentFrame(ctx);
  if (frame.bindings.has(name)) {
    throw abortRuntime(`Variable "${name}" is already declared in this scope`, {
      name,
    });
  }
  frame.bindings.set(name, { value, isConst });
}

function assignBinding(
  ctx: ExecContext,
  name: string,
  operator: "=" | "+=" | "-=",
  value: unknown,
): void {
  const binding = findBinding(ctx, name);
  if (binding === undefined) {
    throw abortRuntime(`Assignment to undeclared variable "${name}"`, { name });
  }
  if (binding.isConst) {
    throw abortRuntime(`Cannot assign to constant "${name}"`, { name });
  }
  if (operator === "=") {
    binding.value = value;
    return;
  }
  if (operator === "+=") {
    binding.value = addValues(binding.value, value, "+=");
    return;
  }
  binding.value = addValues(binding.value, value, "-=");
}

function logicString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : undefined;
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  return undefined;
}

function addValues(left: unknown, right: unknown, operator: "+=" | "-="): unknown {
  if (operator === "-=") {
    if (!isFiniteNumber(left) || !isFiniteNumber(right)) {
      throw abortRuntime("Operator \"-=\" expects finite numbers");
    }
    const result = left - right;
    if (!Number.isFinite(result)) {
      throw abortRuntime("Numeric result is not finite");
    }
    return result === 0 ? 0 : result;
  }
  if (typeof left === "string" || typeof right === "string") {
    const leftString = logicString(left);
    const rightString = logicString(right);
    if (leftString === undefined || rightString === undefined) {
      throw abortRuntime("Operator \"+=\" cannot concatenate this value");
    }
    const combined = leftString + rightString;
    if (combined.length > BUILTIN_MAX_OUTPUT_LENGTH) {
      throw abortRuntime(
        `String result exceeds ${BUILTIN_MAX_OUTPUT_LENGTH} characters`,
      );
    }
    return combined;
  }
  if (isFiniteNumber(left) && isFiniteNumber(right)) {
    const result = left + right;
    if (!Number.isFinite(result)) {
      throw abortRuntime("Numeric result is not finite");
    }
    return result === 0 ? 0 : result;
  }
  throw abortRuntime("Operator \"+=\" expects numbers or strings");
}

function buildLocals(ctx: ExecContext): Record<string, unknown> {
  const locals: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (let i = ctx.scopeBase; i < ctx.scopes.length; i++) {
    const frame = ctx.scopes[i];
    if (frame === undefined) continue;
    for (const [name, binding] of frame.bindings) {
      setOwn(locals, name, binding.value);
    }
  }
  return locals;
}

// ---------------------------------------------------------------------------
// Expression evaluation (IU-Expr AST, sharing logic budgets)
// ---------------------------------------------------------------------------

function evaluateExpr(ctx: ExecContext, ast: ExprAst): unknown {
  const remaining = ctx.budget.maxLogicSteps - ctx.steps;
  if (remaining <= 0) {
    throw abortBudget(
      ctx,
      `Logic call exceeded step budget ${ctx.budget.maxLogicSteps}`,
      { limit: ctx.budget.maxLogicSteps, steps: ctx.steps },
    );
  }
  const scope: Scope = {
    state: ctx.stateView,
    data: undefined,
    answer: { done: true },
    props: {},
    functions: ctx.exprFunctions,
    locals: buildLocals(ctx),
    key: ctx.key,
  };
  const result = evaluateExpressionResult(ast, scope, {
    silent: true,
    key: ctx.key,
    attr: ctx.attr,
    sharedSteps: ctx.stepCounter,
    budget: {
      maxNodes: Math.min(2048, ctx.budget.maxLogicFuncNodes),
      maxDepth: 128,
      // Shared counter holds absolute steps; cap at logic maxLogicSteps so outer
      // AST steps and inner logic steps abort together at one hard ceiling.
      maxSteps: ctx.budget.maxLogicSteps,
      maxSourceLength: ctx.budget.maxLogicBlockBytes,
    },
  });
  if (ctx.steps > ctx.budget.maxLogicSteps) {
    throw abortBudget(
      ctx,
      `Logic call exceeded step budget ${ctx.budget.maxLogicSteps}`,
      { limit: ctx.budget.maxLogicSteps, steps: ctx.steps },
    );
  }
  if (result.diagnostics.length > 0) {
    let firstFatal: Diagnostic | undefined;
    for (const diagnostic of result.diagnostics) {
      if (diagnostic.code === W_UNKNOWN_ACTION) {
        // Uncompiled logic function calls are a no-op (undefined) with a
        // diagnostic; they must not roll back unrelated state/effects.
        ctx.reporter.report(
          diagnostic.code,
          diagnostic.message,
          diagnostic.detail,
        );
        continue;
      }
      if (firstFatal === undefined) firstFatal = diagnostic;
    }
    if (firstFatal !== undefined) {
      if (
        firstFatal.code === W_LOGIC_WRITE_IN_EXPR ||
        firstFatal.code === E_LOGIC_BUDGET ||
        firstFatal.code === E_CANVAS_BUDGET ||
        firstFatal.code === W_LOGIC_ERROR ||
        firstFatal.code === W_CANVAS_INVALID
      ) {
        throw new LogicAbortError(
          firstFatal.code,
          firstFatal.message,
          firstFatal.detail,
        );
      }
      if (firstFatal.code === E_EXPR_BUDGET) {
        throw abortBudget(ctx, firstFatal.message, firstFatal.detail);
      }
      throw new LogicAbortError(
        W_LOGIC_ERROR,
        firstFatal.message,
        firstFatal.detail,
      );
    }
  }
  if (!result.ok && result.diagnostics.length === 0) {
    throw abortRuntime("Logic expression evaluation failed");
  }
  return result.value;
}

// ---------------------------------------------------------------------------
// Canvas commands
// ---------------------------------------------------------------------------

function invalidCanvas(message: string, detail?: unknown): LogicAbortError {
  return new LogicAbortError(W_CANVAS_INVALID, message, detail);
}

function requireArgs(
  name: string,
  args: readonly unknown[],
  min: number,
  max: number,
): void {
  if (args.length < min || args.length > max) {
    throw invalidCanvas(
      `${name}() expects ${min === max ? min : `${min}-${max}`} arguments`,
      { command: name, args: args.length },
    );
  }
}

function requireFiniteNumber(value: unknown, label: string): number {
  if (!isFiniteNumber(value)) {
    throw invalidCanvas(`${label} must be a finite number`, { label });
  }
  return value;
}

function validateOptsObject(
  value: unknown,
  allowed: readonly string[],
  command: string,
): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw invalidCanvas(`${command}() options must be a plain object`, { command });
  }
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (allowed.indexOf(key) < 0) {
      throw invalidCanvas(`${command}() option "${key}" is not allowed`, {
        command,
        option: key,
      });
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    copy[key] = descriptor.value;
  }
  return copy;
}

function validateColorOption(
  opts: Record<string, unknown>,
  key: "fill" | "stroke",
  command: string,
  allowNone: boolean,
): void {
  if (!hasOwn(opts, key)) return;
  const value = opts[key];
  if (!isValidCanvasColorValue(value, allowNone)) {
    throw invalidCanvas(`${command}() ${key} must be a theme token name`, {
      command,
      option: key,
    });
  }
}

function validateStrokeWidth(
  opts: Record<string, unknown>,
  command: string,
): void {
  if (!hasOwn(opts, "strokeWidth")) return;
  const value = opts.strokeWidth;
  if (!isValidCanvasStrokeWidth(value)) {
    throw invalidCanvas(`${command}() strokeWidth must be 1-8`, { command });
  }
}

function buildCanvasCommand(
  ctx: ExecContext,
  name: LogicCanvasCommandName,
  args: readonly unknown[],
): LogicCanvasCommand {
  switch (name) {
    case "clear": {
      requireArgs("clear", args, 0, 1);
      const command: Record<string, unknown> = { op: "clear" };
      if (args.length === 1 && args[0] !== undefined) {
        if (!isValidCanvasColorValue(args[0], true)) {
          throw invalidCanvas("clear() fill must be a theme token name");
        }
        command.fill = args[0];
      }
      return deepFreeze(command as LogicCanvasCommand);
    }
    case "rect": {
      requireArgs("rect", args, 4, 5);
      const x = requireFiniteNumber(args[0], "x");
      const y = requireFiniteNumber(args[1], "y");
      const w = requireFiniteNumber(args[2], "w");
      const h = requireFiniteNumber(args[3], "h");
      const opts = validateOptsObject(
        args[4],
        ["fill", "stroke", "strokeWidth", "radius"],
        "rect",
      );
      validateColorOption(opts, "fill", "rect", true);
      validateColorOption(opts, "stroke", "rect", true);
      validateStrokeWidth(opts, "rect");
      if (hasOwn(opts, "radius")) {
        const radius = opts.radius;
        if (!isValidCanvasRadius(radius)) {
          throw invalidCanvas("rect() radius must be 0-24", { command: "rect" });
        }
      }
      const command: Record<string, unknown> = { op: "rect", x, y, w, h };
      if (Object.keys(opts).length > 0) command.opts = opts;
      return deepFreeze(command as LogicCanvasCommand);
    }
    case "line": {
      requireArgs("line", args, 4, 5);
      const x1 = requireFiniteNumber(args[0], "x1");
      const y1 = requireFiniteNumber(args[1], "y1");
      const x2 = requireFiniteNumber(args[2], "x2");
      const y2 = requireFiniteNumber(args[3], "y2");
      const opts = validateOptsObject(
        args[4],
        ["stroke", "strokeWidth", "dash"],
        "line",
      );
      validateColorOption(opts, "stroke", "line", true);
      validateStrokeWidth(opts, "line");
      if (hasOwn(opts, "dash")) {
        const dash = opts.dash;
        if (
          !Array.isArray(dash) ||
          dash.length > 64 ||
          dash.some((item) => !isFiniteNumber(item) || item < 0)
        ) {
          throw invalidCanvas("line() dash must be an array of non-negative numbers", {
            command: "line",
          });
        }
      }
      const command: Record<string, unknown> = { op: "line", x1, y1, x2, y2 };
      if (Object.keys(opts).length > 0) command.opts = opts;
      return deepFreeze(command as LogicCanvasCommand);
    }
    case "circle": {
      requireArgs("circle", args, 3, 4);
      const cx = requireFiniteNumber(args[0], "cx");
      const cy = requireFiniteNumber(args[1], "cy");
      const r = requireFiniteNumber(args[2], "r");
      if (r < 0) throw invalidCanvas("circle() radius must be non-negative");
      const opts = validateOptsObject(
        args[3],
        ["fill", "stroke", "strokeWidth"],
        "circle",
      );
      validateColorOption(opts, "fill", "circle", true);
      validateColorOption(opts, "stroke", "circle", true);
      validateStrokeWidth(opts, "circle");
      const command: Record<string, unknown> = { op: "circle", cx, cy, r };
      if (Object.keys(opts).length > 0) command.opts = opts;
      return deepFreeze(command as LogicCanvasCommand);
    }
    case "path": {
      requireArgs("path", args, 1, 2);
      const points = args[0];
      if (!Array.isArray(points) || points.length > 2048) {
        throw invalidCanvas("path() points must be an array (max 2048)", {
          command: "path",
        });
      }
      const normalized: Array<readonly [number, number]> = [];
      for (const point of points) {
        if (
          !Array.isArray(point) ||
          point.length !== 2 ||
          !isFiniteNumber(point[0]) ||
          !isFiniteNumber(point[1])
        ) {
          throw invalidCanvas("path() points must be [x, y] pairs", {
            command: "path",
          });
        }
        normalized.push([point[0], point[1]]);
      }
      const opts = validateOptsObject(
        args[1],
        ["fill", "stroke", "strokeWidth", "closed"],
        "path",
      );
      validateColorOption(opts, "fill", "path", true);
      validateColorOption(opts, "stroke", "path", true);
      validateStrokeWidth(opts, "path");
      if (hasOwn(opts, "closed") && typeof opts.closed !== "boolean") {
        throw invalidCanvas("path() closed must be a boolean", { command: "path" });
      }
      const command: Record<string, unknown> = { op: "path", points: normalized };
      if (Object.keys(opts).length > 0) command.opts = opts;
      return deepFreeze(command as LogicCanvasCommand);
    }
    case "text": {
      requireArgs("text", args, 3, 4);
      const x = requireFiniteNumber(args[0], "x");
      const y = requireFiniteNumber(args[1], "y");
      if (typeof args[2] !== "string" || args[2].length > 1024) {
        throw invalidCanvas("text() text must be a string (max 1024 chars)", {
          command: "text",
        });
      }
      const text = args[2];
      const opts = validateOptsObject(args[3], ["fill", "size", "weight"], "text");
      validateColorOption(opts, "fill", "text", false);
      if (
        hasOwn(opts, "size") &&
        (typeof opts.size !== "string" ||
          ["xs", "sm", "base", "lg"].indexOf(opts.size) < 0)
      ) {
        throw invalidCanvas("text() size must be xs|sm|base|lg", {
          command: "text",
        });
      }
      if (
        hasOwn(opts, "weight") &&
        (typeof opts.weight !== "string" ||
          ["normal", "medium", "semibold", "bold"].indexOf(opts.weight) < 0)
      ) {
        throw invalidCanvas(
          "text() weight must be normal|medium|semibold|bold",
          { command: "text" },
        );
      }
      const command: Record<string, unknown> = { op: "text", x, y, text };
      if (Object.keys(opts).length > 0) command.opts = opts;
      return deepFreeze(command as LogicCanvasCommand);
    }
    default:
      throw invalidCanvas(`Unknown Canvas command "${String(name)}"`);
  }
}

function executeCanvasCommand(
  ctx: ExecContext,
  name: string,
  args: readonly unknown[],
): unknown {
  if (!isLogicCanvasCommandName(name)) {
    throw abortRuntime(`Unknown Canvas command "${name}"`);
  }
  if (ctx.mode !== "canvas") {
    throw abortWrite(
      `Canvas command "${name}" is not allowed in ${ctx.mode} mode`,
      { command: name },
    );
  }
  const nextOps = ctx.canvasOps + 1;
  if (nextOps > ctx.budget.maxCanvasOps) {
    throw new LogicAbortError(
      E_CANVAS_BUDGET,
      `Canvas draw exceeded maxCanvasOps (${ctx.budget.maxCanvasOps})`,
      { limit: ctx.budget.maxCanvasOps, ops: nextOps },
    );
  }
  const command = buildCanvasCommand(
    ctx,
    name as LogicCanvasCommandName,
    args,
  );
  ctx.canvasOps = nextOps;
  ctx.canvasCommands.push(command);
  return undefined;
}

// ---------------------------------------------------------------------------
// Functions / statements
// ---------------------------------------------------------------------------

const FALLBACK_BLOCKED_PROPERTIES = new Set<string>([
  "then",
  "toJSON",
  "constructor",
  "__proto__",
  "prototype",
  "toString",
  "valueOf",
]);

/**
 * Wrap an IU-Expr callable table so calls to not-yet-registered logic functions
 * resolve to a no-op that reports `W_UNKNOWN_ACTION` and returns `undefined`
 * (SPEC §3.5.1) instead of a generic expression error.
 */
export function withUnknownLogicFunctionFallback(
  target: Record<string, ExprCallable>,
): Record<string, ExprCallable> {
  const cache = new Map<string, ExprCallable>();
  const fallbackFor = (name: string): ExprCallable => {
    const cached = cache.get(name);
    if (cached !== undefined) return cached;
    const callable: ExprCallable = (_args, context) => {
      context.report(W_UNKNOWN_ACTION, `Unknown logic function "${name}"`, {
        name,
      });
      return undefined;
    };
    cache.set(name, callable);
    return callable;
  };
  return new Proxy(target, {
    get(obj, property) {
      if (typeof property !== "string") return undefined;
      if (hasOwn(obj, property)) return obj[property];
      if (FALLBACK_BLOCKED_PROPERTIES.has(property)) return undefined;
      return fallbackFor(property);
    },
    getOwnPropertyDescriptor(obj, property) {
      if (typeof property !== "string") return undefined;
      if (hasOwn(obj, property)) {
        return Object.getOwnPropertyDescriptor(obj, property);
      }
      if (FALLBACK_BLOCKED_PROPERTIES.has(property)) return undefined;
      return {
        value: fallbackFor(property),
        enumerable: true,
        configurable: true,
        writable: true,
      };
    },
    has(obj, property) {
      if (typeof property !== "string") return false;
      if (hasOwn(obj, property)) return true;
      if (FALLBACK_BLOCKED_PROPERTIES.has(property)) return false;
      return true;
    },
    ownKeys(obj) {
      return Object.keys(obj);
    },
    getPrototypeOf(obj) {
      return Object.getPrototypeOf(obj);
    },
  });
}

function buildExprFunctions(ctx: ExecContext): Record<string, ExprCallable> {
  const map: Record<string, ExprCallable> = {};
  for (const name of ctx.functions.keys()) {
    const callable: ExprCallable = (args) => callFunction(ctx, name, args);
    setOwn(map, name, callable);
  }
  for (const commandName of [
    "clear",
    "rect",
    "line",
    "circle",
    "path",
    "text",
  ] as const) {
    if (hasOwn(map, commandName)) continue;
    const callable: ExprCallable = (args) =>
      executeCanvasCommand(ctx, commandName, args);
    setOwn(map, commandName, callable);
  }
  return withUnknownLogicFunctionFallback(map);
}

function callFunction(
  ctx: ExecContext,
  name: string,
  args: readonly unknown[],
): unknown {
  const decl = ctx.functions.get(name);
  if (decl === undefined) {
    throw abortRuntime(`Unknown logic function "${name}"`, { name });
  }
  ctx.depth += 1;
  if (ctx.depth > ctx.budget.maxLogicCallDepth) {
    ctx.depth -= 1;
    throw abortBudget(
      ctx,
      `Logic call depth exceeded ${ctx.budget.maxLogicCallDepth}`,
      { limit: ctx.budget.maxLogicCallDepth, function: name },
    );
  }
  const previousBase = ctx.scopeBase;
  // Each invocation gets an isolated lexical base: it cannot see caller
  // locals or loop variables below this index.
  ctx.scopeBase = ctx.scopes.length;
  const frame: ScopeFrame = { bindings: new Map<string, Binding>() };
  for (let i = 0; i < decl.params.length; i++) {
    frame.bindings.set(decl.params[i], {
      value: args[i],
      isConst: false,
    });
  }
  ctx.scopes.push(frame);
  try {
    spendSteps(ctx, 1);
    try {
      execBlock(ctx, decl.body);
      return undefined;
    } catch (signal) {
      if (signal instanceof LogicReturnSignal) return signal.value;
      if (signal instanceof LogicBreakSignal || signal instanceof LogicContinueSignal) {
        throw abortRuntime(`"break"/"continue" outside of a loop`);
      }
      throw signal;
    }
  } finally {
    ctx.scopes.pop();
    ctx.scopeBase = previousBase;
    ctx.depth -= 1;
  }
}

function execBlock(ctx: ExecContext, block: LogicBlock): void {
  ctx.scopes.push({ bindings: new Map<string, Binding>() });
  try {
    for (const statement of block.statements) {
      execStatement(ctx, statement);
    }
  } finally {
    ctx.scopes.pop();
  }
}

function execStatement(ctx: ExecContext, statement: LogicStatement): void {
  checkAbortSignal(ctx);
  spendSteps(ctx, 1);
  switch (statement.kind) {
    case "decl": {
      const value = evaluateExpr(ctx, statement.value);
      declareBinding(
        ctx,
        statement.name,
        value,
        statement.declKind === "const",
      );
      return;
    }
    case "assign": {
      const value = evaluateExpr(ctx, statement.value);
      assignBinding(ctx, statement.name, statement.operator, value);
      return;
    }
    case "stateAssign": {
      if (ctx.mode !== "action") {
        throw abortWrite(
          `State writes are not allowed in ${ctx.mode} mode`,
          { key: statement.key },
        );
      }
      const value = evaluateExpr(ctx, statement.value);
      queueStateSet(ctx, statement.key, value);
      return;
    }
    case "if": {
      const test = evaluateExpr(ctx, statement.test);
      if (truthy(test)) {
        execBlock(ctx, statement.consequent);
      } else if (statement.alternate !== undefined) {
        if (statement.alternate.kind === "block") {
          execBlock(ctx, statement.alternate);
        } else {
          execStatement(ctx, statement.alternate);
        }
      }
      return;
    }
    case "for": {
      const initValue = evaluateExpr(ctx, statement.init.value);
      const loopFrame: ScopeFrame = {
        bindings: new Map<string, Binding>(),
      };
      loopFrame.bindings.set(statement.init.name, {
        value: initValue,
        isConst: false,
      });
      ctx.scopes.push(loopFrame);
      try {
        while (true) {
          checkAbortSignal(ctx);
          spendSteps(ctx, 1);
          const test = evaluateExpr(ctx, statement.test);
          if (!truthy(test)) break;
          let shouldBreak = false;
          try {
            execBlock(ctx, statement.body);
          } catch (signal) {
            if (signal instanceof LogicBreakSignal) {
              shouldBreak = true;
            } else if (signal instanceof LogicContinueSignal) {
              // Continue with the update expression.
            } else {
              throw signal;
            }
          }
          if (shouldBreak) break;
          const updateValue = evaluateExpr(ctx, statement.update.value);
          assignBinding(
            ctx,
            statement.update.name,
            statement.update.operator,
            updateValue,
          );
        }
      } finally {
        ctx.scopes.pop();
      }
      return;
    }
    case "while": {
      while (true) {
        checkAbortSignal(ctx);
        spendSteps(ctx, 1);
        const test = evaluateExpr(ctx, statement.test);
        if (!truthy(test)) break;
        let shouldBreak = false;
        try {
          execBlock(ctx, statement.body);
        } catch (signal) {
          if (signal instanceof LogicBreakSignal) {
            shouldBreak = true;
          } else if (signal instanceof LogicContinueSignal) {
            // Next iteration.
          } else {
            throw signal;
          }
        }
        if (shouldBreak) break;
      }
      return;
    }
    case "return": {
      const value =
        statement.value !== undefined
          ? evaluateExpr(ctx, statement.value)
          : undefined;
      throw new LogicReturnSignal(value);
    }
    case "break":
      throw new LogicBreakSignal();
    case "continue":
      throw new LogicContinueSignal();
    case "action":
      execAction(ctx, statement.action);
      return;
    case "expr":
      evaluateExpr(ctx, statement.expression);
      return;
  }
}

function copyPlainArgs(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) return undefined;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (isForbiddenPropertyName(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    setOwn(copy, key, descriptor.value);
  }
  return copy;
}

function execAction(ctx: ExecContext, action: LogicActionNode): void {
  if (ctx.mode !== "action") {
    throw abortWrite(
      `Action "${action.kind}" is not allowed in ${ctx.mode} mode`,
      { action: action.kind },
    );
  }
  switch (action.kind) {
    case "set": {
      const value = evaluateExpr(ctx, action.value);
      queueStateSet(ctx, action.path, value);
      return;
    }
    case "toggle": {
      const current = readState(ctx, action.path);
      queueStateSet(ctx, action.path, !truthy(current));
      return;
    }
    case "inc": {
      let amount = 1;
      if (action.amount !== undefined) {
        const evaluated = evaluateExpr(ctx, action.amount);
        if (!isFiniteNumber(evaluated)) {
          throw abortRuntime("inc() amount must be a finite number", {
            path: action.path,
          });
        }
        amount = evaluated;
      }
      const current = readState(ctx, action.path);
      const base = current === undefined ? 0 : current;
      if (!isFiniteNumber(base)) {
        throw abortRuntime("inc() target must be a finite number", {
          path: action.path,
        });
      }
      const next = base + amount;
      if (!Number.isFinite(next)) {
        throw abortRuntime("inc() result is not finite", { path: action.path });
      }
      queueStateSet(ctx, action.path, next);
      return;
    }
    case "reset": {
      queueStateReset(ctx, action.path);
      return;
    }
    case "call": {
      let toolArgs: Record<string, unknown> = {};
      if (action.args !== undefined) {
        const evaluated = evaluateExpr(ctx, action.args);
        const copied = copyPlainArgs(evaluated);
        if (copied === undefined) {
          throw abortRuntime("call() args must be a plain object", {
            toolId: action.toolId,
          });
        }
        toolArgs = copied;
      }
      const effect: LogicCallEffect = {
        kind: "call",
        toolId: action.toolId,
        args: toolArgs,
        ...(action.intoKey !== undefined ? { intoKey: action.intoKey } : {}),
      };
      ctx.effects.push(effect);
      return;
    }
    case "emit": {
      let payload: unknown;
      if (action.payload !== undefined) {
        payload = evaluateExpr(ctx, action.payload);
      }
      const effect: LogicEmitEffect = {
        kind: "emit",
        eventName: action.eventName,
        ...(action.payload !== undefined ? { payload } : {}),
      };
      ctx.effects.push(effect);
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Top-level invocation
// ---------------------------------------------------------------------------

interface CoreOutcome {
  ok: boolean;
  value?: unknown;
  error?: { code: DiagnosticCode; message: string; detail?: unknown };
  reporter: LogicReporter;
  state: StateAdapter;
  mode: LogicExecutionMode;
  effects: LogicEffect[];
  commands: LogicCanvasCommand[];
  steps: number;
}

function runCore(
  functions: ReadonlyMap<string, LogicFunctionDecl>,
  name: string,
  args: readonly unknown[],
  options: LogicInvokeOptions,
  baseBudget?: LogicBudgetOptions,
): CoreOutcome {
  const budget = mergeLogicBudget(baseBudget, options.budget);
  const mode: LogicExecutionMode = options.mode ?? "action";
  const reporter = new LogicReporter(options.diagnostics, options.key, options.attr);
  const state = createStateAdapter(options);
  const decl = functions.get(name);
  if (decl === undefined) {
    const message = `Unknown logic function "${name}"`;
    reporter.report(W_UNKNOWN_ACTION, message, { name });
    return {
      ok: false,
      error: { code: W_UNKNOWN_ACTION, message, detail: { name } },
      reporter,
      state,
      mode,
      effects: [],
      commands: [],
      steps: 0,
    };
  }

  let ctx: ExecContext | undefined;
  const stateView = createReactiveState((key) => {
    if (ctx === undefined) return undefined;
    return readState(ctx, key);
  });
  const stepCounter = options.stepCounter ?? { steps: 0 };
  const built: ExecContext = {
    functions,
    mode,
    budget,
    key: options.key,
    attr: options.attr,
    signal: options.signal,
    state,
    stateView,
    stepCounter,
    get steps(): number {
      return stepCounter.steps;
    },
    set steps(value: number) {
      stepCounter.steps = value;
    },
    exprFunctions: {},
    scopes: [],
    reporter,
    pendingWrites: new Map<string, PendingWrite>(),
    effects: [],
    canvasCommands: [],
    canvasSink: options.canvas,
    scopeBase: 0,
    depth: 0,
    canvasOps: 0,
  };
  ctx = built;
  (built as { exprFunctions: Record<string, ExprCallable> }).exprFunctions =
    buildExprFunctions(built);
  const activeCtx = built;

  let ok = false;
  let value: unknown;
  let error: { code: DiagnosticCode; message: string; detail?: unknown } | undefined;
  try {
    value = callFunction(activeCtx, name, args);
    if (mode === "action") {
      commitWrites(activeCtx);
    } else if (mode === "canvas") {
      flushCanvasCommands(activeCtx, reporter);
    }
    ok = true;
  } catch (caught) {
    if (caught instanceof LogicAbortError) {
      reporter.report(caught.code, caught.message, caught.detail);
      error = {
        code: caught.code,
        message: caught.message,
        ...(caught.detail !== undefined ? { detail: caught.detail } : {}),
      };
    } else if (caught instanceof ExprRuntimeError) {
      reporter.report(caught.code, caught.message, caught.detail);
      error = {
        code: caught.code,
        message: caught.message,
        ...(caught.detail !== undefined ? { detail: caught.detail } : {}),
      };
    } else {
      const message =
        caught instanceof Error ? caught.message : "Logic execution failed";
      reporter.report(W_LOGIC_ERROR, message);
      error = { code: W_LOGIC_ERROR, message };
    }
    ok = false;
    value = undefined;
  }

  return {
    ok,
    ...(value !== undefined ? { value } : {}),
    ...(error !== undefined ? { error } : {}),
    reporter,
    state,
    mode,
    effects: ok && mode === "action" ? ctx.effects.slice() : [],
    commands: ok && mode === "canvas" ? ctx.canvasCommands.slice() : [],
    steps: ctx.steps,
  };
}

function flushCanvasCommands(
  ctx: ExecContext,
  reporter: LogicReporter,
): void {
  const sink = resolveCanvasSink(ctx.canvasSink);
  if (sink === undefined) return;
  for (const command of ctx.canvasCommands) {
    try {
      sink(command);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Canvas sink failed";
      reporter.report(W_CANVAS_INVALID, `Canvas sink failed: ${message}`, {
        command: command.op,
      });
    }
  }
}

function toResult(outcome: CoreOutcome): LogicInvokeResult {
  const diagnostics = outcome.reporter.list();
  return {
    ok: outcome.ok,
    ...(outcome.value !== undefined ? { value: outcome.value } : {}),
    diagnostics,
    effects: outcome.effects,
    commands: outcome.commands,
    steps: outcome.steps,
    committed: outcome.ok && outcome.mode === "action",
    ...(outcome.error !== undefined ? { error: outcome.error } : {}),
  };
}

/** Execute one logic function synchronously; queued effects are not dispatched. */
export function invokeLogicSync(
  functions: ReadonlyMap<string, LogicFunctionDecl>,
  name: string,
  args: readonly unknown[] = [],
  options: LogicInvokeOptions = {},
  baseBudget?: LogicBudgetOptions,
): LogicInvokeResult {
  const outcome = runCore(functions, name, args, options, baseBudget);
  return toResult(outcome);
}

async function dispatchEffects(
  effects: readonly LogicEffect[],
  options: LogicInvokeOptions,
  reporter: LogicReporter,
  state: StateAdapter,
): Promise<void> {
  for (const effect of effects) {
    if (effect.kind === "emit") {
      if (typeof options.onEvent !== "function") continue;
      const event: ActionEvent = { name: effect.eventName };
      if (options.key !== undefined) event.key = options.key;
      if (effect.payload !== undefined) event.payload = effect.payload;
      try {
        await options.onEvent(event);
      } catch (error) {
        const message = error instanceof Error ? error.message : "onEvent failed";
        reporter.report(
          W_ACTION_FAILED,
          `onEvent failed: ${message}`,
          { event: effect.eventName },
        );
      }
      continue;
    }
    const tools = options.tools;
    const tool =
      tools !== undefined && hasOwn(tools, effect.toolId)
        ? tools[effect.toolId]
        : undefined;
    if (typeof tool !== "function") {
      reporter.report(W_UNKNOWN_TOOL, `Unknown tool "${effect.toolId}"`, {
        toolId: effect.toolId,
      });
      continue;
    }
    let result: unknown;
    try {
      result = await tool(effect.args, { signal: options.signal });
    } catch (error) {
      const message = error instanceof Error ? error.message : "tool failed";
      reporter.report(
        W_ACTION_FAILED,
        `Tool "${effect.toolId}" failed: ${message}`,
        { toolId: effect.toolId },
      );
      continue;
    }
    if (effect.intoKey !== undefined) {
      try {
        const written = state.set(effect.intoKey, result);
        if (written === false) {
          reporter.report(
            W_ACTION_FAILED,
            "Writing call() result was rejected by state store",
            { key: effect.intoKey, toolId: effect.toolId },
          );
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "state write failed";
        reporter.report(
          W_ACTION_FAILED,
          `Writing call() result failed: ${message}`,
          { key: effect.intoKey, toolId: effect.toolId },
        );
      }
    }
  }
}

/**
 * Execute one logic function asynchronously, committing transactional writes
 * and dispatching queued `call`/`emit` effects after a normal return.
 */
export async function invokeLogicAsync(
  functions: ReadonlyMap<string, LogicFunctionDecl>,
  name: string,
  args: readonly unknown[] = [],
  options: LogicInvokeOptions = {},
  baseBudget?: LogicBudgetOptions,
): Promise<LogicInvokeResult> {
  const outcome = runCore(functions, name, args, options, baseBudget);
  if (
    outcome.ok &&
    outcome.mode === "action" &&
    options.dispatchEffects !== false
  ) {
    await dispatchEffects(
      outcome.effects,
      options,
      outcome.reporter,
      outcome.state,
    );
  }
  return toResult(outcome);
}

/** Build a read-only IU-Expr callable table for all registered logic functions. */
export function createLogicExprCallables(
  functions: ReadonlyMap<string, LogicFunctionDecl>,
  options: {
    getState?: (key: string) => unknown;
    state?: LogicStateInput;
    key?: string;
    attr?: string;
    budget?: LogicBudgetOptions;
    baseBudget?: LogicBudgetOptions;
  } = {},
): Record<string, ExprCallable> {
  const map: Record<string, ExprCallable> = {};
  for (const name of functions.keys()) {
    const callable: ExprCallable = (args, context) => {
      const remainingOuter = context.budget.maxSteps - context.stepsUsed;
      if (remainingOuter <= 0) {
        // Throws ExprBudgetError, which the IU-Expr evaluator reports as
        // E_EXPR_BUDGET.
        context.spendSteps(1);
      }
      const effectiveBudget = mergeLogicBudget(
        options.baseBudget,
        options.budget,
      );
      const shared = context.sharedSteps;
      const cappedSteps = Math.max(
        1,
        shared !== undefined
          ? Math.min(effectiveBudget.maxLogicSteps, context.budget.maxSteps)
          : Math.min(effectiveBudget.maxLogicSteps, remainingOuter),
      );
      const result = invokeLogicSync(
        functions,
        name,
        args,
        {
          mode: "readonly",
          ...(options.getState !== undefined
            ? { getState: options.getState }
            : {}),
          ...(options.state !== undefined ? { state: options.state } : {}),
          key: context.key ?? options.key,
          attr: context.attr ?? options.attr,
          ...(shared !== undefined ? { stepCounter: shared } : {}),
          budget: {
            ...(options.budget ?? {}),
            maxLogicSteps: cappedSteps,
          },
        },
        options.baseBudget,
      );
      // Charge outer expression budget for inner logic work only when inner
      // invocation did not already advance the shared counter directly.
      if (shared === undefined) {
        context.spendSteps(result.steps);
      }
      for (const diagnostic of result.diagnostics) {
        context.report(diagnostic.code, diagnostic.message, diagnostic.detail);
      }
      return result.ok ? result.value : undefined;
    };
    setOwn(map, name, callable);
  }
  return withUnknownLogicFunctionFallback(map);
}
