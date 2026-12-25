/**
 * Shared server-side host tool types (SPEC §3.6, §7.3; IU-033).
 *
 * Tools are plain host functions or `{ run, description?, args?, timeoutMs? }`
 * records. They never execute model-authored code: arguments are evaluated by
 * the scheduler from pure IU-Expr ASTs into plain JSON only.
 */

export interface ToolCallContext {
  /** Aborted on scheduler timeout, answer end, or client disconnect. */
  signal: AbortSignal;
  /** Explicit source node id (the `answer.patch.key`). */
  id: string;
  /** Registered source tool name (e.g. `weather.forecast`). */
  source: string;
}

export type ToolFn = (args: unknown, ctx: ToolCallContext) => Promise<unknown> | unknown;

export interface ToolDef {
  run: ToolFn;
  description?: string;
  /** Arg schema/summary surfaced to `buildSystemPrompt` via `buildPromptTools`. */
  args?: unknown;
  parameters?: unknown;
  /** Per-tool timeout override in milliseconds (scheduler default otherwise). */
  timeoutMs?: number;
}

export type ToolEntry = ToolFn | ToolDef;
