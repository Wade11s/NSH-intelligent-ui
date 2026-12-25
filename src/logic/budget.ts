/**
 * IU-Logic budget constants and resolution (SPEC §3.5.1, §4.2).
 *
 * Defaults match the SPEC; hosts may configure lower or higher values but
 * every knob is hard-capped so an untrusted caller cannot disable the bounds.
 */

export interface LogicBudgetOptions {
  /** Maximum logic block size in UTF-8 bytes per block. Default 32,768. */
  maxLogicBlockBytes?: number;
  /** Maximum logic functions per answer. Default 100. */
  maxLogicFuncs?: number;
  /** Maximum AST nodes per logic function. Default 4,000. */
  maxLogicFuncNodes?: number;
  /** Maximum evaluation steps per call (including nested calls). Default 5,000. */
  maxLogicSteps?: number;
  /** Maximum logic call depth. Default 32. */
  maxLogicCallDepth?: number;
  /** Maximum Canvas drawing commands per draw call. Default 500. */
  maxCanvasOps?: number;
}

export interface ResolvedLogicBudget {
  readonly maxLogicBlockBytes: number;
  readonly maxLogicFuncs: number;
  readonly maxLogicFuncNodes: number;
  readonly maxLogicSteps: number;
  readonly maxLogicCallDepth: number;
  readonly maxCanvasOps: number;
}

export const DEFAULT_MAX_LOGIC_BLOCK_BYTES = 32_768;
export const DEFAULT_MAX_LOGIC_FUNCS = 100;
export const DEFAULT_MAX_LOGIC_FUNC_NODES = 4_000;
export const DEFAULT_MAX_LOGIC_STEPS = 5_000;
export const DEFAULT_MAX_LOGIC_CALL_DEPTH = 32;
export const DEFAULT_MAX_CANVAS_OPS = 500;

/**
 * Absolute ceilings aligned with the SPEC §3.5.1 nominal caps. Hosts may lower
 * any budget via options, but larger values are clamped to these hard limits.
 */
export const HARD_MAX_LOGIC_BLOCK_BYTES = DEFAULT_MAX_LOGIC_BLOCK_BYTES;
export const HARD_MAX_LOGIC_FUNCS = DEFAULT_MAX_LOGIC_FUNCS;
export const HARD_MAX_LOGIC_FUNC_NODES = DEFAULT_MAX_LOGIC_FUNC_NODES;
export const HARD_MAX_LOGIC_STEPS = DEFAULT_MAX_LOGIC_STEPS;
export const HARD_MAX_LOGIC_CALL_DEPTH = DEFAULT_MAX_LOGIC_CALL_DEPTH;
export const HARD_MAX_CANVAS_OPS = DEFAULT_MAX_CANVAS_OPS;

export const DEFAULT_LOGIC_BUDGET: Readonly<ResolvedLogicBudget> = Object.freeze({
  maxLogicBlockBytes: DEFAULT_MAX_LOGIC_BLOCK_BYTES,
  maxLogicFuncs: DEFAULT_MAX_LOGIC_FUNCS,
  maxLogicFuncNodes: DEFAULT_MAX_LOGIC_FUNC_NODES,
  maxLogicSteps: DEFAULT_MAX_LOGIC_STEPS,
  maxLogicCallDepth: DEFAULT_MAX_LOGIC_CALL_DEPTH,
  maxCanvasOps: DEFAULT_MAX_CANVAS_OPS,
});

function normalizeBudgetValue(
  value: unknown,
  fallback: number,
  hardMax: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  if (rounded < 1) return 1;
  return rounded > hardMax ? hardMax : rounded;
}

/** Resolve user options against defaults and hard caps. Never throws. */
export function resolveLogicBudget(
  options?: LogicBudgetOptions,
): ResolvedLogicBudget {
  const source = options ?? {};
  return {
    maxLogicBlockBytes: normalizeBudgetValue(
      source.maxLogicBlockBytes,
      DEFAULT_MAX_LOGIC_BLOCK_BYTES,
      HARD_MAX_LOGIC_BLOCK_BYTES,
    ),
    maxLogicFuncs: normalizeBudgetValue(
      source.maxLogicFuncs,
      DEFAULT_MAX_LOGIC_FUNCS,
      HARD_MAX_LOGIC_FUNCS,
    ),
    maxLogicFuncNodes: normalizeBudgetValue(
      source.maxLogicFuncNodes,
      DEFAULT_MAX_LOGIC_FUNC_NODES,
      HARD_MAX_LOGIC_FUNC_NODES,
    ),
    maxLogicSteps: normalizeBudgetValue(
      source.maxLogicSteps,
      DEFAULT_MAX_LOGIC_STEPS,
      HARD_MAX_LOGIC_STEPS,
    ),
    maxLogicCallDepth: normalizeBudgetValue(
      source.maxLogicCallDepth,
      DEFAULT_MAX_LOGIC_CALL_DEPTH,
      HARD_MAX_LOGIC_CALL_DEPTH,
    ),
    maxCanvasOps: normalizeBudgetValue(
      source.maxCanvasOps,
      DEFAULT_MAX_CANVAS_OPS,
      HARD_MAX_CANVAS_OPS,
    ),
  };
}

/** Merge option layers (later layers win); resolve against defaults. */
export function mergeLogicBudget(
  base?: LogicBudgetOptions,
  override?: LogicBudgetOptions,
): ResolvedLogicBudget {
  const merged: LogicBudgetOptions = { ...(base ?? {}) };
  if (override !== undefined) {
    for (const key of Object.keys(override) as Array<keyof LogicBudgetOptions>) {
      if (override[key] !== undefined) {
        (merged as Record<string, unknown>)[key] = override[key];
      }
    }
  }
  return resolveLogicBudget(merged);
}

/** UTF-8 byte length of a string (no TextEncoder dependency). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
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
