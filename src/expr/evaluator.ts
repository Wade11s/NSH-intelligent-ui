/**
 * IU-Expr evaluator (SPEC §3.4).
 *
 * AST interpretation only: no `eval`, no dynamic functions, no host globals.
 * Reads from `state` go through ordinary property access so a reactive
 * state object (getters or a Proxy) records NSH `computed` dependencies.
 */

import {
  type BinaryNode,
  type CallNode,
  type ConditionalNode,
  type ExprAst,
  type ExprNode,
  getAstStats,
  type IdentifierNode,
  type LogicalNode,
  type MemberNode,
  type UnaryNode,
} from "./ast";
import {
  BUILTIN_MAX_DEPTH,
  BUILTIN_MAX_ELEMENTS,
  BUILTIN_MAX_OUTPUT_LENGTH,
  callBuiltinFunction,
  isBuiltinAllowed,
  isBuiltinFunctionName,
  isPlainObject,
  normalizeAllowFunctions,
  truthy,
} from "./builtins";
import {
  createDiagnostic,
  DIAGNOSTIC_CODES,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticInit,
  DiagnosticCollector,
  E_EXPR_BUDGET,
  W_EXPR_EVAL,
} from "../protocol/diagnostics";
import {
  DEFAULT_EXPR_BUDGET,
  type ExprBudget,
  type ExprBudgetOptions,
  parseExpression,
  resolveExprBudget,
} from "./parser";
import { isForbiddenIdentifier, isForbiddenPropertyName } from "./security";

export interface ExprAnswerState {
  done: boolean;
  error?: string;
}

export type DiagnosticSink =
  | DiagnosticCollector
  | { add(diagnostic: Diagnostic): unknown }
  | { report(code: DiagnosticCode, message: string, init?: DiagnosticInit): unknown }
  | ((diagnostic: Diagnostic) => void);

export interface ExprCallContext {
  readonly scope: Scope;
  /** Always true: IU-Expr is read-only (SPEC §3.4). */
  readonly readOnly: true;
  readonly key?: string;
  readonly attr?: string;
  readonly budget: ExprBudget;
  readonly stepsUsed: number;
  /** Shared mutable step counter backing this evaluation's `steps`. */
  readonly sharedSteps?: { steps: number };
  report(code: DiagnosticCode, message: string, detail?: unknown): void;
  spendSteps(count?: number): void;
}

export type ExprCallable = (args: readonly unknown[], context: ExprCallContext) => unknown;

export interface Scope {
  /** Reactive answer state object (getters or Proxy). */
  state: Record<string, unknown>;
  /** Current node's data slot value. */
  data: unknown;
  /** Answer status object. */
  answer: ExprAnswerState;
  /** Read-only literal props of the node. */
  props?: Record<string, unknown>;
  /** Logic functions callable from expressions (run read-only). */
  functions?: Record<string, ExprCallable>;
  /** Optional local bindings (action parameters, logic locals). */
  locals?: Record<string, unknown>;
  /** Optional host-narrowed allowlist of builtin function names. */
  allowFunctions?: readonly string[];
  /** Optional diagnostic sink used when options do not supply one. */
  diagnostics?: DiagnosticSink;
  key?: string;
}

export interface ExprEvalOptions extends ExprBudgetOptions {
  budget?: ExprBudgetOptions;
  diagnostics?: DiagnosticSink;
  key?: string;
  attr?: string;
  allowFunctions?: readonly string[];
  /** When true, diagnostics are not forwarded to any sink (default false). */
  silent?: boolean;
  /**
   * Optional shared step counter for nested evaluation (e.g. IU-Logic calling
   * IU-Expr while inner logic calls also advance the same counter). Steps read
   * and write `sharedSteps.steps` directly; omitted creates an isolated counter.
   */
  sharedSteps?: { steps: number };
}

export interface ExprEvalResult {
  value: unknown;
  ok: boolean;
  diagnostics: Diagnostic[];
  steps: number;
  error?: { code: DiagnosticCode; message: string };
}

/** Runtime error carrying a normative diagnostic code for host/logic calls. */
export class ExprRuntimeError extends Error {
  readonly code: DiagnosticCode;
  readonly detail?: unknown;

  constructor(code: DiagnosticCode, message: string, detail?: unknown) {
    super(message);
    this.name = "ExprRuntimeError";
    this.code = code;
    this.detail = detail;
  }
}

/** Internal budget exception; caught at the evaluation boundary. */
export class ExprBudgetError extends Error {
  readonly detail?: unknown;

  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "ExprBudgetError";
    this.detail = detail;
  }
}

const KNOWN_DIAGNOSTIC_CODES = new Set<string>(DIAGNOSTIC_CODES);

function isDiagnosticCode(value: unknown): value is DiagnosticCode {
  return typeof value === "string" && KNOWN_DIAGNOSTIC_CODES.has(value);
}

class Reporter {
  readonly local = new DiagnosticCollector();
  readonly external: DiagnosticSink | undefined;
  readonly key?: string;
  readonly attr?: string;
  failed = false;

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
    // Any diagnostic means the expression degraded (undefined fallback).
    this.failed = true;
    this.forward(diagnostic);
  }

  private forward(diagnostic: Diagnostic): void {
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
      // Host diagnostic callbacks must never break evaluation.
    }
  }

  list(): Diagnostic[] {
    return this.local.list();
  }
}

interface EvalState {
  scope: Scope;
  budget: ExprBudget;
  reporter: Reporter;
  stepCounter: { steps: number };
  steps: number;
  depth: number;
  allowFunctions: ReadonlySet<string> | null;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function checkValue(value: unknown, state: EvalState): unknown {
  if (typeof value === "function") {
    state.reporter.report(W_EXPR_EVAL, "Functions cannot be used as values");
    return undefined;
  }
  if (typeof value === "symbol" || typeof value === "bigint") {
    state.reporter.report(W_EXPR_EVAL, "Unsupported value type in expression");
    return undefined;
  }
  if (value !== null && typeof value === "object") {
    if (value === state.scope.state) return value;
    if (Array.isArray(value) || isPlainObject(value)) return value;
    state.reporter.report(W_EXPR_EVAL, "Unsupported object value in expression");
    return undefined;
  }
  return value;
}

function readStateValue(state: EvalState, key: string): unknown {
  if (isForbiddenPropertyName(key)) {
    state.reporter.report(W_EXPR_EVAL, `Forbidden state property "${key}"`);
    return undefined;
  }
  const container = state.scope.state;
  if (container === null || container === undefined) return undefined;
  try {
    const value = container[key];
    return checkValue(value, state);
  } catch {
    state.reporter.report(W_EXPR_EVAL, `Reading state["${key}"] failed`);
    return undefined;
  }
}

function readOwnDataProperty(
  container: object,
  key: string,
  state: EvalState,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    state.reporter.report(
      W_EXPR_EVAL,
      `Accessor property "${key}" cannot be read in an expression`,
    );
    return undefined;
  }
  return checkValue(descriptor.value, state);
}

function evaluateIdentifier(node: IdentifierNode, state: EvalState): unknown {
  const name = node.name;
  const locals = state.scope.locals;
  if (locals !== undefined && hasOwn(locals, name)) {
    const descriptor = Object.getOwnPropertyDescriptor(locals, name);
    if (descriptor !== undefined && "value" in descriptor) {
      return checkValue(descriptor.value, state);
    }
  }
  if (name === "state") return state.scope.state;
  if (name === "data") return checkValue(state.scope.data, state);
  if (name === "answer") return checkValue(state.scope.answer, state);
  if (name === "props") {
    const props = state.scope.props ?? {};
    return checkValue(props, state);
  }
  if (name === "Math") {
    state.reporter.report(W_EXPR_EVAL, "Math methods must be called directly");
    return undefined;
  }
  if (isForbiddenIdentifier(name)) {
    state.reporter.report(W_EXPR_EVAL, `Forbidden identifier "${name}"`);
    return undefined;
  }
  state.reporter.report(W_EXPR_EVAL, `Unknown identifier "${name}"`);
  return undefined;
}

function evaluateMember(node: MemberNode, state: EvalState): unknown {
  const container = evaluateNode(node.object, state);
  if (container === null || container === undefined) {
    if (node.optional) return undefined;
    return undefined;
  }

  let key: string;
  if (node.computed) {
    const raw = evaluateNode(node.property as ExprNode, state);
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw === "string") {
      key = raw;
    } else if (typeof raw === "number" && Number.isFinite(raw)) {
      key = String(raw);
    } else {
      state.reporter.report(W_EXPR_EVAL, "Computed property must be a string or number");
      return undefined;
    }
  } else {
    key = node.property as string;
  }

  if (isForbiddenPropertyName(key)) {
    state.reporter.report(W_EXPR_EVAL, `Forbidden property "${key}"`);
    return undefined;
  }

  if (container === state.scope.state) {
    return readStateValue(state, key);
  }

  if (typeof container === "string") {
    if (key === "length") return container.length;
    if (/^(0|[1-9][0-9]*)$/.test(key)) {
      const index = Number(key);
      if (index < container.length) return container.charAt(index);
    }
    return undefined;
  }

  if (Array.isArray(container)) {
    if (key === "length") return container.length;
    if (/^(0|[1-9][0-9]*)$/.test(key)) {
      const index = Number(key);
      if (index < container.length) return readOwnDataProperty(container, key, state);
    }
    return undefined;
  }

  if (isPlainObject(container)) {
    return readOwnDataProperty(container, key, state);
  }

  return undefined;
}

function numericBinary(
  operator: string,
  left: unknown,
  right: unknown,
  state: EvalState,
): number | undefined {
  if (left === undefined || right === undefined) return undefined;
  if (typeof left !== "number" || typeof right !== "number") {
    state.reporter.report(W_EXPR_EVAL, `Operator "${operator}" expects numbers`);
    return undefined;
  }
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    state.reporter.report(W_EXPR_EVAL, `Operator "${operator}" received a non-finite number`);
    return undefined;
  }
  let result: number;
  switch (operator) {
    case "+":
      result = left + right;
      break;
    case "-":
      result = left - right;
      break;
    case "*":
      result = left * right;
      break;
    case "/":
      result = left / right;
      break;
    case "%":
      result = left % right;
      break;
    default:
      result = Number.NaN;
      break;
  }
  if (!Number.isFinite(result)) {
    state.reporter.report(
      W_EXPR_EVAL,
      `Numeric result is not finite (${operator} on ${left}, ${right})`,
    );
    return undefined;
  }
  return result === 0 ? 0 : result;
}

function evaluateBinary(node: BinaryNode, state: EvalState): unknown {
  const left = evaluateNode(node.left, state);
  const right = evaluateNode(node.right, state);
  const operator = node.operator;

  if (operator === "+") {
    if (left === undefined || right === undefined) return undefined;
    if (typeof left === "string" || typeof right === "string") {
      const leftString = stringifyForConcat(left, state);
      const rightString = stringifyForConcat(right, state);
      if (leftString === undefined || rightString === undefined) return undefined;
      const combined = leftString + rightString;
      if (combined.length > BUILTIN_MAX_OUTPUT_LENGTH) {
        state.reporter.report(
          W_EXPR_EVAL,
          `String result exceeds ${BUILTIN_MAX_OUTPUT_LENGTH} characters`,
        );
        return undefined;
      }
      return combined;
    }
    return numericBinary("+", left, right, state);
  }

  if (operator === "-" || operator === "*" || operator === "/" || operator === "%") {
    return numericBinary(operator, left, right, state);
  }

  if (operator === "===") return left === right;
  if (operator === "!==") return left !== right;
  if (operator === "==") {
    if (typeof left !== typeof right) return false;
    return left === right;
  }
  if (operator === "!=") {
    if (typeof left !== typeof right) return true;
    return left !== right;
  }

  // Relational comparisons use strict same-type semantics.
  if (operator === "<" || operator === "<=" || operator === ">" || operator === ">=") {
    let comparable = false;
    let ordering = 0;
    if (typeof left === "number" && typeof right === "number") {
      if (!Number.isNaN(left) && !Number.isNaN(right)) {
        comparable = true;
        ordering = left < right ? -1 : left > right ? 1 : 0;
      }
    } else if (typeof left === "string" && typeof right === "string") {
      comparable = true;
      ordering = left < right ? -1 : left > right ? 1 : 0;
    }
    if (!comparable) return false;
    if (operator === "<") return ordering < 0;
    if (operator === "<=") return ordering <= 0;
    if (operator === ">") return ordering > 0;
    return ordering >= 0;
  }

  state.reporter.report(W_EXPR_EVAL, `Unsupported operator "${operator}"`);
  return undefined;
}

function spendEvalSteps(state: EvalState, count = 1): void {
  state.steps += count;
  if (state.steps > state.budget.maxSteps) {
    throw new ExprBudgetError(
      `Evaluation exceeded step budget ${state.budget.maxSteps}`,
      { limit: state.budget.maxSteps, steps: state.steps },
    );
  }
}

function stringifyForConcat(
  value: unknown,
  state: EvalState,
  seen: Set<object> = new Set<object>(),
  depth = 0,
): string | undefined {
  if (depth > BUILTIN_MAX_DEPTH) {
    state.reporter.report(W_EXPR_EVAL, "Value is nested too deeply to concatenate");
    return undefined;
  }
  if (typeof value === "string") {
    if (value.length > BUILTIN_MAX_OUTPUT_LENGTH) {
      state.reporter.report(
        W_EXPR_EVAL,
        `String exceeds ${BUILTIN_MAX_OUTPUT_LENGTH} characters`,
      );
      return undefined;
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      state.reporter.report(W_EXPR_EVAL, "Cannot concatenate a non-finite number");
      return undefined;
    }
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      state.reporter.report(W_EXPR_EVAL, "Cyclic value cannot be concatenated");
      return undefined;
    }
    seen.add(value);
    const parts: string[] = [];
    let length = 0;
    const limit = Math.min(value.length, BUILTIN_MAX_ELEMENTS + 1);
    for (let i = 0; i < limit; i++) {
      if (i >= BUILTIN_MAX_ELEMENTS) {
        state.reporter.report(
          W_EXPR_EVAL,
          `Array exceeds the ${BUILTIN_MAX_ELEMENTS}-element limit`,
        );
        seen.delete(value);
        return undefined;
      }
      spendEvalSteps(state, 1);
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (descriptor !== undefined && !("value" in descriptor)) {
        state.reporter.report(
          W_EXPR_EVAL,
          `Accessor property "${String(i)}" cannot be read in an expression`,
        );
        seen.delete(value);
        return undefined;
      }
      const item = descriptor !== undefined ? descriptor.value : undefined;
      let rendered: string;
      if (item === null || item === undefined) {
        rendered = "";
      } else {
        const next = stringifyForConcat(item, state, seen, depth + 1);
        if (next === undefined) {
          seen.delete(value);
          return undefined;
        }
        rendered = next;
      }
      if (i > 0) length += 1;
      length += rendered.length;
      if (length > BUILTIN_MAX_OUTPUT_LENGTH) {
        state.reporter.report(
          W_EXPR_EVAL,
          `String output exceeds ${BUILTIN_MAX_OUTPUT_LENGTH} characters`,
        );
        seen.delete(value);
        return undefined;
      }
      parts.push(rendered);
    }
    seen.delete(value);
    return parts.join(",");
  }
  state.reporter.report(W_EXPR_EVAL, "Cannot concatenate this value");
  return undefined;
}

function evaluateLogical(node: LogicalNode, state: EvalState): unknown {
  const left = evaluateNode(node.left, state);
  if (node.operator === "&&") {
    return truthy(left) ? evaluateNode(node.right, state) : left;
  }
  return truthy(left) ? left : evaluateNode(node.right, state);
}

function evaluateUnary(node: UnaryNode, state: EvalState): unknown {
  const argument = evaluateNode(node.argument, state);
  if (node.operator === "!") return !truthy(argument);
  if (argument === undefined) return undefined;
  if (typeof argument !== "number" || !Number.isFinite(argument)) {
    state.reporter.report(W_EXPR_EVAL, "Unary \"-\" expects a finite number");
    return undefined;
  }
  return argument === 0 ? 0 : -argument;
}

function evaluateConditional(node: ConditionalNode, state: EvalState): unknown {
  const test = evaluateNode(node.test, state);
  return truthy(test)
    ? evaluateNode(node.consequent, state)
    : evaluateNode(node.alternate, state);
}

function evaluateCall(node: CallNode, state: EvalState): unknown {
  const callee = node.callee;
  let builtinName: string | undefined;
  let identifierName: string | undefined;

  if (callee.kind === "identifier") {
    identifierName = callee.name;
    if (isForbiddenIdentifier(identifierName)) {
      state.reporter.report(W_EXPR_EVAL, `Forbidden function "${identifierName}"`);
      return undefined;
    }
  } else if (
    callee.kind === "member" &&
    !callee.computed &&
    typeof callee.property === "string" &&
    callee.object.kind === "identifier" &&
    callee.object.name === "Math"
  ) {
    builtinName = `Math.${callee.property}`;
  } else {
    state.reporter.report(W_EXPR_EVAL, "Unsupported call target");
    return undefined;
  }

  if (builtinName === undefined && identifierName !== undefined) {
    if (isBuiltinFunctionName(identifierName)) {
      builtinName = identifierName;
    }
  }

  if (builtinName !== undefined) {
    if (!isBuiltinAllowed(builtinName, state.allowFunctions)) {
      state.reporter.report(W_EXPR_EVAL, `Function "${builtinName}" is not allowed`);
      return undefined;
    }
    const args: unknown[] = [];
    for (const argNode of node.arguments) {
      args.push(evaluateNode(argNode, state));
    }
    const builtinLimits = {
      spendSteps: (count = 1) => {
        const amount =
          typeof count === "number" && Number.isFinite(count) ? Math.floor(count) : 1;
        spendEvalSteps(state, amount > 0 ? amount : 0);
      },
      maxOutputLength: BUILTIN_MAX_OUTPUT_LENGTH,
      maxElements: BUILTIN_MAX_ELEMENTS,
      maxDepth: BUILTIN_MAX_DEPTH,
    };
    return checkValue(
      callBuiltinFunction(
        builtinName,
        args,
        (message, detail) => {
          state.reporter.report(W_EXPR_EVAL, message, detail);
        },
        builtinLimits,
      ),
      state,
    );
  }

  const functions = state.scope.functions;
  const callable =
    identifierName !== undefined &&
    functions !== undefined &&
    hasOwn(functions, identifierName)
      ? functions[identifierName]
      : undefined;
  if (typeof callable !== "function") {
    state.reporter.report(
      W_EXPR_EVAL,
      `Unknown function "${identifierName ?? "<expression>"}"`,
    );
    return undefined;
  }

  const args: unknown[] = [];
  for (const argNode of node.arguments) {
    args.push(evaluateNode(argNode, state));
  }

  const context: ExprCallContext = {
    scope: state.scope,
    readOnly: true,
    key: state.reporter.key,
    attr: state.reporter.attr,
    budget: state.budget,
    stepsUsed: state.steps,
    sharedSteps: state.stepCounter,
    report: (code, message, detail) => state.reporter.report(code, message, detail),
    spendSteps: (count = 1) => {
      const amount = typeof count === "number" && Number.isFinite(count) ? Math.floor(count) : 1;
      state.steps += amount > 0 ? amount : 0;
      if (state.steps > state.budget.maxSteps) {
        throw new ExprBudgetError(
          `Evaluation exceeded step budget ${state.budget.maxSteps}`,
          { limit: state.budget.maxSteps, steps: state.steps },
        );
      }
    },
  };

  try {
    const result = callable(args, context);
    return checkValue(result, state);
  } catch (error) {
    if (error instanceof ExprBudgetError) throw error;
    if (error instanceof ExprRuntimeError) {
      state.reporter.report(error.code, error.message, error.detail);
      return undefined;
    }
    if (error instanceof Error) {
      const candidate = (error as { code?: unknown }).code;
      if (isDiagnosticCode(candidate)) {
        state.reporter.report(candidate, error.message);
        return undefined;
      }
      state.reporter.report(W_EXPR_EVAL, `Function "${identifierName}" failed: ${error.message}`);
      return undefined;
    }
    state.reporter.report(W_EXPR_EVAL, `Function "${identifierName}" failed`);
    return undefined;
  }
}

function evaluateNode(node: ExprNode, state: EvalState): unknown {
  state.steps += 1;
  if (state.steps > state.budget.maxSteps) {
    throw new ExprBudgetError(
      `Evaluation exceeded step budget ${state.budget.maxSteps}`,
      { limit: state.budget.maxSteps, steps: state.steps },
    );
  }
  state.depth += 1;
  if (state.depth > state.budget.maxDepth) {
    state.depth -= 1;
    throw new ExprBudgetError(
      `Evaluation exceeded depth budget ${state.budget.maxDepth}`,
      { limit: state.budget.maxDepth, depth: state.depth + 1 },
    );
  }
  try {
    switch (node.kind) {
      case "literal":
        return node.value;
      case "identifier":
        return evaluateIdentifier(node, state);
      case "array": {
        const result: unknown[] = [];
        for (const element of node.elements) {
          result.push(evaluateNode(element, state));
        }
        return result;
      }
      case "object": {
        const result: Record<string, unknown> = {};
        for (const prop of node.properties) {
          if (isForbiddenPropertyName(prop.key)) {
            state.reporter.report(W_EXPR_EVAL, `Forbidden property "${prop.key}"`);
            return undefined;
          }
          const value = evaluateNode(prop.value, state);
          Object.defineProperty(result, prop.key, {
            value,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
        return result;
      }
      case "unary":
        return evaluateUnary(node, state);
      case "binary":
        return evaluateBinary(node, state);
      case "logical":
        return evaluateLogical(node, state);
      case "conditional":
        return evaluateConditional(node, state);
      case "member":
        return evaluateMember(node, state);
      case "call":
        return evaluateCall(node, state);
    }
  } finally {
    state.depth -= 1;
  }
}

function resolveBudget(options: ExprEvalOptions): ExprBudget {
  const merged: ExprBudgetOptions = {
    ...(options.budget ?? {}),
  };
  if (options.maxNodes !== undefined) merged.maxNodes = options.maxNodes;
  if (options.maxDepth !== undefined) merged.maxDepth = options.maxDepth;
  if (options.maxSteps !== undefined) merged.maxSteps = options.maxSteps;
  if (options.maxSourceLength !== undefined) merged.maxSourceLength = options.maxSourceLength;
  return resolveExprBudget(Object.keys(merged).length > 0 ? merged : undefined);
}

function resolveSink(scope: Scope, options: ExprEvalOptions): DiagnosticSink | undefined {
  if (options.silent) return undefined;
  return options.diagnostics ?? scope.diagnostics;
}

/**
 * Evaluate a compiled AST against `scope`. Never throws: parse/eval/budget
 * failures degrade to `undefined` and report diagnostics.
 */
export function evaluateExpressionResult(
  ast: ExprAst,
  scope: Scope,
  options: ExprEvalOptions = {},
): ExprEvalResult {
  const budget = resolveBudget(options);
  const reporter = new Reporter(
    resolveSink(scope, options),
    options.key ?? scope.key,
    options.attr,
  );

  const stats = getAstStats(ast);
  if (stats.nodes > budget.maxNodes) {
    const message = `Expression has ${stats.nodes} AST nodes, exceeding budget ${budget.maxNodes}`;
    reporter.report(E_EXPR_BUDGET, message, {
      nodes: stats.nodes,
      limit: budget.maxNodes,
    });
    return {
      value: undefined,
      ok: false,
      diagnostics: reporter.list(),
      steps: 0,
      error: { code: E_EXPR_BUDGET, message },
    };
  }
  if (stats.depth > budget.maxDepth) {
    const message = `Expression depth ${stats.depth} exceeds budget ${budget.maxDepth}`;
    reporter.report(E_EXPR_BUDGET, message, {
      depth: stats.depth,
      limit: budget.maxDepth,
    });
    return {
      value: undefined,
      ok: false,
      diagnostics: reporter.list(),
      steps: 0,
      error: { code: E_EXPR_BUDGET, message },
    };
  }

  const allowList = normalizeAllowFunctions(
    options.allowFunctions ?? scope.allowFunctions,
  );
  const stepCounter = options.sharedSteps ?? { steps: 0 };
  const state: EvalState = {
    scope,
    budget,
    reporter,
    stepCounter,
    get steps(): number {
      return stepCounter.steps;
    },
    set steps(value: number) {
      stepCounter.steps = value;
    },
    depth: 0,
    allowFunctions: allowList,
  };

  let value: unknown = undefined;
  let error: { code: DiagnosticCode; message: string } | undefined;
  try {
    value = checkValue(evaluateNode(ast, state), state);
  } catch (caught) {
    if (caught instanceof ExprBudgetError) {
      reporter.report(E_EXPR_BUDGET, caught.message, caught.detail);
      error = { code: E_EXPR_BUDGET, message: caught.message };
      value = undefined;
    } else {
      const message = caught instanceof Error ? caught.message : "Expression evaluation failed";
      reporter.report(W_EXPR_EVAL, message);
      error = { code: W_EXPR_EVAL, message };
      value = undefined;
    }
  }

  const diagnostics = reporter.list();
  if (error === undefined && diagnostics.length > 0) {
    const first = diagnostics[0];
    error = { code: first.code, message: first.message };
  }

  return {
    value: reporter.failed ? undefined : value,
    ok: !reporter.failed,
    diagnostics,
    steps: state.steps,
    error,
  };
}

/** Evaluate a compiled AST and return only the value (diagnostics via sink). */
export function evaluateExpression(
  ast: ExprAst,
  scope: Scope,
  options: ExprEvalOptions = {},
): unknown {
  return evaluateExpressionResult(ast, scope, options).value;
}

/** Parse and evaluate a source string. Never throws. */
export function evaluateSource(
  source: string,
  scope: Scope,
  options: ExprEvalOptions = {},
): ExprEvalResult {
  const parsed = parseExpression(source, {
    budget: resolveBudget(options),
    key: options.key ?? scope.key,
    attr: options.attr,
  });
  if (!parsed.ok || parsed.ast === undefined) {
    const diagnostics = parsed.diagnostics.slice();
    const sink = resolveSink(scope, options);
    if (sink !== undefined) {
      for (const diagnostic of diagnostics) {
        try {
          if (typeof sink === "function") sink(diagnostic);
          else if (typeof (sink as { add?: unknown }).add === "function") {
            (sink as { add(d: Diagnostic): unknown }).add(diagnostic);
          } else if (typeof (sink as { report?: unknown }).report === "function") {
            (sink as {
              report(code: DiagnosticCode, message: string, init?: DiagnosticInit): unknown;
            }).report(diagnostic.code, diagnostic.message, {
              key: diagnostic.key,
              attr: diagnostic.attr,
              detail: diagnostic.detail,
            });
          }
        } catch {
          // ignore sink failures
        }
      }
    }
    return {
      value: undefined,
      ok: false,
      diagnostics,
      steps: 0,
      error: {
        code: diagnostics[0]?.code ?? W_EXPR_EVAL,
        message: parsed.error ?? "Expression parse failed",
      },
    };
  }
  return evaluateExpressionResult(parsed.ast, scope, options);
}

/**
 * Build a reactive state view over a cell reader. Reading `state.x` inside an
 * NSH `computed` calls `read("x")`, which creates the dependency through the
 * underlying signal. Writes are not exposed.
 */
export function createReactiveState(
  read: (key: string) => unknown,
  keys?: () => readonly string[],
): Record<string, unknown> {
  const target = Object.create(null) as Record<string, unknown>;
  return new Proxy(target, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (isForbiddenPropertyName(property)) return undefined;
      return read(property);
    },
    has(_target, property) {
      if (typeof property !== "string") return false;
      if (isForbiddenPropertyName(property)) return false;
      if (keys !== undefined) {
        const list = keys();
        return list.indexOf(property) >= 0;
      }
      return true;
    },
    ownKeys() {
      if (keys === undefined) return [];
      return keys().slice();
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property !== "string") return undefined;
      if (isForbiddenPropertyName(property)) return undefined;
      if (keys !== undefined && keys().indexOf(property) < 0) return undefined;
      return {
        value: read(property),
        enumerable: true,
        configurable: true,
        writable: false,
      };
    },
    set() {
      return false;
    },
    deleteProperty() {
      return false;
    },
  });
}

export { DEFAULT_EXPR_BUDGET };
export type { ExprBudget, ExprBudgetOptions };
