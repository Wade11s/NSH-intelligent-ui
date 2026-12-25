/**
 * Logic fenced-block extraction and static validation (SPEC §3.5.1, §7.4).
 *
 * Mirrors StreamLexer's fence rules so `<IntelligentAnswer>` can compile
 * `logic` blocks when their closing fence completes (or at finalization), and
 * `checkAnswer` can validate every block without executing anything.
 */

import {
  createDiagnostic,
  type Diagnostic,
  DiagnosticCollector,
  E_LOGIC_PARSE,
} from "../protocol/diagnostics";
import type { LogicBudgetOptions } from "./budget";
import { LogicRegistry } from "./registry";

export interface LogicFence {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly source: string;
  readonly closed: boolean;
  readonly info: string;
}

export interface ExtractLogicFencesOptions {
  /** Reserved for future streaming-specific extraction policies. */
  streaming?: boolean;
}

/**
 * Scan Markdown for fenced code blocks with the `logic` info string. Returns
 * closed blocks and any trailing unclosed `logic` fence (`closed: false`).
 */
export function extractLogicFences(
  markdown: string,
  _options: ExtractLogicFencesOptions = {},
): LogicFence[] {
  if (typeof markdown !== "string" || markdown.length === 0) return [];
  const fences: LogicFence[] = [];
  const length = markdown.length;
  let lineStart = 0;

  while (lineStart < length) {
    let p = lineStart;
    let spaces = 0;
    while (p < length && markdown.charAt(p) === " " && spaces < 4) {
      p += 1;
      spaces += 1;
    }
    const ch = p < length ? markdown.charAt(p) : "";
    if (spaces <= 3 && (ch === "`" || ch === "~")) {
      let run = 0;
      while (p + run < length && markdown.charAt(p + run) === ch) run += 1;
      if (run >= 3) {
        let lineEnd = p + run;
        while (lineEnd < length && markdown.charAt(lineEnd) !== "\n") lineEnd += 1;
        const info = markdown.slice(p + run, lineEnd).trim();
        const language = info.length > 0 ? info.split(/\s+/)[0] : "";
        const openerEnd = lineEnd < length ? lineEnd + 1 : lineEnd;

        let scanLine = openerEnd;
        let closed = false;
        let closeLineStart = -1;
        let closeEnd = -1;
        while (scanLine < length) {
          let q = scanLine;
          let closeSpaces = 0;
          while (q < length && markdown.charAt(q) === " " && closeSpaces < 4) {
            q += 1;
            closeSpaces += 1;
          }
          let closeRun = 0;
          if (closeSpaces <= 3 && q < length && markdown.charAt(q) === ch) {
            while (
              q + closeRun < length &&
              markdown.charAt(q + closeRun) === ch
            ) {
              closeRun += 1;
            }
          }
          let le = q + closeRun;
          while (le < length && markdown.charAt(le) !== "\n") le += 1;
          const rest = markdown.slice(q + closeRun, le).trim();
          if (closeRun >= run && rest.length === 0) {
            closed = true;
            closeLineStart = scanLine;
            closeEnd = le < length ? le + 1 : le;
            break;
          }
          if (le >= length) break;
          scanLine = le + 1;
        }

        if (language === "logic") {
          const sourceEnd = closed ? closeLineStart : length;
          fences.push({
            index: fences.length,
            start: lineStart,
            end: closed ? closeEnd : length,
            source: markdown.slice(openerEnd, sourceEnd),
            closed,
            info,
          });
        }
        if (!closed) break;
        lineStart = closeEnd;
        continue;
      }
    }
    const nextLine = markdown.indexOf("\n", lineStart);
    if (nextLine < 0) break;
    lineStart = nextLine + 1;
  }

  return fences;
}

export interface ValidateLogicBlocksOptions extends LogicBudgetOptions {
  maxDiagnostics?: number;
}

export interface ValidateLogicBlocksResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  functions: string[];
  fences: number;
}

/**
 * Compile/validate all `logic` fenced blocks in a Markdown answer without
 * executing anything. Later duplicates/max-funcs merge exactly like runtime.
 */
export function validateLogicBlocks(
  markdown: string,
  options: ValidateLogicBlocksOptions = {},
): ValidateLogicBlocksResult {
  const fences = extractLogicFences(markdown);
  const registry = new LogicRegistry({
    ...(options.maxLogicBlockBytes !== undefined
      ? { maxLogicBlockBytes: options.maxLogicBlockBytes }
      : {}),
    ...(options.maxLogicFuncs !== undefined
      ? { maxLogicFuncs: options.maxLogicFuncs }
      : {}),
    ...(options.maxLogicFuncNodes !== undefined
      ? { maxLogicFuncNodes: options.maxLogicFuncNodes }
      : {}),
    ...(options.maxLogicSteps !== undefined
      ? { maxLogicSteps: options.maxLogicSteps }
      : {}),
    ...(options.maxLogicCallDepth !== undefined
      ? { maxLogicCallDepth: options.maxLogicCallDepth }
      : {}),
    ...(options.maxCanvasOps !== undefined
      ? { maxCanvasOps: options.maxCanvasOps }
      : {}),
    ...(options.maxDiagnostics !== undefined
      ? { maxDiagnostics: options.maxDiagnostics }
      : {}),
  });
  const collector = new DiagnosticCollector(
    typeof options.maxDiagnostics === "number" ? options.maxDiagnostics : 100,
  );
  let hasError = false;
  const addDiagnostic = (diagnostic: Diagnostic): void => {
    if (diagnostic.severity === "error") hasError = true;
    collector.add(diagnostic);
  };
  for (const fence of fences) {
    if (!fence.closed) {
      addDiagnostic(
        createDiagnostic(
          E_LOGIC_PARSE,
          "Unclosed logic fence at end of input",
          { detail: { index: fence.index, start: fence.start } },
        ),
      );
      continue;
    }
    const result = registry.registerBlock(fence.source, {
      key: `logic-${fence.index}`,
    });
    for (const diagnostic of result.diagnostics) addDiagnostic(diagnostic);
  }
  return {
    ok: !hasError,
    diagnostics: collector.list(),
    functions: registry.getFunctionNames(),
    fences: fences.length,
  };
}
