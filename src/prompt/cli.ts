/**
 * Pure CLI core for `server/check.ts` (SPEC §7.4, IU-014).
 *
 * `runCheckCli(args, io)` never calls `process.exit` and never touches the
 * filesystem directly; `server/check.ts` injects Bun file/stdin readers.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import {
  checkAnswer,
  type CheckAnswerResult,
} from "./check";

export const CHECK_CLI_USAGE = `Usage: bun server/check.ts [options] <file.md|->

Statically validate an IUI answer document with checkAnswer.
No tools are called, no actions run, no state is written, and logic is never executed.

Options:
  --spec <json|builtin>  Component specs: "builtin" (default), inline JSON, or a JSON file
  --no-logic             Disable logic-block and Canvas draw validation
  --json                 Emit JSON (default; accepted for scripting clarity)
  -h, --help             Show this help

Output (stdout):
  JSON object { ok, diagnostics, stats }

Exit codes:
  0  no error-severity diagnostics (warnings are allowed)
  1  one or more error-severity diagnostics
  2  usage, IO, or spec parse error
`;

export interface CheckCliIo {
  readFile(path: string): string;
  readStdin(): string;
}

export interface CheckCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  ok?: boolean;
  report?: CheckAnswerResult;
}

type SpecInput = readonly ComponentSpec[] | Record<string, ComponentSpec>;

function fail(message: string): CheckCliResult {
  return {
    exitCode: 2,
    stdout: "",
    stderr: `${message}\n\n${CHECK_CLI_USAGE}`,
  };
}

function parseSpecJson(text: string, sourceLabel: string): SpecInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${sourceLabel}: ${message}`);
  }
  if (Array.isArray(parsed)) {
    return parsed as ComponentSpec[];
  }
  if (parsed !== null && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.specs)) {
      return record.specs as ComponentSpec[];
    }
    return record as Record<string, ComponentSpec>;
  }
  throw new Error(`Specs in ${sourceLabel} must be a JSON array or object`);
}

function resolveSpecs(
  specArg: string | undefined,
  io: Partial<CheckCliIo> | undefined,
): SpecInput | undefined {
  if (specArg === undefined || specArg === "builtin") return undefined;
  const trimmed = specArg.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return parseSpecJson(trimmed, "--spec");
  }
  if (io?.readFile === undefined) {
    throw new Error(`Cannot read spec file "${specArg}": no file reader configured`);
  }
  let text: string;
  try {
    text = io.readFile(specArg);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read spec file "${specArg}": ${message}`);
  }
  return parseSpecJson(text, specArg);
}

/**
 * Run the check CLI over an argument list. Returns exit code + captured output;
 * callers decide how to write it and whether to set `process.exitCode`.
 */
export function runCheckCli(
  args: readonly string[],
  io?: Partial<CheckCliIo>,
): CheckCliResult {
  const list = Array.isArray(args) ? args.slice() : [];
  let specArg: string | undefined;
  let allowLogic = true;
  let fileArg: string | undefined;

  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === "--help" || arg === "-h") {
      return { exitCode: 0, stdout: CHECK_CLI_USAGE, stderr: "" };
    }
    if (arg === "--json") continue;
    if (arg === "--no-logic") {
      allowLogic = false;
      continue;
    }
    if (arg === "--spec") {
      if (i + 1 >= list.length) {
        return fail("Missing value for --spec");
      }
      specArg = list[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--spec=")) {
      const value = arg.slice("--spec=".length);
      if (value.length === 0) return fail("Missing value for --spec");
      specArg = value;
      continue;
    }
    if (arg === "--") {
      if (i + 1 >= list.length) return fail("Missing input file");
      if (fileArg !== undefined) return fail("Multiple input files are not supported");
      fileArg = list[i + 1];
      i += 1;
      if (i + 1 < list.length) return fail("Multiple input files are not supported");
      continue;
    }
    if (arg !== "-" && arg.startsWith("-")) {
      return fail(`Unknown option "${arg}"`);
    }
    if (fileArg !== undefined) {
      return fail("Multiple input files are not supported");
    }
    fileArg = arg;
  }

  if (fileArg === undefined) {
    return fail("Missing input file (use <file.md> or - for stdin)");
  }

  let specs: SpecInput | undefined;
  try {
    specs = resolveSpecs(specArg, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(message);
  }

  let markdown: string;
  if (fileArg === "-") {
    if (io?.readStdin === undefined) {
      return fail("Cannot read stdin: no stdin reader configured");
    }
    try {
      markdown = io.readStdin();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(`Failed to read stdin: ${message}`);
    }
  } else {
    if (io?.readFile === undefined) {
      return fail(`Cannot read "${fileArg}": no file reader configured`);
    }
    try {
      markdown = io.readFile(fileArg);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(`Failed to read "${fileArg}": ${message}`);
    }
  }

  let report: CheckAnswerResult;
  try {
    report = checkAnswer(markdown, {
      ...(specs !== undefined ? { specs } : {}),
      allowLogic,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(`Validation failed: ${message}`);
  }

  const ok = report.stats.valid;
  const payload = {
    ok,
    diagnostics: report.diagnostics,
    stats: report.stats,
  };
  return {
    exitCode: ok ? 0 : 1,
    stdout: `${JSON.stringify(payload, null, 2)}\n`,
    stderr: "",
    ok,
    report,
  };
}
