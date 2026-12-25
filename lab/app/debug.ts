/**
 * Pure debug-drawer data collectors for the lab host (real data only).
 */

import {
  compileModule,
  DEFAULT_LOGIC_BUDGET,
  extractLogicFences,
  type AnswerStore,
  type Diagnostic,
} from "nsh-intelligent-ui";
import type {
  LogicSummary,
  StateEntry,
} from "./types";
import { boundedJson } from "./util";

export function collectLogicSummary(markdown: string): LogicSummary {
  const fences = extractLogicFences(markdown);
  const functions: LogicSummary["functions"] = [];
  const compileErrors: string[] = [];
  let blocks = 0;
  for (const fence of fences) {
    if (!fence.closed) {
      compileErrors.push(`Unclosed logic fence #${fence.index}`);
      continue;
    }
    blocks += 1;
    const compiled = compileModule(fence.source, { key: `logic-${fence.index}` });
    if (!compiled.ok || compiled.module === undefined) {
      for (const diagnostic of compiled.diagnostics) {
        compileErrors.push(`${diagnostic.code}: ${diagnostic.message}`);
      }
      continue;
    }
    for (const fn of compiled.module.functions) {
      functions.push({
        name: fn.name,
        params: fn.params.length,
        nodes: fn.nodes,
      });
    }
  }
  return { blocks, functions, compileErrors };
}

export function configuredBudgetText(): string {
  const budget = DEFAULT_LOGIC_BUDGET;
  return [
    `maxLogicSteps=${budget.maxLogicSteps}`,
    `maxLogicCallDepth=${budget.maxLogicCallDepth}`,
    `maxCanvasOps=${budget.maxCanvasOps}`,
    `maxLogicFuncs=${budget.maxLogicFuncs}`,
    `maxLogicBlockBytes=${budget.maxLogicBlockBytes}`,
    `maxLogicFuncNodes=${budget.maxLogicFuncNodes}`,
  ].join(" ");
}

export function budgetDiagnosticCounts(diagnostics: readonly Diagnostic[]): {
  logic: number;
  canvas: number;
} {
  let logic = 0;
  let canvas = 0;
  for (const diagnostic of diagnostics) {
    if (diagnostic.code === "E_LOGIC_BUDGET") logic += 1;
    else if (diagnostic.code === "E_CANVAS_BUDGET") canvas += 1;
  }
  return { logic, canvas };
}

/** Read state keys/values reactively from the store's state proxy. */
export function stateSnapshot(store: AnswerStore): StateEntry[] {
  const keys = Object.keys(store.state as Record<string, unknown>);
  const list: StateEntry[] = [];
  for (const key of keys) {
    list.push({
      key,
      value: boundedJson(store.get(key), 180),
    });
  }
  return list;
}

export function diagnosticSummary(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map(
    (diagnostic) => `${diagnostic.severity} ${diagnostic.code} — ${diagnostic.message}`,
  );
}
