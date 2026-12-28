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
  STREAM_DEFAULT_MAX_ANSWER_CHARS,
  type NodePlan,
  type SpecInput,
} from "../../src/stream/stream-lexer.ts";
import type { ExprAst } from "../../src/expr/ast.ts";
import { isServerSafeSourceArgs } from "../../src/expr/source-args.ts";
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

function isServerSafeArgs(argsAst: ExprAst | undefined, hasArgs: boolean): boolean {
  return isServerSafeSourceArgs(argsAst, hasArgs);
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
  private readonly effectiveMaxChars: number;
  private readonly seenSourceKeys = new Set<string>();

  constructor(options: CompilerPassOptions = {}) {
    this.options = options;
    const specs = options.specs ?? builtinSpecs();
    // Match StreamLexer.normalizeLimit exactly (floor finite >= 1 else default).
    const rawMaxChars = options.maxAnswerChars;
    this.effectiveMaxChars =
      typeof rawMaxChars === "number" &&
      Number.isFinite(rawMaxChars) &&
      Math.floor(rawMaxChars) >= 1
        ? Math.floor(rawMaxChars)
        : STREAM_DEFAULT_MAX_ANSWER_CHARS;
    this.lexer = new StreamLexer({
      specs,
      streaming: true,
      allowInlineExpressions: options.allowInlineExpressions !== false,
      maxAnswerChars: this.effectiveMaxChars,
      ...(options.maxNodes !== undefined ? { maxNodes: options.maxNodes } : {}),
      ...(options.maxDiagnostics !== undefined
        ? { maxDiagnostics: options.maxDiagnostics }
        : {}),
    });
  }

  /** Retained answer prefix fed so far (bounded by lexer's `maxAnswerChars`). */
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
    const snap = this.lexer.finalize();
    // StreamLexer.raw retains at most maxAnswerChars chars. When overflowed,
    // pass a 1-char sentinel so checkAnswer's own inner StreamLexer (> cap)
    // triggers its native truncation path, E_ANSWER_TOO_LARGE diagnostic,
    // stats.truncated and stats.valid/error counts without manual stat math;
    // checkAnswer slices input back to exact maxAnswerChars before scanning.
    const effectiveMaxChars = this.effectiveMaxChars;
    const textForCheck = snap.truncated
      ? `${this.lexer.raw} `
      : this.lexer.raw;
    const result = checkAnswer(textForCheck, {
      specs,
      ...(this.options.tools !== undefined ? { tools: this.options.tools } : {}),
      ...(this.options.allowInlineExpressions !== undefined
        ? { allowInlineExpressions: this.options.allowInlineExpressions }
        : {}),
      ...(this.options.allowLogic !== undefined
        ? { allowLogic: this.options.allowLogic }
        : {}),
      maxAnswerChars: effectiveMaxChars,
      ...(this.options.maxNodes !== undefined
        ? { maxNodes: this.options.maxNodes }
        : {}),
      ...(this.options.budget !== undefined ? { budget: this.options.budget } : {}),
    });
    if (!snap.truncated) return result;
    // Report true received length (not maxAnswerChars + 1 sentinel length) in
    // stats.chars and the E_ANSWER_TOO_LARGE message/detail, matching full-text
    // runCompilerPass reporting while keeping native truncation stats/valid.
    const totalChars = this.lexer.totalRawLength;
    const diagnostics = result.diagnostics.map((d) =>
      d.code === "E_ANSWER_TOO_LARGE"
        ? {
            ...d,
            message: `Answer length ${totalChars} exceeds ${effectiveMaxChars} characters`,
            detail: {
              ...(d.detail !== undefined && typeof d.detail === "object"
                ? (d.detail as Record<string, unknown>)
                : {}),
              length: totalChars,
              limit: effectiveMaxChars,
            },
          }
        : d,
    );
    return {
      ...result,
      diagnostics,
      stats: { ...result.stats, chars: totalChars },
    };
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
