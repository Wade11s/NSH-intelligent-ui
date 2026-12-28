/**
 * IU-Action parser and executor (SPEC §3.5).
 *
 * Actions are parsed from the same expression subset plus arrow wrappers and
 * the `bind` shorthand, then interpreted as plain AST data. Execution is
 * asynchronous for `call`/logic functions and never throws into UI code:
 * failures only record diagnostics (`W_ACTION_FAILED`, `W_UNKNOWN_ACTION`,
 * `W_INVALID_ACTION`, `W_LOGIC_WRITE_IN_EXPR`).
 */

import { type ExprAst, deepFreeze } from "./ast";
import {
  ACTION_CACHE_CAPACITY,
  LruCache,
} from "./cache";
import {
  createDiagnostic,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticInit,
  DiagnosticCollector,
  W_ACTION_FAILED,
  W_INVALID_ACTION,
  W_LOGIC_WRITE_IN_EXPR,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_TOOL,
} from "../protocol/diagnostics";
import {
  createReactiveState,
  type DiagnosticSink,
  type ExprAnswerState,
  type ExprCallable,
  type ExprCallContext,
  evaluateExpressionResult,
  ExprRuntimeError,
  type Scope,
} from "./evaluator";
import { tokenize } from "./lexer";
import { type ExprBudgetOptions, parseExpression } from "./parser";
import {
  isForbiddenIdentifier,
  isForbiddenKeyword,
  isForbiddenPropertyName,
  isReservedRootIdentifier,
  isValidStateKey,
} from "./security";

export type ActionNode =
  | { readonly kind: "set"; readonly path: string; readonly value: ExprAst }
  | { readonly kind: "toggle"; readonly path: string }
  | { readonly kind: "inc"; readonly path: string; readonly amount?: ExprAst }
  | { readonly kind: "reset"; readonly path: string }
  | { readonly kind: "seq"; readonly actions: readonly ActionNode[] }
  | {
      readonly kind: "call";
      readonly toolId: string;
      readonly args?: ExprAst;
      readonly intoKey?: string;
    }
  | { readonly kind: "emit"; readonly eventName: string; readonly payload?: ExprAst }
  | { readonly kind: "function"; readonly name: string; readonly args: readonly ExprAst[] };

export interface ActionPlan {
  readonly kind: "action";
  readonly source: string;
  readonly ast: ActionNode;
  /** Arrow parameters in source order (empty for direct actions). */
  readonly params: readonly string[];
  /** Parameter bound to `$value`, when it is a custom name. */
  readonly valueParam?: string;
  /** Parameter bound to `$event`, when it is a custom name. */
  readonly eventParam?: string;
}

export interface ActionParseOptions {
  key?: string;
  attr?: string;
  useCache?: boolean;
}

export interface ActionParseResult {
  ok: boolean;
  plan?: ActionPlan;
  diagnostics: Diagnostic[];
  error?: string;
}

const ACTION_PARSE_BUDGET: ExprBudgetOptions = {
  maxNodes: 256,
  maxDepth: 48,
  maxSteps: 1000,
  maxSourceLength: 8192,
};
const HARD_MAX_ACTION_SOURCE_LENGTH = 8192;
const HARD_MAX_ACTION_NODES = 256;
const HARD_MAX_ACTION_DEPTH = 32;

class ActionConversionError extends Error {
  readonly detail?: unknown;

  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "ActionConversionError";
    this.detail = detail;
  }
}

interface CachedActionSuccess {
  readonly ok: true;
  readonly plan: ActionPlan;
}

interface CachedActionFailure {
  readonly ok: false;
  readonly message: string;
  readonly detail?: unknown;
}

type CachedActionResult = CachedActionSuccess | CachedActionFailure;

const actionCache = new LruCache<string, CachedActionResult>(ACTION_CACHE_CAPACITY);

export function actionCacheSize(): number {
  return actionCache.size;
}

export function clearActionCache(): void {
  actionCache.clear();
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

function literalString(node: ExprAst | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (node.kind === "literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function extractStatePath(node: ExprAst | undefined, role: string): string {
  if (node === undefined) {
    throw new ActionConversionError(`Missing state path for ${role}`);
  }
  const direct = literalString(node);
  if (direct !== undefined) {
    if (!isValidStateKey(direct)) {
      throw new ActionConversionError(`Invalid state key "${direct}" for ${role}`);
    }
    return direct;
  }
  if (
    node.kind === "member" &&
    !node.optional &&
    node.object.kind === "identifier" &&
    node.object.name === "state"
  ) {
    let key: string | undefined;
    if (!node.computed && typeof node.property === "string") {
      key = node.property;
    } else if (node.computed && typeof node.property !== "string") {
      key = literalString(node.property);
    }
    if (key === undefined) {
      throw new ActionConversionError(
        `State path for ${role} must be a literal key or state.<key>`,
      );
    }
    if (!isValidStateKey(key)) {
      throw new ActionConversionError(`Invalid state key "${key}" for ${role}`);
    }
    return key;
  }
  throw new ActionConversionError(
    `State path for ${role} must be a string literal or state.<key>`,
  );
}

function extractToolId(node: ExprAst | undefined): string {
  const value = literalString(node);
  if (value === undefined) {
    throw new ActionConversionError("call() expects a string literal tool id");
  }
  if (value.length === 0 || value.length > 128) {
    throw new ActionConversionError("call() tool id must be 1-128 characters");
  }
  return value;
}

function extractEventName(node: ExprAst | undefined): string {
  const value = literalString(node);
  if (value === undefined) {
    throw new ActionConversionError("emit() expects a string literal event name");
  }
  if (value.length === 0 || value.length > 128) {
    throw new ActionConversionError("emit() event name must be 1-128 characters");
  }
  return value;
}

function convertActionAst(root: ExprAst): ActionNode {
  let nodeCount = 0;

  const convert = (node: ExprAst, depth: number): ActionNode => {
    if (depth > HARD_MAX_ACTION_DEPTH) {
      throw new ActionConversionError("Action nesting is too deep");
    }
    nodeCount += 1;
    if (nodeCount > HARD_MAX_ACTION_NODES) {
      throw new ActionConversionError("Action exceeds the maximum number of actions");
    }
    if (node.kind !== "call") {
      throw new ActionConversionError("Action must be a function call expression");
    }
    if (node.callee.kind !== "identifier") {
      throw new ActionConversionError("Action callee must be a function name");
    }
    const name = node.callee.name;
    if (isForbiddenIdentifier(name) || isForbiddenKeyword(name)) {
      throw new ActionConversionError(`Forbidden action name "${name}"`);
    }
    const args = node.arguments;

    switch (name) {
      case "set": {
        if (args.length !== 2) {
          throw new ActionConversionError("set() expects 2 arguments: (path, value)");
        }
        const path = extractStatePath(args[0], "set");
        return { kind: "set", path, value: args[1] };
      }
      case "toggle": {
        if (args.length !== 1) {
          throw new ActionConversionError("toggle() expects 1 argument: (path)");
        }
        const path = extractStatePath(args[0], "toggle");
        return { kind: "toggle", path };
      }
      case "inc": {
        if (args.length < 1 || args.length > 2) {
          throw new ActionConversionError("inc() expects 1-2 arguments: (path, amount?)");
        }
        const path = extractStatePath(args[0], "inc");
        if (args.length === 2) {
          return { kind: "inc", path, amount: args[1] };
        }
        return { kind: "inc", path };
      }
      case "reset": {
        if (args.length !== 1) {
          throw new ActionConversionError("reset() expects 1 argument: (path)");
        }
        const path = extractStatePath(args[0], "reset");
        return { kind: "reset", path };
      }
      case "seq": {
        if (args.length < 1) {
          throw new ActionConversionError("seq() expects at least one action");
        }
        const actions: ActionNode[] = [];
        for (const arg of args) {
          actions.push(convert(arg, depth + 1));
        }
        return { kind: "seq", actions };
      }
      case "call": {
        if (args.length < 1 || args.length > 3) {
          throw new ActionConversionError(
            "call() expects 1-3 arguments: (toolId, args?, intoKey?)",
          );
        }
        const toolId = extractToolId(args[0]);
        let argsExpr: ExprAst | undefined;
        let intoKey: string | undefined;
        if (args.length === 2) {
          const secondString = literalString(args[1]);
          if (secondString !== undefined) {
            intoKey = extractStatePath(args[1], "call intoKey");
          } else {
            argsExpr = args[1];
          }
        } else if (args.length === 3) {
          argsExpr = args[1];
          intoKey = extractStatePath(args[2], "call intoKey");
        }
        if (argsExpr !== undefined && intoKey !== undefined) {
          return { kind: "call", toolId, args: argsExpr, intoKey };
        }
        if (argsExpr !== undefined) return { kind: "call", toolId, args: argsExpr };
        if (intoKey !== undefined) return { kind: "call", toolId, intoKey };
        return { kind: "call", toolId };
      }
      case "emit": {
        if (args.length < 1 || args.length > 2) {
          throw new ActionConversionError("emit() expects 1-2 arguments: (name, payload?)");
        }
        const eventName = extractEventName(args[0]);
        if (args.length === 2) {
          return { kind: "emit", eventName, payload: args[1] };
        }
        return { kind: "emit", eventName };
      }
      default: {
        if (name.charAt(0) === "$") {
          throw new ActionConversionError(`Invalid action function "${name}"`);
        }
        return { kind: "function", name, args: args.slice() };
      }
    }
  };

  return convert(root, 0);
}

function parseParams(
  tokens: readonly { type: string; value: string }[],
): { params: string[]; valueParam?: string; eventParam?: string } {
  const params: string[] = [];
  if (tokens.length === 0) return { params };
  let expectIdentifier = true;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (expectIdentifier) {
      if (token.type !== "identifier") {
        throw new ActionConversionError("Arrow parameters must be identifiers");
      }
      params.push(token.value);
      expectIdentifier = false;
    } else {
      if (token.type !== "punctuator" || token.value !== ",") {
        throw new ActionConversionError("Arrow parameters must be comma separated");
      }
      expectIdentifier = true;
    }
  }
  if (expectIdentifier) {
    throw new ActionConversionError("Trailing comma in arrow parameters");
  }
  if (params.length > 2) {
    throw new ActionConversionError("Arrow wrapper accepts at most 2 parameters");
  }

  const seen = new Set<string>();
  let valueParam: string | undefined;
  let eventParam: string | undefined;
  for (const name of params) {
    if (seen.has(name)) {
      throw new ActionConversionError(`Duplicate arrow parameter "${name}"`);
    }
    seen.add(name);
    if (isForbiddenIdentifier(name) || isForbiddenKeyword(name)) {
      throw new ActionConversionError(`Forbidden arrow parameter "${name}"`);
    }
    if (isReservedRootIdentifier(name)) {
      throw new ActionConversionError(`Arrow parameter "${name}" is reserved`);
    }
    if (name.charAt(0) === "$" && name !== "$value" && name !== "$event") {
      throw new ActionConversionError(`Unknown action variable "${name}"`);
    }
    if (name === "$value") {
      if (valueParam !== undefined) {
        throw new ActionConversionError("Arrow wrapper has two $value parameters");
      }
      valueParam = name;
    } else if (name === "$event") {
      if (eventParam !== undefined) {
        throw new ActionConversionError("Arrow wrapper has two $event parameters");
      }
      eventParam = name;
    } else if (valueParam === undefined) {
      valueParam = name;
    } else if (eventParam === undefined) {
      eventParam = name;
    } else {
      throw new ActionConversionError("Arrow wrapper has too many parameters");
    }
  }
  return { params, valueParam, eventParam };
}

function parseActionUncached(source: string): CachedActionResult {
  if (typeof source !== "string") {
    return { ok: false, message: "Action source must be a string" };
  }
  if (source.length > HARD_MAX_ACTION_SOURCE_LENGTH) {
    return {
      ok: false,
      message: `Action source exceeds ${HARD_MAX_ACTION_SOURCE_LENGTH} characters`,
      detail: { length: source.length, limit: HARD_MAX_ACTION_SOURCE_LENGTH },
    };
  }
  const lexed = tokenize(source);
  if (!lexed.ok) {
    const error = lexed.error ?? { message: "Lexer error", position: 0 };
    return {
      ok: false,
      message: `${error.message} at position ${error.position}`,
      detail: { position: error.position },
    };
  }
  const tokens = lexed.tokens;
  try {
    let params: string[] = [];
    let valueParam: string | undefined;
    let eventParam: string | undefined;
    let bodySource = source;

    const first = tokens[0];
    const second = tokens[1];
    if (first.type === "punctuator" && first.value === "(") {
      let depth = 1;
      let i = 1;
      while (i < tokens.length) {
        const token = tokens[i];
        if (token.type === "eof") break;
        if (token.type === "punctuator" && token.value === "(") depth += 1;
        else if (token.type === "punctuator" && token.value === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
        i += 1;
      }
      const closeToken = tokens[i];
      const arrowToken = tokens[i + 1];
      if (
        closeToken !== undefined &&
        closeToken.type === "punctuator" &&
        closeToken.value === ")" &&
        arrowToken !== undefined &&
        arrowToken.type === "punctuator" &&
        arrowToken.value === "=>"
      ) {
        const parsedParams = parseParams(tokens.slice(1, i));
        params = parsedParams.params;
        valueParam = parsedParams.valueParam;
        eventParam = parsedParams.eventParam;
        const bodyToken = tokens[i + 2];
        if (bodyToken === undefined || bodyToken.type === "eof") {
          throw new ActionConversionError("Arrow wrapper has an empty body");
        }
        bodySource = source.slice(bodyToken.start);
      }
    } else if (
      first.type === "identifier" &&
      second !== undefined &&
      second.type === "punctuator" &&
      second.value === "=>"
    ) {
      const parsedParams = parseParams([first]);
      params = parsedParams.params;
      valueParam = parsedParams.valueParam;
      eventParam = parsedParams.eventParam;
      const bodyToken = tokens[2];
      if (bodyToken === undefined || bodyToken.type === "eof") {
        throw new ActionConversionError("Arrow wrapper has an empty body");
      }
      bodySource = source.slice(bodyToken.start);
    }

    const parsedExpr = parseExpression(bodySource, {
      budget: ACTION_PARSE_BUDGET,
      useCache: true,
    });
    if (!parsedExpr.ok || parsedExpr.ast === undefined) {
      throw new ActionConversionError(
        `Invalid action expression: ${parsedExpr.error ?? "parse error"}`,
        { reason: parsedExpr.error },
      );
    }
    const ast = convertActionAst(parsedExpr.ast);
    const plan: ActionPlan = {
      kind: "action",
      source,
      ast,
      params,
      ...(valueParam !== undefined ? { valueParam } : {}),
      ...(eventParam !== undefined ? { eventParam } : {}),
    };
    return { ok: true, plan: deepFreeze(plan) };
  } catch (error) {
    if (error instanceof ActionConversionError) {
      return { ok: false, message: error.message, detail: error.detail };
    }
    const message = error instanceof Error ? error.message : "Action parse failed";
    return { ok: false, message };
  }
}

function makeActionParseDiagnostic(
  failure: CachedActionFailure,
  options: ActionParseOptions,
): Diagnostic {
  return createDiagnostic(W_INVALID_ACTION, failure.message, {
    key: options.key,
    attr: options.attr,
    detail: failure.detail,
  });
}

/** Parse an IU-Action source string into an immutable ActionPlan. Never throws. */
export function parseAction(
  source: string,
  options: ActionParseOptions = {},
): ActionParseResult {
  if (typeof source !== "string") {
    const diagnostic = createDiagnostic(W_INVALID_ACTION, "Action source must be a string", {
      key: options.key,
      attr: options.attr,
    });
    return { ok: false, diagnostics: [diagnostic], error: diagnostic.message };
  }
  if (source.length > HARD_MAX_ACTION_SOURCE_LENGTH) {
    const message = `Action source exceeds ${HARD_MAX_ACTION_SOURCE_LENGTH} characters`;
    const diagnostic = createDiagnostic(W_INVALID_ACTION, message, {
      key: options.key,
      attr: options.attr,
      detail: { length: source.length, limit: HARD_MAX_ACTION_SOURCE_LENGTH },
    });
    return { ok: false, diagnostics: [diagnostic], error: message };
  }

  const useCache = options.useCache !== false;
  let result = useCache ? actionCache.get(source) : undefined;
  if (result === undefined) {
    result = parseActionUncached(source);
    if (useCache) actionCache.set(source, result);
  }
  if (!result.ok) {
    const diagnostic = makeActionParseDiagnostic(result, options);
    return { ok: false, diagnostics: [diagnostic], error: result.message };
  }
  return { ok: true, plan: result.plan, diagnostics: [] };
}

/** Parse an action source and return only the plan (undefined on failure). */
export function getCompiledAction(
  source: string,
  options: ActionParseOptions = {},
): ActionPlan | undefined {
  const result = parseAction(source, options);
  return result.ok ? result.plan : undefined;
}

// ---------------------------------------------------------------------------
// Bind sugar
// ---------------------------------------------------------------------------

export interface BindPlan {
  readonly bind: string;
  readonly path: string;
  readonly value: ExprAst;
  readonly onChange: ActionPlan;
  readonly initial?: unknown;
}

export interface BindPlanResult {
  ok: boolean;
  plan?: BindPlan;
  diagnostics: Diagnostic[];
}

export function buildBindAction(
  path: string,
  options: ActionParseOptions = {},
): ActionParseResult {
  if (!isValidStateKey(path)) {
    const message = `Invalid bind path "${String(path)}"`;
    const diagnostic = createDiagnostic(W_INVALID_ACTION, message, {
      key: options.key,
      attr: options.attr ?? "bind",
      detail: { path },
    });
    return { ok: false, diagnostics: [diagnostic], error: message };
  }
  const valueAst: ExprAst = deepFreeze({ kind: "identifier", name: "$value" });
  const ast: ActionNode = deepFreeze({
    kind: "set",
    path,
    value: valueAst,
  });
  const plan: ActionPlan = deepFreeze({
    kind: "action",
    source: `($value) => set('${path}', $value)`,
    ast,
    params: ["$value"],
    valueParam: "$value",
  });
  return { ok: true, plan, diagnostics: [] };
}

/**
 * `bind="path"` sugar: `value={state.path}` plus
 * `onChange={(v) => set('path', v)}`, carrying `initial` for first mount.
 */
export function buildBindPlan(
  bind: string,
  initial?: unknown,
  options: ActionParseOptions = {},
): BindPlanResult {
  if (!isValidStateKey(bind)) {
    const message = `Invalid bind path "${String(bind)}"`;
    const diagnostic = createDiagnostic(W_INVALID_ACTION, message, {
      key: options.key,
      attr: options.attr ?? "bind",
      detail: { bind },
    });
    return { ok: false, diagnostics: [diagnostic] };
  }
  const actionResult = buildBindAction(bind, options);
  if (!actionResult.ok || actionResult.plan === undefined) {
    return { ok: false, diagnostics: actionResult.diagnostics };
  }
  const valueExpr: ExprAst = deepFreeze({
    kind: "member",
    object: { kind: "identifier", name: "state" },
    property: { kind: "literal", value: bind },
    computed: true,
    optional: false,
  });
  const plan: BindPlan = {
    bind,
    path: bind,
    value: valueExpr,
    onChange: actionResult.plan,
    ...(initial !== undefined ? { initial } : {}),
  };
  return { ok: true, plan: deepFreeze(plan), diagnostics: [] };
}

export const parseBind = buildBindPlan;

// ---------------------------------------------------------------------------
// Action execution
// ---------------------------------------------------------------------------

export interface ActionStateApi {
  get(key: string): unknown;
  set(key: string, value: unknown): boolean | void;
  has?(key: string): boolean;
  reset?(key: string): void;
  getInitial?(key: string): unknown;
}

export type ActionState = ActionStateApi | Record<string, unknown>;

export type ActionTool = (
  args: Record<string, unknown>,
  options: { signal?: AbortSignal },
) => unknown | Promise<unknown>;

export interface ActionEvent {
  name: string;
  payload?: unknown;
  key?: string;
}

export interface ActionFunctionContext {
  readonly readOnly: boolean;
  readonly key?: string;
  readonly attr?: string;
  readonly runtime: ActionRuntimeOptions;
  report(code: DiagnosticCode, message: string, detail?: unknown): void;
  getState(key: string): unknown;
  setState(key: string, value: unknown): boolean | void;
}

export type ActionFunction = (
  args: readonly unknown[],
  context: ActionFunctionContext,
) => unknown | Promise<unknown>;

export interface ActionRuntimeOptions {
  state: ActionState;
  data?: unknown;
  answer?: ExprAnswerState;
  props?: Record<string, unknown>;
  locals?: Record<string, unknown>;
  /** Logic functions invoked by top-level function actions. */
  functions?: Record<string, ActionFunction>;
  /** Functions visible to expression arguments (read-only). */
  exprFunctions?: Record<string, ExprCallable>;
  tools?: Record<string, ActionTool>;
  onEvent?: (event: ActionEvent) => void | Promise<void>;
  diagnostics?: DiagnosticSink;
  budget?: ExprBudgetOptions;
  key?: string;
  attr?: string;
  allowFunctions?: readonly string[];
  signal?: AbortSignal;
  /** Initial values used by `reset` when the state API has no reset hook. */
  initialValues?: Record<string, unknown>;
  /** Event values exposed as `$value` and `$event`. */
  value?: unknown;
  event?: Record<string, unknown>;
  /** Read-only mode rejects all actions with `W_LOGIC_WRITE_IN_EXPR`. */
  readOnly?: boolean;
}

export interface ActionResult {
  status: "ok" | "failed";
  diagnostics: Diagnostic[];
  value?: unknown;
}

class ActionReporter {
  readonly local = new DiagnosticCollector();
  readonly external: DiagnosticSink | undefined;
  readonly key?: string;
  readonly attr?: string;

  constructor(sink: DiagnosticSink | undefined, key?: string, attr?: string) {
    this.external = sink;
    this.key = key;
    this.attr = attr;
  }

  report(code: DiagnosticCode, message: string, detail?: unknown): void {
    this.add(
      createDiagnostic(code, message, {
        key: this.key,
        attr: this.attr,
        detail,
      }),
    );
  }

  add(diagnostic: Diagnostic): void {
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
          report(code: DiagnosticCode, message: string, init?: DiagnosticInit): unknown;
        }).report(diagnostic.code, diagnostic.message, {
          key: diagnostic.key,
          attr: diagnostic.attr,
          detail: diagnostic.detail,
        });
      }
    } catch {
      // Host diagnostic callbacks must never break action execution.
    }
  }

  list(): Diagnostic[] {
    return this.local.list();
  }
}

function isActionStateApi(state: ActionState): state is ActionStateApi {
  if (state === null || typeof state !== "object") return false;
  const candidate = state as Partial<ActionStateApi>;
  return typeof candidate.get === "function" && typeof candidate.set === "function";
}

function stateHas(state: ActionState, key: string): boolean {
  if (isActionStateApi(state)) {
    if (typeof state.has === "function") return state.has(key);
    return state.get(key) !== undefined;
  }
  return hasOwn(state as Record<string, unknown>, key);
}

function stateGet(state: ActionState, key: string): unknown {
  if (isActionStateApi(state)) return state.get(key);
  const record = state as Record<string, unknown>;
  if (!hasOwn(record, key)) return undefined;
  return record[key];
}

function stateSet(state: ActionState, key: string, value: unknown): boolean | void {
  if (!isValidStateKey(key)) {
    throw new ExprRuntimeError(W_ACTION_FAILED, `Invalid state key "${key}"`);
  }
  if (isActionStateApi(state)) {
    const written = state.set(key, value);
    if (written === false) {
      throw new ExprRuntimeError(W_ACTION_FAILED, `State write to "${key}" was rejected`);
    }
    if (typeof state.has === "function" && !state.has(key)) {
      throw new ExprRuntimeError(W_ACTION_FAILED, `State write to "${key}" did not persist`);
    }
    return written;
  }
  const record = state as Record<string, unknown>;
  setOwn(record, key, value);
  return true;
}

function stateReset(
  state: ActionState,
  key: string,
  runtime: ActionRuntimeOptions,
): void {
  if (!isValidStateKey(key)) {
    throw new ExprRuntimeError(W_ACTION_FAILED, `Invalid state key "${key}"`);
  }
  if (isActionStateApi(state)) {
    if (typeof state.reset === "function") {
      state.reset(key);
      return;
    }
    if (typeof state.getInitial === "function") {
      state.set(key, state.getInitial(key));
      return;
    }
  }
  if (runtime.initialValues !== undefined && hasOwn(runtime.initialValues, key)) {
    stateSet(state, key, runtime.initialValues[key]);
    return;
  }
  stateSet(state, key, undefined);
}

function buildLocals(
  plan: ActionPlan,
  runtime: ActionRuntimeOptions,
): Record<string, unknown> {
  const locals: Record<string, unknown> = {};
  if (runtime.locals !== undefined) {
    for (const key of Object.keys(runtime.locals)) {
      const descriptor = Object.getOwnPropertyDescriptor(runtime.locals, key);
      if (descriptor !== undefined && "value" in descriptor) {
        setOwn(locals, key, descriptor.value);
      }
    }
  }
  const event = runtime.event ?? {};
  setOwn(locals, "$value", runtime.value);
  setOwn(locals, "$event", event);
  if (plan.valueParam !== undefined && plan.valueParam !== "$value") {
    setOwn(locals, plan.valueParam, runtime.value);
  }
  if (plan.eventParam !== undefined && plan.eventParam !== "$event") {
    setOwn(locals, plan.eventParam, event);
  }
  return locals;
}

function adaptActionFunctions(
  runtime: ActionRuntimeOptions,
  reporter: ActionReporter,
): Record<string, ExprCallable> | undefined {
  if (runtime.exprFunctions !== undefined) return runtime.exprFunctions;
  if (runtime.functions === undefined) return undefined;
  const adapted: Record<string, ExprCallable> = {};
  for (const name of Object.keys(runtime.functions)) {
    const fn = runtime.functions[name];
    if (typeof fn !== "function") continue;
    const wrapper: ExprCallable = (args, context: ExprCallContext) =>
      fn(args, {
        readOnly: true,
        key: runtime.key,
        attr: runtime.attr,
        runtime,
        report: (code, message, detail) => context.report(code, message, detail),
        getState: (key) => stateGet(runtime.state, key),
        setState: () => {
          throw new ExprRuntimeError(
            W_LOGIC_WRITE_IN_EXPR,
            "State writes are not allowed in expression mode",
          );
        },
      });
    setOwn(adapted, name, wrapper);
  }
  return adapted;
}

function evaluateActionExpr(
  ast: ExprAst,
  runtime: ActionRuntimeOptions,
  reporter: ActionReporter,
  locals: Record<string, unknown>,
  exprFunctions: Record<string, ExprCallable> | undefined,
): { value: unknown; ok: boolean } {
  const stateView: Record<string, unknown> = isActionStateApi(runtime.state)
    ? createReactiveState((key) => stateGet(runtime.state, key))
    : (runtime.state as Record<string, unknown>);
  const scope: Scope = {
    state: stateView,
    data: runtime.data,
    answer: runtime.answer ?? { done: true },
    props: runtime.props ?? {},
    functions: exprFunctions,
    locals,
    allowFunctions: runtime.allowFunctions,
    diagnostics: reporter,
    key: runtime.key,
  };
  const result = evaluateExpressionResult(ast, scope, {
    budget: runtime.budget,
    diagnostics: reporter,
    key: runtime.key,
    attr: runtime.attr,
    allowFunctions: runtime.allowFunctions,
  });
  return { value: result.value, ok: result.ok };
}

function copyPlainArgs(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (isForbiddenPropertyName(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    setOwn(copy, key, descriptor.value);
  }
  return copy;
}

interface NodeExecutionResult {
  ok: boolean;
  value?: unknown;
}

async function runActionNode(
  node: ActionNode,
  runtime: ActionRuntimeOptions,
  reporter: ActionReporter,
  plan: ActionPlan,
  exprFunctions: Record<string, ExprCallable> | undefined,
): Promise<NodeExecutionResult> {
  if (runtime.readOnly === true) {
    reporter.report(
      W_LOGIC_WRITE_IN_EXPR,
      "Actions are not allowed in read-only mode",
      { action: node.kind },
    );
    return { ok: false };
  }

  const locals = buildLocals(plan, runtime);

  try {
    switch (node.kind) {
      case "seq": {
        let ok = true;
        let value: unknown;
        for (const child of node.actions) {
          const result = await runActionNode(child, runtime, reporter, plan, exprFunctions);
          if (!result.ok) ok = false;
          value = result.value;
        }
        return { ok, value };
      }
      case "set": {
        const evaluated = evaluateActionExpr(
          node.value,
          runtime,
          reporter,
          locals,
          exprFunctions,
        );
        if (!evaluated.ok) return { ok: false };
        stateSet(runtime.state, node.path, evaluated.value);
        return { ok: true, value: evaluated.value };
      }
      case "toggle": {
        const current = stateGet(runtime.state, node.path);
        const next = !truthyValue(current);
        stateSet(runtime.state, node.path, next);
        return { ok: true, value: next };
      }
      case "inc": {
        let amount = 1;
        if (node.amount !== undefined) {
          const evaluated = evaluateActionExpr(
            node.amount,
            runtime,
            reporter,
            locals,
            exprFunctions,
          );
          if (!evaluated.ok) return { ok: false };
          if (typeof evaluated.value !== "number" || !Number.isFinite(evaluated.value)) {
            reporter.report(W_ACTION_FAILED, "inc() amount must be a finite number", {
              path: node.path,
            });
            return { ok: false };
          }
          amount = evaluated.value;
        }
        const current = stateGet(runtime.state, node.path);
        const base = current === undefined ? 0 : current;
        if (typeof base !== "number" || !Number.isFinite(base)) {
          reporter.report(W_ACTION_FAILED, "inc() target must be a finite number", {
            path: node.path,
          });
          return { ok: false };
        }
        const next = base + amount;
        if (!Number.isFinite(next)) {
          reporter.report(W_ACTION_FAILED, "inc() result is not finite", {
            path: node.path,
          });
          return { ok: false };
        }
        stateSet(runtime.state, node.path, next);
        return { ok: true, value: next };
      }
      case "reset": {
        stateReset(runtime.state, node.path, runtime);
        return { ok: true };
      }
      case "call": {
        let toolArgs: Record<string, unknown> = {};
        if (node.args !== undefined) {
          const evaluated = evaluateActionExpr(
            node.args,
            runtime,
            reporter,
            locals,
            exprFunctions,
          );
          if (!evaluated.ok) return { ok: false };
          const copied = copyPlainArgs(evaluated.value);
          if (copied === undefined) {
            reporter.report(W_ACTION_FAILED, "call() args must be a plain object", {
              toolId: node.toolId,
            });
            return { ok: false };
          }
          toolArgs = copied;
        }
        const tools = runtime.tools;
        const tool =
          tools !== undefined && hasOwn(tools, node.toolId)
            ? tools[node.toolId]
            : undefined;
        if (typeof tool !== "function") {
          reporter.report(W_UNKNOWN_TOOL, `Unknown tool "${node.toolId}"`, {
            toolId: node.toolId,
          });
          return { ok: false };
        }
        let result: unknown;
        try {
          result = await tool(toolArgs, { signal: runtime.signal });
        } catch (error) {
          const message = error instanceof Error ? error.message : "tool failed";
          reporter.report(
            W_ACTION_FAILED,
            `Tool "${node.toolId}" failed: ${message}`,
            { toolId: node.toolId },
          );
          return { ok: false };
        }
        if (node.intoKey !== undefined) {
          stateSet(runtime.state, node.intoKey, result);
        }
        return { ok: true, value: result };
      }
      case "emit": {
        const event: ActionEvent = { name: node.eventName, key: runtime.key };
        if (node.payload !== undefined) {
          const evaluated = evaluateActionExpr(
            node.payload,
            runtime,
            reporter,
            locals,
            exprFunctions,
          );
          if (!evaluated.ok) return { ok: false };
          event.payload = evaluated.value;
        }
        if (typeof runtime.onEvent === "function") {
          try {
            await runtime.onEvent(event);
          } catch (error) {
            const message = error instanceof Error ? error.message : "onEvent failed";
            reporter.report(W_ACTION_FAILED, `onEvent failed: ${message}`, {
              event: node.eventName,
            });
            return { ok: false };
          }
        }
        return { ok: true, value: event };
      }
      case "function": {
        const functions = runtime.functions;
        const fn =
          functions !== undefined && hasOwn(functions, node.name)
            ? functions[node.name]
            : undefined;
        if (typeof fn !== "function") {
          reporter.report(W_UNKNOWN_ACTION, `Unknown action "${node.name}"`, {
            action: node.name,
          });
          return { ok: false };
        }
        const args: unknown[] = [];
        for (const argAst of node.args) {
          const evaluated = evaluateActionExpr(
            argAst,
            runtime,
            reporter,
            locals,
            exprFunctions,
          );
          if (!evaluated.ok) return { ok: false };
          args.push(evaluated.value);
        }
        const context: ActionFunctionContext = {
          // The read-only guard above already rejected read-only execution.
          readOnly: false,
          key: runtime.key,
          attr: runtime.attr,
          runtime,
          report: (code, message, detail) => reporter.report(code, message, detail),
          getState: (key) => stateGet(runtime.state, key),
          setState: (key, value) => stateSet(runtime.state, key, value),
        };
        try {
          const result = await fn(args, context);
          return { ok: true, value: result };
        } catch (error) {
          if (error instanceof ExprRuntimeError) {
            reporter.report(error.code, error.message, error.detail);
            return { ok: false };
          }
          const message = error instanceof Error ? error.message : "action failed";
          reporter.report(W_ACTION_FAILED, `Action "${node.name}" failed: ${message}`, {
            action: node.name,
          });
          return { ok: false };
        }
      }
    }
  } catch (error) {
    if (error instanceof ExprRuntimeError) {
      reporter.report(error.code, error.message, error.detail);
      return { ok: false };
    }
    const message = error instanceof Error ? error.message : "Action failed";
    reporter.report(W_ACTION_FAILED, message);
    return { ok: false };
  }
}

function truthyValue(value: unknown): boolean {
  if (value === false || value === null || value === undefined) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  return true;
}

/** Execute a parsed action plan. Never throws. */
export async function executeAction(
  plan: ActionPlan,
  runtime: ActionRuntimeOptions,
): Promise<ActionResult> {
  const reporter = new ActionReporter(
    runtime.diagnostics,
    runtime.key,
    runtime.attr,
  );
  const exprFunctions = adaptActionFunctions(runtime, reporter);
  const result = await runActionNode(plan.ast, runtime, reporter, plan, exprFunctions);
  return {
    status: result.ok ? "ok" : "failed",
    diagnostics: reporter.list(),
    ...(result.value !== undefined ? { value: result.value } : {}),
  };
}

/** Parse and execute an action source string. Never throws. */
export async function executeActionSource(
  source: string,
  runtime: ActionRuntimeOptions,
  options: ActionParseOptions = {},
): Promise<ActionResult> {
  const parsed = parseAction(source, {
    ...options,
    key: options.key ?? runtime.key,
    attr: options.attr ?? runtime.attr,
  });
  if (!parsed.ok || parsed.plan === undefined) {
    return {
      status: "failed",
      diagnostics: parsed.diagnostics,
    };
  }
  return executeAction(parsed.plan, runtime);
}

/** Reusable executor bound to one runtime; useful for dispatchers. */
export class ActionExecutor {
  constructor(private readonly runtime: ActionRuntimeOptions) {}

  execute(plan: ActionPlan): Promise<ActionResult> {
    return executeAction(plan, this.runtime);
  }

  executeSource(source: string, options: ActionParseOptions = {}): Promise<ActionResult> {
    return executeActionSource(source, this.runtime, options);
  }
}

/**
 * Initialize a bound cell on first mount without overriding an existing cell
 * (SPEC §3.5 `bind` shorthand). Returns true when the initial value was written.
 */
export function initializeBoundCell(
  state: ActionState,
  path: string,
  initial: unknown,
): boolean {
  if (!isValidStateKey(path)) return false;
  if (initial === undefined) return false;
  if (stateHas(state, path)) return false;
  try {
    stateSet(state, path, initial);
    return stateHas(state, path);
  } catch {
    return false;
  }
}
