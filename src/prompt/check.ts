/**
 * Pure static `checkAnswer` validator for IUI answers (SPEC §7.4).
 *
 * Reuses StreamLexer/Expr/Action and the IU-Logic compiler without executing
 * anything: no tools are called, no actions run, no state is written, and
 * logic functions are never invoked. Canvas draw references, read-only
 * violations, unknown logic calls and color tokens are validated by
 * inspecting the compiled logic AST.
 */

import {
  createDiagnostic,
  type Diagnostic,
  DiagnosticCollector,
  E_LOGIC_PARSE,
  W_CANVAS_INVALID,
  W_INVALID_ACTION,
  W_LOGIC_WRITE_IN_EXPR,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_TOOL,
} from "../protocol/diagnostics";
import {
  type ComponentSpec,
  type EventSpec,
} from "../protocol/component-spec";
import { createRegistry, type ComponentRegistry } from "../protocol/registry";
import {
  type NodePlan,
  type SpecInput,
  StreamLexer,
} from "../stream/stream-lexer";
import {
  type ActionNode,
  type ActionPlan,
} from "../expr/action";
import type { ExprAst } from "../expr/ast";
import { BUILTIN_FUNCTION_NAMES } from "../expr/builtins";
import { type ExprBudgetOptions, parseExpression } from "../expr/parser";
import { MATH_METHOD_NAMES, isValidStateKey } from "../expr/security";
import {
  isValidCanvasColorValue,
  isValidCanvasRadius,
  isValidCanvasStrokeWidth,
} from "../logic/canvas-rules";
import type { LogicBudgetOptions } from "../logic/budget";
import {
  type LogicActionNode,
  type LogicBlock,
  type LogicFunctionDecl,
  type LogicIfStatement,
  type LogicStatement,
  isLogicCanvasCommandName,
} from "../logic/ast";
import { extractLogicFences } from "../logic/fences";
import { LogicRuntime } from "../logic/registry";
import { builtinSpecs } from "./builtin-specs";

export interface CheckAnswerBudget {
  /** Expression parser budget forwarded to StreamLexer. */
  expr?: ExprBudgetOptions;
  /** Logic compile budgets forwarded to the logic registry. */
  logic?: LogicBudgetOptions;
  /** Maximum diagnostics kept (default 100). */
  maxDiagnostics?: number;
}

export type CheckAnswerTools =
  | Record<string, unknown>
  | readonly (string | { name?: string })[];

export interface CheckAnswerOptions {
  /** Component specs to validate against (defaults to `builtinSpecs()`). */
  specs?: SpecInput;
  /** Full registry override; takes precedence over `specs`. */
  registry?: ComponentRegistry;
  /** Host tool names (or metadata); when provided, `source`/`call` names are checked. */
  tools?: CheckAnswerTools;
  /** Initial state snapshot; accepted for API parity and never mutated. */
  initial?: Record<string, unknown>;
  /** Allow inline `{expr}` interpolation (default true). */
  allowInlineExpressions?: boolean;
  /** Validate `logic` blocks and Canvas draw functions (default true). */
  allowLogic?: boolean;
  /** Maximum answer characters (default 100,000). */
  maxAnswerChars?: number;
  /** Maximum component tags/nodes (default 500). */
  maxNodes?: number;
  budget?: CheckAnswerBudget;
}

export interface CheckAnswerStats {
  chars: number;
  tags: number;
  nodes: number;
  plans: number;
  logicBlocks: number;
  logicFunctions: number;
  logicFunctionNames: string[];
  diagnostics: {
    /** All diagnostics emitted, including ones hidden by the cap. */
    total: number;
    /** Diagnostics present in `result.diagnostics` (capped). */
    retained: number;
    /** Unique diagnostics suppressed by the cap. */
    suppressed: number;
    /** All emitted error/warning/info diagnostics (uncapped). */
    error: number;
    warning: number;
    info: number;
  };
  valid: boolean;
  truncated: boolean;
}

export interface CheckAnswerResult {
  plans: NodePlan[];
  diagnostics: Diagnostic[];
  stats: CheckAnswerStats;
}

const BUILTIN_FUNCTION_SET = new Set(BUILTIN_FUNCTION_NAMES);
const MATH_METHOD_SET = new Set(MATH_METHOD_NAMES);
const ACTION_NAME_SET = new Set([
  "set",
  "toggle",
  "inc",
  "reset",
  "seq",
  "call",
  "emit",
]);
const CANVAS_COMMAND_SET = new Set([
  "clear",
  "rect",
  "line",
  "circle",
  "path",
  "text",
]);

function normalizeMaxDiagnostics(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 100;
  const rounded = Math.floor(value);
  return rounded >= 1 ? rounded : 100;
}

function normalizeToolNames(
  tools: CheckAnswerTools | undefined,
): Set<string> | undefined {
  if (tools === undefined) return undefined;
  const names = new Set<string>();
  if (Array.isArray(tools)) {
    for (const item of tools) {
      if (typeof item === "string") {
        if (item.length > 0) names.add(item);
        continue;
      }
      if (item !== null && typeof item === "object") {
        const candidate = (item as { name?: unknown }).name;
        if (typeof candidate === "string" && candidate.length > 0) {
          names.add(candidate);
        }
      }
    }
    return names;
  }
  if (tools !== null && typeof tools === "object") {
    for (const key of Object.keys(tools as Record<string, unknown>)) {
      if (key.length > 0) names.add(key);
    }
  }
  return names;
}

function walkExprAst(node: ExprAst, visit: (node: ExprAst) => void): void {
  visit(node);
  switch (node.kind) {
    case "literal":
    case "identifier":
      return;
    case "array":
      for (const element of node.elements) walkExprAst(element, visit);
      return;
    case "object":
      for (const property of node.properties) {
        walkExprAst(property.value, visit);
      }
      return;
    case "unary":
      walkExprAst(node.argument, visit);
      return;
    case "binary":
    case "logical":
      walkExprAst(node.left, visit);
      walkExprAst(node.right, visit);
      return;
    case "conditional":
      walkExprAst(node.test, visit);
      walkExprAst(node.consequent, visit);
      walkExprAst(node.alternate, visit);
      return;
    case "member":
      walkExprAst(node.object, visit);
      if (node.computed && typeof node.property !== "string") {
        walkExprAst(node.property, visit);
      }
      return;
    case "call":
      walkExprAst(node.callee, visit);
      for (const arg of node.arguments) walkExprAst(arg, visit);
      return;
  }
}

function walkActionNode(
  node: ActionNode,
  visitExpr: (node: ExprAst) => void,
  visitAction?: (node: ActionNode) => void,
): void {
  if (visitAction !== undefined) visitAction(node);
  switch (node.kind) {
    case "set":
      visitExpr(node.value);
      return;
    case "toggle":
    case "reset":
      return;
    case "inc":
      if (node.amount !== undefined) visitExpr(node.amount);
      return;
    case "seq":
      for (const action of node.actions) {
        walkActionNode(action, visitExpr, visitAction);
      }
      return;
    case "call":
      if (node.args !== undefined) visitExpr(node.args);
      return;
    case "emit":
      if (node.payload !== undefined) visitExpr(node.payload);
      return;
    case "function":
      for (const arg of node.args) visitExpr(arg);
      return;
  }
}

function walkLogicIf(
  node: LogicIfStatement,
  visitExpr: (node: ExprAst) => void,
  visitAction: (node: ActionNode) => void,
  visitStatement?: (node: LogicStatement) => void,
): void {
  visitExpr(node.test);
  walkLogicBlock(node.consequent, visitExpr, visitAction, visitStatement);
  if (node.alternate !== undefined) {
    if (node.alternate.kind === "if") {
      walkLogicIf(node.alternate, visitExpr, visitAction, visitStatement);
    } else {
      walkLogicBlock(node.alternate, visitExpr, visitAction, visitStatement);
    }
  }
}

function walkLogicBlock(
  block: LogicBlock,
  visitExpr: (node: ExprAst) => void,
  visitAction: (node: ActionNode) => void,
  visitStatement?: (node: LogicStatement) => void,
): void {
  const walkStatement = (statement: LogicStatement): void => {
    if (visitStatement !== undefined) visitStatement(statement);
    switch (statement.kind) {
      case "decl":
        visitExpr(statement.value);
        return;
      case "assign":
        visitExpr(statement.value);
        return;
      case "stateAssign":
        visitExpr(statement.value);
        return;
      case "if":
        walkLogicIf(statement, visitExpr, visitAction, visitStatement);
        return;
      case "for":
        visitExpr(statement.init.value);
        visitExpr(statement.test);
        visitExpr(statement.update.value);
        walkLogicBlock(statement.body, visitExpr, visitAction, visitStatement);
        return;
      case "while":
        visitExpr(statement.test);
        walkLogicBlock(statement.body, visitExpr, visitAction, visitStatement);
        return;
      case "return":
        if (statement.value !== undefined) visitExpr(statement.value);
        return;
      case "break":
      case "continue":
        return;
      case "action":
        walkActionNode(
          statement.action as LogicActionNode,
          visitExpr,
          visitAction,
        );
        return;
      case "expr":
        visitExpr(statement.expression);
        return;
    }
  };
  for (const statement of block.statements) walkStatement(statement);
}

interface CallTarget {
  name?: string;
  mathMethod?: string;
  unsupported: boolean;
}

function callTargetOf(node: ExprAst): CallTarget {
  if (node.kind !== "call") return { unsupported: false };
  const callee = node.callee;
  if (callee.kind === "identifier") {
    return { name: callee.name, unsupported: false };
  }
  if (
    callee.kind === "member" &&
    !callee.computed &&
    typeof callee.property === "string" &&
    callee.object.kind === "identifier" &&
    callee.object.name === "Math" &&
    MATH_METHOD_SET.has(callee.property)
  ) {
    return { mathMethod: callee.property, unsupported: false };
  }
  return { unsupported: true };
}

function isValidCanvasColor(value: string, allowNone: boolean): boolean {
  return isValidCanvasColorValue(value, allowNone);
}

function staticNumberValue(expr: ExprAst): number | undefined {
  if (expr.kind === "literal") {
    return typeof expr.value === "number" && Number.isFinite(expr.value)
      ? expr.value
      : undefined;
  }
  if (expr.kind === "unary") {
    const op: string = expr.operator;
    if (op !== "-" && op !== "+") return undefined;
    const inner = staticNumberValue(expr.argument);
    if (inner === undefined) return undefined;
    return op === "-" ? -inner : inner;
  }
  return undefined;
}

function validateLiteralNumberOption(
  fnName: string,
  optsExpr: ExprAst | undefined,
  key: string,
  rule: (value: number) => boolean,
  ruleLabel: string,
  reportInvalid?: (fnName: string, message: string, field: string) => void,
): void {
  if (reportInvalid === undefined || optsExpr === undefined || optsExpr.kind !== "object") return;
  for (const property of optsExpr.properties) {
    if (property.key !== key) continue;
    const value = staticNumberValue(property.value);
    if (value !== undefined && !rule(value)) {
      reportInvalid(fnName, `option "${key}" must be ${ruleLabel}`, key);
    }
  }
}

function validateColorExpression(
  fnName: string,
  expr: ExprAst,
  allowNone: boolean,
  report: (fnName: string, value: string) => void,
): void {
  if (expr.kind === "literal") {
    if (typeof expr.value === "string") {
      if (!isValidCanvasColor(expr.value, allowNone)) {
        report(fnName, expr.value);
      }
    } else if (typeof expr.value === "number" || typeof expr.value === "boolean") {
      report(fnName, String(expr.value));
    } else if (expr.value === null) {
      report(fnName, "null");
    }
    return;
  }
  walkExprAst(expr, (node) => {
    if (node.kind === "literal" && typeof node.value === "string") {
      if (!isValidCanvasColor(node.value, allowNone)) {
        report(fnName, node.value);
      }
    }
  });
}

function validateOptionColors(
  fnName: string,
  optsExpr: ExprAst | undefined,
  keys: readonly string[],
  allowNone: boolean,
  report: (fnName: string, value: string) => void,
): void {
  if (optsExpr === undefined || optsExpr.kind !== "object") return;
  for (const property of optsExpr.properties) {
    if (keys.indexOf(property.key) >= 0) {
      validateColorExpression(fnName, property.value, allowNone, report);
    }
  }
}

function inspectCanvasCommand(
  fnName: string,
  command: string,
  args: readonly ExprAst[],
  report: (fnName: string, value: string) => void,
  reportInvalid?: (fnName: string, message: string, field: string) => void,
): void {
  switch (command) {
    case "clear":
      if (args[0] !== undefined) {
        validateColorExpression(fnName, args[0], true, report);
      }
      return;
    case "rect":
      validateOptionColors(fnName, args[4], ["fill", "stroke"], true, report);
      validateLiteralNumberOption(fnName, args[4], "strokeWidth", isValidCanvasStrokeWidth, "1-8", reportInvalid);
      validateLiteralNumberOption(fnName, args[4], "radius", isValidCanvasRadius, "0-24", reportInvalid);
      return;
    case "line":
      validateOptionColors(fnName, args[4], ["stroke"], true, report);
      validateLiteralNumberOption(fnName, args[4], "strokeWidth", isValidCanvasStrokeWidth, "1-8", reportInvalid);
      return;
    case "circle":
      validateOptionColors(fnName, args[3], ["fill", "stroke"], true, report);
      validateLiteralNumberOption(fnName, args[3], "strokeWidth", isValidCanvasStrokeWidth, "1-8", reportInvalid);
      if (reportInvalid !== undefined && args[2] !== undefined) {
        const radius = staticNumberValue(args[2]);
        if (radius !== undefined && radius < 0) {
          reportInvalid(fnName, "r must be non-negative", "r");
        }
      }
      return;
    case "path":
      validateOptionColors(fnName, args[1], ["fill", "stroke"], true, report);
      validateLiteralNumberOption(fnName, args[1], "strokeWidth", isValidCanvasStrokeWidth, "1-8", reportInvalid);
      return;
    case "text":
      if (args[3] !== undefined && args[3].kind === "object") {
        for (const property of args[3].properties) {
          if (property.key === "fill") {
            validateColorExpression(fnName, property.value, false, report);
          }
        }
      }
      return;
    default:
      return;
  }
}

interface PurityContext {
  functionMap: ReadonlyMap<string, LogicFunctionDecl>;
  pureCache: Map<string, boolean>;
  visiting: Set<string>;
}

function isPureLogicFunction(name: string, context: PurityContext): boolean {
  const cached = context.pureCache.get(name);
  if (cached !== undefined) return cached;
  if (context.visiting.has(name)) return true;
  const fn = context.functionMap.get(name);
  if (fn === undefined) return true;
  context.visiting.add(name);
  let pure = true;
  walkLogicBlock(
    fn.body,
    (root) => {
      walkExprAst(root, (node) => {
        if (!pure || node.kind !== "call") return;
        const target = callTargetOf(node);
        if (target.name !== undefined) {
          if (CANVAS_COMMAND_SET.has(target.name) || ACTION_NAME_SET.has(target.name)) {
            pure = false;
            return;
          }
          if (
            context.functionMap.has(target.name) &&
            !isPureLogicFunction(target.name, context)
          ) {
            pure = false;
          }
        }
      });
    },
    (action) => {
      if (
        action.kind === "set" ||
        action.kind === "toggle" ||
        action.kind === "inc" ||
        action.kind === "reset" ||
        action.kind === "call" ||
        action.kind === "emit"
      ) {
        pure = false;
      }
    },
    (statement) => {
      if (statement.kind === "stateAssign") pure = false;
    },
  );
  context.visiting.delete(name);
  context.pureCache.set(name, pure);
  return pure;
}

function scanCanvasDrawFunction(
  rootName: string,
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
  reachable: Set<string>,
  emit: (diagnostic: Diagnostic) => void,
  planKey: string,
): void {
  const visited = new Set<string>();
  const reportColor = (fnName: string, value: string): void => {
    emit(
      createDiagnostic(
        W_CANVAS_INVALID,
        `Canvas draw function "${fnName}" uses invalid color "${value}"; use a theme token name`,
        {
          key: planKey,
          attr: "draw",
          detail: { component: "Canvas", function: fnName, color: value },
        },
      ),
    );
  };
  const reportInvalid = (fnName: string, message: string, field: string): void => {
    emit(
      createDiagnostic(
        W_CANVAS_INVALID,
        `Canvas draw function "${fnName}" uses invalid numeric value: ${message}`,
        {
          key: planKey,
          attr: "draw",
          detail: { component: "Canvas", function: fnName, field },
        },
      ),
    );
  };

  const scan = (fnName: string): void => {
    if (visited.has(fnName)) return;
    visited.add(fnName);
    reachable.add(fnName);
    const fn = functionMap.get(fnName);
    if (fn === undefined) return;

    const visitExprRoot = (root: ExprAst): void => {
      walkExprAst(root, (node) => {
        if (node.kind !== "call") return;
        const target = callTargetOf(node);
        if (target.name !== undefined) {
          const callee = target.name;
          if (isLogicCanvasCommandName(callee)) {
            inspectCanvasCommand(fnName, callee, node.arguments, reportColor, reportInvalid);
            return;
          }
          if (functionMap.has(callee)) {
            scan(callee);
            return;
          }
          if (BUILTIN_FUNCTION_SET.has(callee)) return;
          if (ACTION_NAME_SET.has(callee)) {
            emit(
              createDiagnostic(
                W_LOGIC_WRITE_IN_EXPR,
                `Canvas draw function "${fnName}" calls action "${callee}"; Canvas draw mode is read-only`,
                {
                  key: planKey,
                  attr: "draw",
                  detail: { component: "Canvas", function: fnName, action: callee },
                },
              ),
            );
            return;
          }
          emit(
            createDiagnostic(
              W_CANVAS_INVALID,
              `Canvas draw function "${fnName}" calls unknown function or command "${callee}"`,
              {
                key: planKey,
                attr: "draw",
                detail: { component: "Canvas", function: fnName, callee },
              },
            ),
          );
          return;
        }
        if (target.mathMethod !== undefined) return;
        if (target.unsupported) {
          emit(
            createDiagnostic(
              W_CANVAS_INVALID,
              `Canvas draw function "${fnName}" calls an unsupported function`,
              {
                key: planKey,
                attr: "draw",
                detail: { component: "Canvas", function: fnName },
              },
            ),
          );
        }
      });
    };

    walkLogicBlock(
      fn.body,
      visitExprRoot,
      (action) => {
        if (
          action.kind === "set" ||
          action.kind === "toggle" ||
          action.kind === "inc" ||
          action.kind === "reset" ||
          action.kind === "call" ||
          action.kind === "emit"
        ) {
          emit(
            createDiagnostic(
              W_LOGIC_WRITE_IN_EXPR,
              `Canvas draw function "${fnName}" uses action "${action.kind}"; Canvas draw mode is read-only`,
              {
                key: planKey,
                attr: "draw",
                detail: {
                  component: "Canvas",
                  function: fnName,
                  action: action.kind,
                },
              },
            ),
          );
        }
      },
      (statement) => {
        if (statement.kind === "stateAssign") {
          emit(
            createDiagnostic(
              W_LOGIC_WRITE_IN_EXPR,
              `Canvas draw function "${fnName}" writes state; Canvas draw mode is read-only`,
              {
                key: planKey,
                attr: "draw",
                detail: {
                  component: "Canvas",
                  function: fnName,
                  statement: "stateAssign",
                },
              },
            ),
          );
        }
      },
    );
  };
  scan(rootName);
}

/**
 * Exact monotone fixed-point set of logic functions that call a Canvas command
 * (directly or transitively), respecting logic-function shadowing of command
 * names and terminating cleanly on recursive cycles.
 */
function computeCanvasCommandUsage(
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
): Map<string, boolean> {
  const directCanvas = new Set<string>();
  const logicCallees = new Map<string, Set<string>>();
  for (const fn of functionMap.values()) {
    const callees = new Set<string>();
    let callsCanvas = false;
    walkLogicBlock(
      fn.body,
      (root) => {
        walkExprAst(root, (node) => {
          if (node.kind !== "call") return;
          const target = callTargetOf(node);
          if (target.name === undefined) return;
          // Runtime buildExprFunctions resolves logic functions before Canvas
          // command bindings, so functionMap membership wins on shadowed names.
          if (functionMap.has(target.name)) {
            callees.add(target.name);
          } else if (CANVAS_COMMAND_SET.has(target.name)) {
            callsCanvas = true;
          }
        });
      },
      () => {},
      () => {},
    );
    logicCallees.set(fn.name, callees);
    if (callsCanvas) directCanvas.add(fn.name);
  }

  const uses = new Map<string, boolean>();
  for (const name of functionMap.keys()) uses.set(name, directCanvas.has(name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const name of functionMap.keys()) {
      if (uses.get(name) === true) continue;
      const callees = logicCallees.get(name);
      if (callees === undefined) continue;
      let any = false;
      for (const callee of callees) {
        if (uses.get(callee) === true) {
          any = true;
          break;
        }
      }
      if (any) {
        uses.set(name, true);
        changed = true;
      }
    }
  }
  return uses;
}

function expandLogicReachable(
  initial: ReadonlySet<string>,
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
): Set<string> {
  const seen = new Set<string>(initial);
  const stack = Array.from(initial);
  while (stack.length > 0) {
    const name = stack.pop();
    if (name === undefined) continue;
    const fn = functionMap.get(name);
    if (fn === undefined) continue;
    walkLogicBlock(
      fn.body,
      (root) => {
        walkExprAst(root, (node) => {
          if (node.kind !== "call") return;
          const target = callTargetOf(node);
          if (
            target.name !== undefined &&
            functionMap.has(target.name) &&
            !seen.has(target.name)
          ) {
            seen.add(target.name);
            stack.push(target.name);
          }
        });
      },
      () => {},
      () => {},
    );
  }
  return seen;
}

function validateLogicFunctionReferences(
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
  canvasReachable: ReadonlySet<string>,
  nonCanvasLogicReachable: ReadonlySet<string>,
  emit: (diagnostic: Diagnostic) => void,
): void {
  const canvasUsage = computeCanvasCommandUsage(functionMap);
  for (const fn of functionMap.values()) {
    // Functions called outside Canvas draw mode (including dual-use functions
    // also used from <Canvas draw>) may not execute Canvas commands.
    const outsideDraw =
      !canvasReachable.has(fn.name) || nonCanvasLogicReachable.has(fn.name);
    if (outsideDraw && canvasUsage.get(fn.name) === true) {
      emit(
        createDiagnostic(
          W_LOGIC_WRITE_IN_EXPR,
          `Logic function "${fn.name}" calls a Canvas command outside Canvas draw mode`,
          {
            attr: "logic",
            detail: { function: fn.name, reason: "canvas-command-outside-draw" },
          },
        ),
      );
    }
    if (canvasReachable.has(fn.name)) continue;
    walkLogicBlock(
      fn.body,
      (root) => {
        walkExprAst(root, (node) => {
          if (node.kind !== "call") return;
          const target = callTargetOf(node);
          if (target.name !== undefined) {
            const callee = target.name;
            if (
              functionMap.has(callee) ||
              BUILTIN_FUNCTION_SET.has(callee) ||
              CANVAS_COMMAND_SET.has(callee) ||
              ACTION_NAME_SET.has(callee)
            ) {
              return;
            }
            emit(
              createDiagnostic(
                W_UNKNOWN_ACTION,
                `Logic function "${fn.name}" calls unknown function "${callee}"`,
                {
                  attr: "logic",
                  detail: { function: fn.name, callee },
                },
              ),
            );
            return;
          }
          if (target.unsupported) {
            emit(
              createDiagnostic(
                W_UNKNOWN_ACTION,
                `Logic function "${fn.name}" calls an unsupported function`,
                {
                  attr: "logic",
                  detail: { function: fn.name },
                },
              ),
            );
          }
        });
      },
      () => {},
      () => {},
    );
  }
}

function scanBracesSimple(
  raw: string,
  openIndex: number,
): { ok: boolean; end: number; innerEnd: number } {
  let depth = 1;
  let index = openIndex + 1;
  const length = raw.length;
  while (index < length) {
    const ch = raw.charAt(index);
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      index += 1;
      while (index < length) {
        const current = raw.charAt(index);
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (ch === "{") {
      depth += 1;
      index += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return { ok: true, end: index + 1, innerEnd: index };
      }
      index += 1;
      continue;
    }
    index += 1;
  }
  return { ok: false, end: length, innerEnd: length };
}

/**
 * Extract valid inline `{expr}` sources from StreamLexer's normalized output,
 * skipping fenced code blocks, inline code spans, math, and escaped braces.
 */
function collectInlineExpressions(normalized: string): string[] {
  const results: string[] = [];
  const length = normalized.length;
  let i = 0;
  let atLineStart = true;

  const skipFence = (start: number): number => {
    let p = start;
    let spaces = 0;
    while (p < length && normalized.charAt(p) === " " && spaces < 4) {
      p += 1;
      spaces += 1;
    }
    const ch = p < length ? normalized.charAt(p) : "";
    if (spaces > 3 || (ch !== "`" && ch !== "~")) return -1;
    let run = 0;
    while (p + run < length && normalized.charAt(p + run) === ch) run += 1;
    if (run < 3) return -1;
    let lineEnd = p + run;
    while (lineEnd < length && normalized.charAt(lineEnd) !== "\n") lineEnd += 1;
    let scan = lineEnd < length ? lineEnd + 1 : lineEnd;
    while (scan < length) {
      let q = scan;
      let closeSpaces = 0;
      while (q < length && normalized.charAt(q) === " " && closeSpaces < 4) {
        q += 1;
        closeSpaces += 1;
      }
      let closeRun = 0;
      if (closeSpaces <= 3 && q < length && normalized.charAt(q) === ch) {
        while (q + closeRun < length && normalized.charAt(q + closeRun) === ch) {
          closeRun += 1;
        }
      }
      let le = q + closeRun;
      while (le < length && normalized.charAt(le) !== "\n") le += 1;
      const rest = normalized.slice(q + closeRun, le).trim();
      if (closeRun >= run && rest.length === 0) {
        return le < length ? le + 1 : le;
      }
      if (le >= length) return length;
      scan = le + 1;
    }
    return length;
  };

  while (i < length) {
    if (atLineStart) {
      const fenceEnd = skipFence(i);
      if (fenceEnd >= 0) {
        i = fenceEnd;
        atLineStart = true;
        continue;
      }
      atLineStart = false;
    }
    const ch = normalized.charAt(i);
    if (ch === "\n") {
      i += 1;
      atLineStart = true;
      continue;
    }
    if (ch === "`") {
      let run = 0;
      while (i + run < length && normalized.charAt(i + run) === "`") run += 1;
      let search = i + run;
      let close = -1;
      while (search < length) {
        const found = normalized.indexOf("`", search);
        if (found < 0) break;
        let foundRun = 0;
        while (
          found + foundRun < length &&
          normalized.charAt(found + foundRun) === "`"
        ) {
          foundRun += 1;
        }
        if (foundRun === run) {
          close = found + foundRun;
          break;
        }
        search = found + foundRun;
      }
      if (close >= 0) {
        i = close;
        atLineStart = false;
        continue;
      }
      i += run;
      atLineStart = false;
      continue;
    }
    if (ch === "$") {
      if (normalized.charAt(i + 1) === "$") {
        const close = normalized.indexOf("$$", i + 2);
        if (close >= 0) {
          i = close + 2;
          atLineStart = false;
          continue;
        }
        i += 2;
        atLineStart = false;
        continue;
      }
      const next = normalized.charAt(i + 1);
      if (next !== "" && !/\s/.test(next)) {
        let j = i + 1;
        let close = -1;
        while (j < length && normalized.charAt(j) !== "\n") {
          if (
            normalized.charAt(j) === "$" &&
            !/\s/.test(normalized.charAt(j - 1)) &&
            !/[0-9]/.test(normalized.charAt(j + 1))
          ) {
            close = j;
            break;
          }
          j += 1;
        }
        if (close >= 0) {
          i = close + 1;
          atLineStart = false;
          continue;
        }
      }
      i += 1;
      atLineStart = false;
      continue;
    }
    if (ch === "\\" && normalized.charAt(i + 1) === "{") {
      i += 2;
      atLineStart = false;
      continue;
    }
    if (ch === "{") {
      const scanned = scanBracesSimple(normalized, i);
      if (scanned.ok) {
        const inner = normalized.slice(i + 1, scanned.innerEnd);
        if (inner.trim().length > 0) results.push(inner);
        i = scanned.end;
        atLineStart = false;
        continue;
      }
      break;
    }
    i += 1;
    atLineStart = false;
  }
  return results;
}

interface ExpressionCallContext {
  key?: string;
  attr: string;
  label: string;
}

function validateReadOnlyExpressionCalls(
  root: ExprAst,
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
  purity: PurityContext,
  emit: (diagnostic: Diagnostic) => void,
  context: ExpressionCallContext,
): void {
  const base = {
    ...(context.key !== undefined ? { key: context.key } : {}),
    attr: context.attr,
  };
  walkExprAst(root, (node) => {
    if (node.kind !== "call") return;
    const target = callTargetOf(node);
    if (target.name !== undefined) {
      const callee = target.name;
      if (ACTION_NAME_SET.has(callee)) return;
      if (BUILTIN_FUNCTION_SET.has(callee)) return;
      if (functionMap.has(callee)) {
        if (!isPureLogicFunction(callee, purity)) {
          emit(
            createDiagnostic(
              W_LOGIC_WRITE_IN_EXPR,
              `${context.label} calls impure logic function "${callee}"`,
              {
                ...base,
                detail: { function: callee },
              },
            ),
          );
        }
        return;
      }
      emit(
        createDiagnostic(
          W_UNKNOWN_ACTION,
          `${context.label} calls unknown function "${callee}"`,
          {
            ...base,
            detail: { callee },
          },
        ),
      );
      return;
    }
    if (target.mathMethod !== undefined) return;
    if (target.unsupported) {
      emit(
        createDiagnostic(
          W_UNKNOWN_ACTION,
          `${context.label} calls an unsupported function`,
          base,
        ),
      );
    }
  });
}

function validateInlineExpressions(
  normalized: string,
  functionMap: ReadonlyMap<string, LogicFunctionDecl>,
  purity: PurityContext,
  emit: (diagnostic: Diagnostic) => void,
): void {
  const sources = collectInlineExpressions(normalized);
  for (const source of sources) {
    const parsed = parseExpression(source, { attr: "inline" });
    if (!parsed.ok || parsed.ast === undefined) continue;
    validateReadOnlyExpressionCalls(parsed.ast, functionMap, purity, emit, {
      attr: "inline",
      label: "Inline expression",
    });
  }
}

function resolveDrawFunctionName(plan: NodePlan): {
  present: boolean;
  name?: string;
  dynamic: boolean;
  invalid: boolean;
} {
  const attr = plan.attrs["draw"];
  if (attr === undefined) {
    return { present: false, dynamic: false, invalid: true };
  }
  if (attr.kind === "literal") {
    if (typeof attr.value === "string" && attr.value.length > 0) {
      return { present: true, name: attr.value, dynamic: false, invalid: false };
    }
    return { present: true, dynamic: false, invalid: true };
  }
  if (attr.kind === "expr") {
    const ast = attr.ast;
    if (ast === undefined) {
      return { present: true, dynamic: false, invalid: true };
    }
    if (ast.kind === "literal" && typeof ast.value === "string") {
      if (ast.value.length > 0) {
        return { present: true, name: ast.value, dynamic: false, invalid: false };
      }
      return { present: true, dynamic: false, invalid: true };
    }
    // Non-literal expression: could be dynamic at runtime; validate statically
    // only when the expression is a literal string (documented limitation).
    return { present: true, dynamic: true, invalid: false };
  }
  return { present: true, dynamic: false, invalid: true };
}

/**
 * Validate an answer document statically and return plans, diagnostics and
 * stats. Pure: no tool calls, no actions, no state writes, no logic execution.
 */
export function checkAnswer(
  markdown: string,
  options: CheckAnswerOptions = {},
): CheckAnswerResult {
  const source = typeof markdown === "string" ? markdown : "";
  const maxDiagnostics = normalizeMaxDiagnostics(options.budget?.maxDiagnostics);
  const registry =
    options.registry ??
    createRegistry(
      options.specs !== undefined ? options.specs : builtinSpecs(),
    );

  // Keep a high internal lexer cap so errors hidden by the final diagnostic
  // cap are still counted (stats.valid / CLI exit code must not miss them).
  const lexerMaxDiagnostics = Math.max(maxDiagnostics, source.length + 64);
  const lexer = new StreamLexer({
    registry,
    streaming: false,
    allowInlineExpressions: options.allowInlineExpressions !== false,
    maxDiagnostics: lexerMaxDiagnostics,
    ...(options.maxAnswerChars !== undefined
      ? { maxAnswerChars: options.maxAnswerChars }
      : {}),
    ...(options.maxNodes !== undefined ? { maxNodes: options.maxNodes } : {}),
    ...(options.budget?.expr !== undefined
      ? { exprBudget: options.budget.expr }
      : {}),
  });
  const snapshot = lexer.setRaw(source);

  const collector = new DiagnosticCollector(maxDiagnostics);
  const counts = { total: 0, error: 0, warning: 0, info: 0 };
  let hasError = false;
  const emit = (diagnostic: Diagnostic): void => {
    counts.total += 1;
    if (diagnostic.severity === "error") {
      hasError = true;
      counts.error += 1;
    } else if (diagnostic.severity === "warning") {
      counts.warning += 1;
    } else {
      counts.info += 1;
    }
    collector.add(diagnostic);
  };

  for (const diagnostic of snapshot.diagnostics) emit(diagnostic);

  const plans: NodePlan[] = [];
  snapshot.plans.forEach((plan) => plans.push(plan));

  const allowLogic = options.allowLogic !== false;
  const toolNames = normalizeToolNames(options.tools);
  const functionMap = new Map<string, LogicFunctionDecl>();
  let logicBlocks = 0;
  let logicFunctions = 0;
  let logicFunctionNames: string[] = [];

  if (allowLogic) {
    const fences = extractLogicFences(source);
    logicBlocks = fences.length;
    const logicRuntime = new LogicRuntime({
      ...(options.budget?.logic ?? {}),
      maxDiagnostics,
    });
    for (const fence of fences) {
      if (!fence.closed) {
        emit(
          createDiagnostic(
            E_LOGIC_PARSE,
            "Unclosed logic fence at end of input",
            { detail: { index: fence.index, start: fence.start } },
          ),
        );
        continue;
      }
      const result = logicRuntime.registerBlock(fence.source, {
        key: `logic-${fence.index}`,
      });
      for (const diagnostic of result.diagnostics) emit(diagnostic);
      if (result.ok && result.module !== undefined) {
        for (const fn of result.module.functions) {
          functionMap.set(fn.name, fn);
        }
      }
    }
    logicFunctionNames = logicRuntime.getFunctionNames();
    logicFunctions = logicFunctionNames.length;
  }

  const purity: PurityContext = {
    functionMap,
    pureCache: new Map(),
    visiting: new Set(),
  };
  const canvasReachable = new Set<string>();

  const reportUnknownTool = (
    toolId: string,
    key: string | undefined,
    attr: string,
  ): void => {
    emit(
      createDiagnostic(
        W_UNKNOWN_TOOL,
        `Unknown tool "${toolId}"`,
        {
          ...(key !== undefined ? { key } : {}),
          attr,
          detail: { tool: toolId },
        },
      ),
    );
  };

  const nonCanvasLogicRoots = new Set<string>();
  const collectLogicRoot = (root: ExprAst): void => {
    walkExprAst(root, (node) => {
      if (node.kind !== "call") return;
      const target = callTargetOf(node);
      if (target.name !== undefined && functionMap.has(target.name)) {
        nonCanvasLogicRoots.add(target.name);
      }
    });
  };

  for (const plan of plans) {
    const bindAttr = plan.attrs["bind"];
    if (bindAttr !== undefined) {
      if (bindAttr.kind === "literal" && typeof bindAttr.value === "string") {
        if (!isValidStateKey(bindAttr.value)) {
          emit(
            createDiagnostic(
              W_INVALID_ACTION,
              `Invalid bind path "${bindAttr.value}"`,
              {
                key: plan.key,
                attr: "bind",
                detail: { path: bindAttr.value },
              },
            ),
          );
        }
      } else {
        emit(
          createDiagnostic(
            W_INVALID_ACTION,
            "bind must be a string literal state path",
            {
              key: plan.key,
              attr: "bind",
              detail: { kind: bindAttr.kind },
            },
          ),
        );
      }
    }

    if (toolNames !== undefined && plan.source !== undefined) {
      if (!toolNames.has(plan.source.name)) {
        reportUnknownTool(plan.source.name, plan.key, "source");
      }
    }

    for (const attrName of Object.keys(plan.attrs)) {
      const attr = plan.attrs[attrName];
      if (!(plan.name === "Canvas" && attrName === "draw")) {
        if (attr.kind === "expr" && attr.ast !== undefined) {
          collectLogicRoot(attr.ast);
        }
        if (attr.action !== undefined) {
          walkActionNode(
            attr.action.ast,
            collectLogicRoot,
            (actionNode) => {
              // Action AST function nodes carry callee in name (e.g. `() => draw()`).
              if (actionNode.kind === "function" && functionMap.has(actionNode.name)) {
                nonCanvasLogicRoots.add(actionNode.name);
              }
            },
          );
        }
      }
      if (attr.kind === "expr" && attr.ast !== undefined) {
        validateReadOnlyExpressionCalls(
          attr.ast,
          functionMap,
          purity,
          emit,
          { key: plan.key, attr: attrName, label: "Expression" },
        );
      }
      const action: ActionPlan | undefined = attr.action;
      if (action === undefined) continue;
      walkActionNode(
        action.ast,
        (exprRoot) => {
          validateReadOnlyExpressionCalls(
            exprRoot,
            functionMap,
            purity,
            emit,
            { key: plan.key, attr: attrName, label: "Action argument" },
          );
        },
        (node) => {
          if (node.kind === "function" && !functionMap.has(node.name)) {
            emit(
              createDiagnostic(
                W_UNKNOWN_ACTION,
                `Unknown action or logic function "${node.name}"`,
                {
                  key: plan.key,
                  attr: attrName,
                  detail: { function: node.name },
                },
              ),
            );
          }
          if (
            node.kind === "call" &&
            toolNames !== undefined &&
            !toolNames.has(node.toolId)
          ) {
            reportUnknownTool(node.toolId, plan.key, attrName);
          }
        },
      );
    }

    if (!allowLogic || plan.name !== "Canvas") continue;

    const labelAttr = plan.attrs["label"];
    if (labelAttr === undefined) {
      emit(
        createDiagnostic(
          W_CANVAS_INVALID,
          "Canvas is missing its required accessibility label",
          { key: plan.key, attr: "label", detail: { component: "Canvas" } },
        ),
      );
    } else if (
      labelAttr.kind === "literal" &&
      (typeof labelAttr.value !== "string" || labelAttr.value.trim().length === 0)
    ) {
      emit(
        createDiagnostic(
          W_CANVAS_INVALID,
          "Canvas label must be a non-empty string",
          { key: plan.key, attr: "label", detail: { component: "Canvas" } },
        ),
      );
    }

    const draw = resolveDrawFunctionName(plan);
    if (draw.invalid || !draw.present) {
      emit(
        createDiagnostic(
          W_CANVAS_INVALID,
          "Canvas draw prop must name a logic function",
          {
            key: plan.key,
            attr: "draw",
            detail: { component: "Canvas", reason: "missing-or-invalid" },
          },
        ),
      );
      continue;
    }
    if (draw.dynamic || draw.name === undefined) continue;
    if (!functionMap.has(draw.name)) {
      emit(
        createDiagnostic(
          W_CANVAS_INVALID,
          `Canvas draw function "${draw.name}" is not defined in a logic block`,
          {
            key: plan.key,
            attr: "draw",
            detail: { component: "Canvas", function: draw.name },
          },
        ),
      );
      continue;
    }
    scanCanvasDrawFunction(
      draw.name,
      functionMap,
      canvasReachable,
      emit,
      plan.key,
    );
  }

  if (allowLogic) {
    const nonCanvasLogicReachable = expandLogicReachable(nonCanvasLogicRoots, functionMap);
    validateLogicFunctionReferences(functionMap, canvasReachable, nonCanvasLogicReachable, emit);
    for (const fn of functionMap.values()) {
      walkLogicBlock(
        fn.body,
        () => {},
        (action) => {
          if (
            action.kind === "call" &&
            toolNames !== undefined &&
            !toolNames.has(action.toolId)
          ) {
            reportUnknownTool(action.toolId, undefined, "logic");
          }
        },
      );
    }
  }

  validateInlineExpressions(snapshot.normalized, functionMap, purity, emit);

  const diagnostics = collector.list();
  const stats: CheckAnswerStats = {
    chars: source.length,
    tags: plans.length,
    nodes: plans.length,
    plans: plans.length,
    logicBlocks,
    logicFunctions,
    logicFunctionNames,
    diagnostics: {
      total: counts.total,
      retained: diagnostics.length,
      suppressed: collector.suppressedCount,
      error: counts.error,
      warning: counts.warning,
      info: counts.info,
    },
    valid: !hasError,
    truncated: snapshot.truncated,
  };

  // Plan-level diagnostics share the public answer diagnostic cap (checkAnswer
  // uses a larger internal lexer cap internally only to count hidden errors).
  const boundedPlans = plans.some((p) => p.diagnostics.length > maxDiagnostics)
    ? plans.map((p) =>
        p.diagnostics.length > maxDiagnostics
          ? { ...p, diagnostics: p.diagnostics.slice(0, maxDiagnostics) }
          : p,
      )
    : plans;
  return { plans: boundedPlans, diagnostics, stats };
}

export type { ComponentSpec, EventSpec };
