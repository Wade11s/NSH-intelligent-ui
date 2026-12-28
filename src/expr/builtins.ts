/**
 * Allowlisted pure functions for IU-Expr (SPEC §3.4).
 *
 * Every helper is total: invalid input, NaN, divide-by-zero, and out-of-range
 * values degrade to `undefined` and report one `W_EXPR_EVAL` diagnostic via
 * the supplied reporter. Functions never throw and never touch host globals.
 */

import { MATH_METHOD_NAMES } from "./security";

export type BuiltinReport = (message: string, detail?: unknown) => void;

export const BUILTIN_MAX_OUTPUT_LENGTH = 4096;
export const BUILTIN_MAX_ELEMENTS = 256;
export const BUILTIN_MAX_DEPTH = 16;

export interface BuiltinLimits {
  spendSteps(count?: number): void;
  maxOutputLength: number;
  maxElements: number;
  maxDepth: number;
}

export const DEFAULT_BUILTIN_LIMITS: BuiltinLimits = {
  spendSteps: () => {},
  maxOutputLength: BUILTIN_MAX_OUTPUT_LENGTH,
  maxElements: BUILTIN_MAX_ELEMENTS,
  maxDepth: BUILTIN_MAX_DEPTH,
};

export const BUILTIN_FUNCTION_NAMES: readonly string[] = [
  "round",
  "floor",
  "ceil",
  "abs",
  "min",
  "max",
  "clamp",
  "format",
  "percent",
  "len",
  "join",
  "lower",
  "upper",
  "str",
  "num",
  "not",
];

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function truthy(value: unknown): boolean {
  if (value === false || value === null || value === undefined) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  return true;
}

function arrayElementValue(
  arr: readonly unknown[],
  index: number,
  report: BuiltinReport | undefined,
): { ok: boolean; value: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(arr, String(index));
  if (descriptor === undefined) return { ok: true, value: undefined };
  if (!("value" in descriptor)) {
    report?.(`Accessor property "${String(index)}" cannot be read in an expression`);
    return { ok: false, value: undefined };
  }
  return { ok: true, value: descriptor.value };
}

function stringifyPlain(
  value: unknown,
  depth: number,
  seen: Set<object>,
  limits: BuiltinLimits,
  report?: BuiltinReport,
): string | undefined {
  if (depth > limits.maxDepth) {
    report?.("Value is nested too deeply to stringify");
    return undefined;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      report?.("Cyclic value cannot be converted to string");
      return undefined;
    }
    seen.add(value);
    const parts: string[] = [];
    let length = 0;
    const limit = Math.min(value.length, limits.maxElements + 1);
    for (let i = 0; i < limit; i++) {
      if (i >= limits.maxElements) {
        report?.(`Array exceeds the ${limits.maxElements}-element limit`);
        seen.delete(value);
        return undefined;
      }
      limits.spendSteps(1);
      const element = arrayElementValue(value, i, report);
      if (!element.ok) {
        seen.delete(value);
        return undefined;
      }
      const item = element.value;
      let rendered: string;
      if (item === null || item === undefined) {
        rendered = "null";
      } else {
        const next = stringifyPlain(item, depth + 1, seen, limits, report);
        if (next === undefined) {
          seen.delete(value);
          return undefined;
        }
        rendered = next;
      }
      if (i > 0) length += 1;
      length += rendered.length;
      if (length > limits.maxOutputLength) {
        report?.(`String output exceeds ${limits.maxOutputLength} characters`);
        seen.delete(value);
        return undefined;
      }
      parts.push(rendered);
    }
    seen.delete(value);
    return `[${parts.join(",")}]`;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) {
      report?.("Cyclic value cannot be converted to string");
      return undefined;
    }
    seen.add(value);
    const keys = Object.keys(value);
    if (keys.length > limits.maxElements) {
      report?.(`Object exceeds the ${limits.maxElements}-property limit`);
      seen.delete(value);
      return undefined;
    }
    const parts: string[] = [];
    let length = 2;
    for (let i = 0; i < keys.length; i++) {
      limits.spendSteps(1);
      const key = keys[i];
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        seen.delete(value);
        report?.("Accessor properties cannot be stringified");
        return undefined;
      }
      const rendered = stringifyPlain(descriptor.value, depth + 1, seen, limits, report);
      if (rendered === undefined) {
        seen.delete(value);
        return undefined;
      }
      const piece = `${JSON.stringify(key)}:${rendered}`;
      if (i > 0) length += 1;
      length += piece.length;
      if (length > limits.maxOutputLength) {
        report?.(`String output exceeds ${limits.maxOutputLength} characters`);
        seen.delete(value);
        return undefined;
      }
      parts.push(piece);
    }
    seen.delete(value);
    return `{${parts.join(",")}}`;
  }
  if (typeof value === "string") {
    if (value.length > limits.maxOutputLength) {
      report?.(`String exceeds ${limits.maxOutputLength} characters`);
      return undefined;
    }
    return JSON.stringify(value);
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  return undefined;
}

/**
 * Deterministic string conversion without invoking user getters, `toJSON`, or
 * `Object.prototype.toString`. Returns `undefined` for unsupported values.
 * Array/object traversal spends budget steps and enforces depth, element, and
 * output-length limits plus cycle guards.
 */
export function safeToString(
  value: unknown,
  report?: BuiltinReport,
  limits: BuiltinLimits = DEFAULT_BUILTIN_LIMITS,
  seen: Set<object> = new Set<object>(),
  depth = 0,
): string | undefined {
  if (depth > limits.maxDepth) {
    report?.("Value is nested too deeply to stringify");
    return undefined;
  }
  if (typeof value === "string") {
    if (value.length > limits.maxOutputLength) {
      report?.(`String exceeds ${limits.maxOutputLength} characters`);
      return undefined;
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      report?.("Cannot convert a non-finite number to string");
      return undefined;
    }
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === null) return "null";
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      report?.("Cyclic value cannot be converted to string");
      return undefined;
    }
    seen.add(value);
    const parts: string[] = [];
    let length = 0;
    const limit = Math.min(value.length, limits.maxElements + 1);
    for (let i = 0; i < limit; i++) {
      if (i >= limits.maxElements) {
        report?.(`Array exceeds the ${limits.maxElements}-element limit`);
        seen.delete(value);
        return undefined;
      }
      limits.spendSteps(1);
      const element = arrayElementValue(value, i, report);
      if (!element.ok) {
        seen.delete(value);
        return undefined;
      }
      const item = element.value;
      let rendered: string;
      if (item === null || item === undefined) {
        rendered = "";
      } else {
        const next = safeToString(item, report, limits, seen, depth + 1);
        if (next === undefined) {
          seen.delete(value);
          return undefined;
        }
        rendered = next;
      }
      if (i > 0) length += 1;
      length += rendered.length;
      if (length > limits.maxOutputLength) {
        report?.(`String output exceeds ${limits.maxOutputLength} characters`);
        seen.delete(value);
        return undefined;
      }
      parts.push(rendered);
    }
    seen.delete(value);
    return parts.join(",");
  }
  if (isPlainObject(value)) {
    const rendered = stringifyPlain(value, depth, seen, limits, report);
    if (rendered === undefined) {
      report?.("Cannot convert this object to string");
      return undefined;
    }
    return rendered;
  }
  report?.("Cannot convert value to string");
  return undefined;
}

function expectArgCount(
  name: string,
  args: readonly unknown[],
  min: number,
  max: number,
  report: BuiltinReport,
): boolean {
  if (args.length < min || args.length > max) {
    const expected = min === max ? `${min}` : `${min}-${max}`;
    report(`Function "${name}" expects ${expected} argument(s), got ${args.length}`);
    return false;
  }
  return true;
}

function numberArg(
  name: string,
  value: unknown,
  report: BuiltinReport,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    report(`Function "${name}" expects a finite number`);
    return undefined;
  }
  return value;
}

function digitsArg(
  name: string,
  value: unknown,
  report: BuiltinReport,
): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Math.floor(value) !== value ||
    value < 0 ||
    value > 10
  ) {
    report(`Function "${name}" expects digits as an integer from 0 to 10`);
    return undefined;
  }
  return value;
}

function finiteResult(
  name: string,
  value: number,
  report: BuiltinReport,
): number | undefined {
  if (!Number.isFinite(value)) {
    report(`Function "${name}" produced a non-finite result (NaN or out of range)`);
    return undefined;
  }
  return value === 0 ? 0 : value;
}

function stringArg(
  name: string,
  value: unknown,
  report: BuiltinReport,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    report(`Function "${name}" expects a string`);
    return undefined;
  }
  return value;
}

type BuiltinImpl = (
  args: readonly unknown[],
  report: BuiltinReport,
  limits: BuiltinLimits,
) => unknown;

const roundImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("round", args, 1, 2, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("round", args[0], report);
  if (x === undefined) return undefined;
  const digits = args.length === 2 ? digitsArg("round", args[1], report) : 0;
  if (digits === undefined) return undefined;
  const factor = Math.pow(10, digits);
  return finiteResult("round", Math.round(x * factor) / factor, report);
};

const floorImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("floor", args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("floor", args[0], report);
  if (x === undefined) return undefined;
  return finiteResult("floor", Math.floor(x), report);
};

const ceilImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("ceil", args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("ceil", args[0], report);
  if (x === undefined) return undefined;
  return finiteResult("ceil", Math.ceil(x), report);
};

const absImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("abs", args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("abs", args[0], report);
  if (x === undefined) return undefined;
  return finiteResult("abs", Math.abs(x), report);
};

const minMaxImpl = (name: "min" | "max"): BuiltinImpl => (args, report) => {
  if (args.length < 1 || args.length > 64) {
    report(`Function "${name}" expects between 1 and 64 arguments`);
    return undefined;
  }
  let best: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) return undefined;
    const value = numberArg(name, arg, report);
    if (value === undefined) return undefined;
    if (best === undefined) {
      best = value;
    } else if (name === "min" ? value < best : value > best) {
      best = value;
    }
  }
  return best;
};

const clampImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("clamp", args, 3, 3, report)) return undefined;
  if (args[0] === undefined || args[1] === undefined || args[2] === undefined) {
    return undefined;
  }
  const x = numberArg("clamp", args[0], report);
  const min = numberArg("clamp", args[1], report);
  const max = numberArg("clamp", args[2], report);
  if (x === undefined || min === undefined || max === undefined) return undefined;
  if (min > max) {
    report("Function \"clamp\" requires min <= max");
    return undefined;
  }
  return finiteResult("clamp", Math.min(max, Math.max(min, x)), report);
};

const formatImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("format", args, 1, 2, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("format", args[0], report);
  if (x === undefined) return undefined;
  const digits = args.length === 2 ? digitsArg("format", args[1], report) : 0;
  if (digits === undefined) return undefined;
  try {
    return x.toFixed(digits);
  } catch {
    report("Function \"format\" could not format the number");
    return undefined;
  }
};

const percentImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("percent", args, 1, 2, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("percent", args[0], report);
  if (x === undefined) return undefined;
  const digits = args.length === 2 ? digitsArg("percent", args[1], report) : 0;
  if (digits === undefined) return undefined;
  const scaled = finiteResult("percent", x * 100, report);
  if (scaled === undefined) return undefined;
  try {
    return `${scaled.toFixed(digits)}%`;
  } catch {
    report("Function \"percent\" could not format the number");
    return undefined;
  }
};

const lenImpl: BuiltinImpl = (args, report, limits) => {
  if (!expectArgCount("len", args, 1, 1, report)) return undefined;
  const value = args[0];
  if (value === undefined) return undefined;
  if (value === null) return 0;
  if (typeof value === "string" || Array.isArray(value)) return value.length;
  if (isPlainObject(value)) {
    // Object.keys is O(properties): charge enumeration work against the active
    // budget so looping len() on a large object aborts locally instead of
    // running into the host's native JS-call watchdog.
    const keys = Object.keys(value);
    limits.spendSteps(Math.ceil(keys.length / 16));
    return keys.length;
  }
  report("Function \"len\" expects a string, array, or plain object");
  return undefined;
};

const joinImpl: BuiltinImpl = (args, report, limits) => {
  if (!expectArgCount("join", args, 1, 2, report)) return undefined;
  const arr = args[0];
  if (arr === undefined) return undefined;
  if (!Array.isArray(arr)) {
    report("Function \"join\" expects an array");
    return undefined;
  }
  let separator = ",";
  if (args.length === 2) {
    if (args[1] === undefined) return undefined;
    if (typeof args[1] !== "string") {
      report("Function \"join\" expects a string separator");
      return undefined;
    }
    separator = args[1];
  }
  if (separator.length > limits.maxOutputLength) {
    report(`Function "join" separator exceeds ${limits.maxOutputLength} characters`);
    return undefined;
  }
  const seen = new Set<object>();
  seen.add(arr);
  const parts: string[] = [];
  let length = 0;
  const limit = Math.min(arr.length, limits.maxElements + 1);
  for (let i = 0; i < limit; i++) {
    if (i >= limits.maxElements) {
      report(`Function "join" array exceeds ${limits.maxElements} elements`);
      return undefined;
    }
    limits.spendSteps(1);
    const element = arrayElementValue(arr, i, report);
    if (!element.ok) return undefined;
    const item = element.value;
    let rendered: string;
    if (item === null || item === undefined) {
      rendered = "";
    } else {
      const next = safeToString(item, report, limits, seen, 0);
      if (next === undefined) return undefined;
      rendered = next;
    }
    if (i > 0) length += separator.length;
    length += rendered.length;
    if (length > limits.maxOutputLength) {
      report(`Function "join" output exceeds ${limits.maxOutputLength} characters`);
      return undefined;
    }
    parts.push(rendered);
  }
  return parts.join(separator);
};

function caseConvertImpl(
  fnName: "lower" | "upper",
  args: readonly unknown[],
  report: BuiltinReport,
  limits: BuiltinLimits,
  convert: (s: string) => string,
): string | undefined {
  if (!expectArgCount(fnName, args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const s = stringArg(fnName, args[0], report);
  if (s === undefined) return undefined;
  if (s.length > limits.maxOutputLength) {
    report(`Function "${fnName}" input exceeds ${limits.maxOutputLength} characters`);
    return undefined;
  }
  limits.spendSteps(Math.max(1, Math.ceil(s.length / 256)));
  const out = convert(s);
  if (out.length > limits.maxOutputLength) {
    report(`Function "${fnName}" output exceeds ${limits.maxOutputLength} characters`);
    return undefined;
  }
  return out;
}

const lowerImpl: BuiltinImpl = (args, report, limits) =>
  caseConvertImpl("lower", args, report, limits, (s) => s.toLowerCase());

const upperImpl: BuiltinImpl = (args, report, limits) =>
  caseConvertImpl("upper", args, report, limits, (s) => s.toUpperCase());

const strImpl: BuiltinImpl = (args, report, limits) => {
  if (!expectArgCount("str", args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  return safeToString(args[0], report, limits);
};

const numImpl: BuiltinImpl = (args, report, limits) => {
  if (!expectArgCount("num", args, 1, 1, report)) return undefined;
  const value = args[0];
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      report("Function \"num\" received a non-finite number");
      return undefined;
    }
    return value;
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null) return 0;
  if (typeof value === "string") {
    if (value.length > limits.maxOutputLength) {
      report(`Function "num" string exceeds ${limits.maxOutputLength} characters`);
      return undefined;
    }
    limits.spendSteps(Math.max(1, Math.ceil(value.length / 256)));
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      report("Function \"num\" cannot parse an empty string");
      return undefined;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      report("Function \"num\" could not parse the string as a number");
      return undefined;
    }
    return parsed;
  }
  report("Function \"num\" expects a number or numeric string");
  return undefined;
};

const notImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("not", args, 1, 1, report)) return undefined;
  return !truthy(args[0]);
};

const powImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("pow", args, 2, 2, report)) return undefined;
  if (args[0] === undefined || args[1] === undefined) return undefined;
  const base = numberArg("pow", args[0], report);
  const exp = numberArg("pow", args[1], report);
  if (base === undefined || exp === undefined) return undefined;
  return finiteResult("pow", Math.pow(base, exp), report);
};

const sqrtImpl: BuiltinImpl = (args, report) => {
  if (!expectArgCount("sqrt", args, 1, 1, report)) return undefined;
  if (args[0] === undefined) return undefined;
  const x = numberArg("sqrt", args[0], report);
  if (x === undefined) return undefined;
  if (x < 0) {
    report("Function \"sqrt\" received a negative number");
    return undefined;
  }
  return finiteResult("sqrt", Math.sqrt(x), report);
};

const BUILTINS = new Map<string, BuiltinImpl>();
BUILTINS.set("round", roundImpl);
BUILTINS.set("floor", floorImpl);
BUILTINS.set("ceil", ceilImpl);
BUILTINS.set("abs", absImpl);
BUILTINS.set("min", minMaxImpl("min"));
BUILTINS.set("max", minMaxImpl("max"));
BUILTINS.set("clamp", clampImpl);
BUILTINS.set("format", formatImpl);
BUILTINS.set("percent", percentImpl);
BUILTINS.set("len", lenImpl);
BUILTINS.set("join", joinImpl);
BUILTINS.set("lower", lowerImpl);
BUILTINS.set("upper", upperImpl);
BUILTINS.set("str", strImpl);
BUILTINS.set("num", numImpl);
BUILTINS.set("not", notImpl);

for (const method of MATH_METHOD_NAMES) {
  if (method === "round") BUILTINS.set("Math.round", roundImpl);
  else if (method === "floor") BUILTINS.set("Math.floor", floorImpl);
  else if (method === "ceil") BUILTINS.set("Math.ceil", ceilImpl);
  else if (method === "abs") BUILTINS.set("Math.abs", absImpl);
  else if (method === "min") BUILTINS.set("Math.min", minMaxImpl("min"));
  else if (method === "max") BUILTINS.set("Math.max", minMaxImpl("max"));
  else if (method === "pow") BUILTINS.set("Math.pow", powImpl);
  else if (method === "sqrt") BUILTINS.set("Math.sqrt", sqrtImpl);
}

export function isBuiltinFunctionName(name: string): boolean {
  return BUILTINS.has(name);
}

export function callBuiltinFunction(
  name: string,
  args: readonly unknown[],
  report: BuiltinReport,
  limits: BuiltinLimits = DEFAULT_BUILTIN_LIMITS,
): unknown {
  const impl = BUILTINS.get(name);
  if (impl === undefined) {
    report(`Unknown function "${name}"`);
    return undefined;
  }
  try {
    return impl(args, report, limits);
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      (error as { name?: unknown }).name === "ExprBudgetError"
    ) {
      throw error;
    }
    report(`Function "${name}" failed`);
    return undefined;
  }
}

/** True when `allowFunctions` (if supplied) permits the exact builtin name. */
export function isBuiltinAllowed(
  name: string,
  allowFunctions: ReadonlySet<string> | null,
): boolean {
  if (allowFunctions === null) return true;
  return allowFunctions.has(name);
}

/** Convert an allowlist option into a set (or null meaning "all builtins"). */
export function normalizeAllowFunctions(
  allow: readonly string[] | undefined,
): ReadonlySet<string> | null {
  if (allow === undefined) return null;
  const set = new Set<string>();
  for (const name of allow) {
    if (typeof name === "string") set.add(name);
  }
  return set;
}
