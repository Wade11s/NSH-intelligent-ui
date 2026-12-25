/**
 * Shared server-side compiler/validation pass (SPEC §7.3, §7.4; IU-031).
 *
 * Every answer — including plain Markdown answers with zero component tags —
 * is fed incrementally through the shared `StreamLexer` (same source of truth
 * as the client) and validated on completion with `checkAnswer` using
 * `builtinSpecs()` (which also statically validates `logic` blocks and Canvas
 * draw references). The pass has no side effects: it never calls tools, runs
 * actions, or executes logic.
 *
 * Source-scheduler hook (#20 / IU-033):
 * `AnswerCompilerPass.feed(delta)` returns `{ sourceTags }` — every newly
 * completed `source` node tag with a valid explicit `id` is emitted once, in
 * document order. The gateway forwards each event to its optional
 * `onSourceTag(event, context)` callback immediately (early trigger), where
 * the scheduler can start host tools and emit `answer.patch` frames through
 * `context.emitFrame(frame)` (recorded in the trace and replayed). The
 * context also carries an `AbortSignal` that fires on client disconnect or
 * answer completion so late tool results are discarded.
 *
 * `SourceTagEvent.serverSafe` is precomputed from `argsAst`: #20
 * SourceScheduler must only trigger server-side when `serverSafe === true`
 * and must NEVER pass runtime state into args evaluation (SPEC §7.3).
 */

import {
  checkAnswer,
  builtinSpecs,
  type CheckAnswerBudget,
  type CheckAnswerResult,
  type CheckAnswerStats,
  type CheckAnswerTools,
} from "../../src/prompt/index.tsx";
import {
  StreamLexer,
  type NodePlan,
  type SpecInput,
} from "../../src/stream/stream-lexer.ts";
import type { ExprAst, ExprNode } from "../../src/expr/ast.ts";
import { isBuiltinFunctionName } from "../../src/expr/builtins.ts";
import type { Frame } from "../../src/protocol/frames.ts";

export interface SourceTagEvent {
  /** Stable StreamLexer plan key for the node (explicit id when valid). */
  key: string;
  /** Explicit node id (source tags are only emitted when this is valid). */
  id: string;
  /** Component name (e.g. "Stat", "Image"). */
  component: string;
  /** Registered tool name from the `source` prop. */
  source: string;
  /** Raw `args={...}` expression source when present. */
  argsRaw?: string;
  /** Parsed `args` expression AST when present (never executed here). */
  argsAst?: ExprAst;
  /**
   * True when `args` can be evaluated server-side without runtime state:
   * only literals/containers/operators and pure builtin/Math calls, with no
   * `state`/`data`/`answer`/`props` references or free identifiers. #20
   * SourceScheduler must only trigger server-side when this is true and must
   * never pass runtime state into args evaluation (SPEC §7.3).
   */
  serverSafe: boolean;
  /** Compiled node plan (attrs, source plan, diagnostics). */
  plan: NodePlan;
}

const RUNTIME_ARG_ROOTS = new Set(["state", "data", "answer", "props"]);

/**
 * Conservative AST walk deciding whether `args` may be evaluated on the
 * server without runtime state. `state.foo` is represented as a MemberNode
 * whose `object` is an IdentifierNode named "state"; the recursive walk
 * rejects that (and other runtime roots / free identifiers).
 */
function isServerSafeArgsNode(node: ExprNode): boolean {
  switch (node.kind) {
    case "literal":
      return true;
    case "identifier":
      if (RUNTIME_ARG_ROOTS.has(node.name)) return false;
      // `Math.<method>(...)` is pure when called directly (checked in `call`).
      return node.name === "Math";
    case "array":
      return node.elements.every((element) => isServerSafeArgsNode(element));
    case "object":
      return node.properties.every((property) =>
        isServerSafeArgsNode(property.value),
      );
    case "unary":
      return isServerSafeArgsNode(node.argument);
    case "binary":
    case "logical":
      return (
        isServerSafeArgsNode(node.left) && isServerSafeArgsNode(node.right)
      );
    case "conditional":
      return (
        isServerSafeArgsNode(node.test) &&
        isServerSafeArgsNode(node.consequent) &&
        isServerSafeArgsNode(node.alternate)
      );
    case "member": {
      if (!isServerSafeArgsNode(node.object)) return false;
      if (node.computed && typeof node.property !== "string") {
        return isServerSafeArgsNode(node.property);
      }
      return true;
    }
    case "call": {
      const callee = node.callee;
      if (callee.kind === "identifier") {
        if (!isBuiltinFunctionName(callee.name)) return false;
      } else if (callee.kind === "member") {
        if (!isServerSafeArgsNode(callee)) return false;
      } else {
        return false;
      }
      return node.arguments.every((argument) =>
        isServerSafeArgsNode(argument),
      );
    }
  }
}

function isServerSafeArgs(argsAst: ExprAst | undefined, hasArgs: boolean): boolean {
  if (argsAst === undefined) return !hasArgs;
  return isServerSafeArgsNode(argsAst);
}

export interface CompilerFeedResult {
  /** Newly completed source tags since the previous feed call. */
  sourceTags: SourceTagEvent[];
}

export interface CompilerPassOptions {
  /** Component specs (defaults to `builtinSpecs()`). */
  specs?: SpecInput;
  /** Optional host tool names to validate `source`/`call` references. */
  tools?: CheckAnswerTools;
  allowInlineExpressions?: boolean;
  allowLogic?: boolean;
  maxAnswerChars?: number;
  maxNodes?: number;
  maxDiagnostics?: number;
  budget?: CheckAnswerBudget;
}

/**
 * Incremental compiler pipeline object. #20 can use this directly in unit
 * tests or plug into `startGateway({ onSourceTag })`.
 */
export class AnswerCompilerPass {
  private readonly lexer: StreamLexer;
  private readonly options: CompilerPassOptions;
  private readonly seenSourceKeys = new Set<string>();

  constructor(options: CompilerPassOptions = {}) {
    this.options = options;
    const specs = options.specs ?? builtinSpecs();
    this.lexer = new StreamLexer({
      specs,
      streaming: true,
      allowInlineExpressions: options.allowInlineExpressions !== false,
      ...(options.maxAnswerChars !== undefined
        ? { maxAnswerChars: options.maxAnswerChars }
        : {}),
      ...(options.maxNodes !== undefined ? { maxNodes: options.maxNodes } : {}),
      ...(options.maxDiagnostics !== undefined
        ? { maxDiagnostics: options.maxDiagnostics }
        : {}),
    });
  }

  /** Raw answer text fed so far. */
  get text(): string {
    return this.lexer.raw;
  }

  /** Feed one content delta and return newly completed source tags. */
  feed(delta: string): CompilerFeedResult {
    if (typeof delta !== "string" || delta.length === 0) {
      return { sourceTags: [] };
    }
    const snapshot = this.lexer.push(delta);
    const sourceTags: SourceTagEvent[] = [];
    snapshot.plans.forEach((plan, key) => {
      const source = plan.source;
      if (source === undefined || !source.hasId) return;
      if (this.seenSourceKeys.has(key)) return;
      this.seenSourceKeys.add(key);
      let id = key;
      const idAttr = plan.attrs["id"];
      if (
        idAttr !== undefined &&
        idAttr.kind === "literal" &&
        typeof idAttr.value === "string"
      ) {
        id = idAttr.value;
      }
      const hasArgs =
        source.argsRaw !== undefined || source.args !== undefined;
      const event: SourceTagEvent = {
        key,
        id,
        component: plan.name,
        source: source.name,
        serverSafe: isServerSafeArgs(source.args, hasArgs),
        plan,
      };
      if (source.argsRaw !== undefined) event.argsRaw = source.argsRaw;
      if (source.args !== undefined) event.argsAst = source.args;
      sourceTags.push(event);
    });
    return { sourceTags };
  }

  /** Finalize the lexer and run the full `checkAnswer` validation pass. */
  finish(): CheckAnswerResult {
    const specs = this.options.specs ?? builtinSpecs();
    return checkAnswer(this.lexer.raw, {
      specs,
      ...(this.options.tools !== undefined ? { tools: this.options.tools } : {}),
      ...(this.options.allowInlineExpressions !== undefined
        ? { allowInlineExpressions: this.options.allowInlineExpressions }
        : {}),
      ...(this.options.allowLogic !== undefined
        ? { allowLogic: this.options.allowLogic }
        : {}),
      ...(this.options.maxAnswerChars !== undefined
        ? { maxAnswerChars: this.options.maxAnswerChars }
        : {}),
      ...(this.options.maxNodes !== undefined
        ? { maxNodes: this.options.maxNodes }
        : {}),
      ...(this.options.budget !== undefined ? { budget: this.options.budget } : {}),
    });
  }
}

export function createCompilerPass(
  options: CompilerPassOptions = {},
): AnswerCompilerPass {
  return new AnswerCompilerPass(options);
}

/** One-shot compiler/validation pass over a complete answer string. */
export function runCompilerPass(
  markdown: string,
  options: CompilerPassOptions = {},
): CheckAnswerResult {
  const specs = options.specs ?? builtinSpecs();
  return checkAnswer(markdown, {
    specs,
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.allowInlineExpressions !== undefined
      ? { allowInlineExpressions: options.allowInlineExpressions }
      : {}),
    ...(options.allowLogic !== undefined
      ? { allowLogic: options.allowLogic }
      : {}),
    ...(options.maxAnswerChars !== undefined
      ? { maxAnswerChars: options.maxAnswerChars }
      : {}),
    ...(options.maxNodes !== undefined
      ? { maxNodes: options.maxNodes }
      : {}),
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
  });
}

export type { CheckAnswerResult, CheckAnswerStats, NodePlan };

/**
 * Scheduler hook context passed to `startGateway({ onSourceTag })`. #20
 * (IU-033 SourceScheduler) emits patches via `emitFrame`; they are written to
 * the client SSE stream and recorded in the trace for replay.
 */
export interface SourceHookContext {
  traceId: string;
  model: string;
  /** Aborts on client disconnect or answer completion (discard late results). */
  signal: AbortSignal;
  /**
   * Emit a protocol Frame (typically `answer.patch`) to the client. The frame
   * is validated with `parseFrame`, recorded in the trace, and written as SSE.
   * Returns false after the answer finished, on abort, or for invalid frames.
   */
  emitFrame(frame: Frame): boolean;
}

export type OnSourceTag = (
  event: SourceTagEvent,
  context: SourceHookContext,
) => void | Promise<void>;
