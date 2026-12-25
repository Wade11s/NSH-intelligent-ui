/**
 * Safe Canvas command recorder, validation and execution (SPEC §5.0).
 *
 * Logic `draw` functions run in the interpreter's `canvas` mode and may only
 * emit the six token-only drawing commands. This module re-validates those
 * commands (defence in depth for direct callers), normalizes them into a
 * stable shape, resolves theme token names through `token()` from `nsh`, and
 * replays the normalized command list onto an NSH `CanvasRenderingContext2D`.
 *
 * No raw colors, images, transforms, gradients or arbitrary context access
 * exist here: colors are theme token names (or `"none"` where allowed) and
 * every number is finite and range-checked.
 */

import { token, type CanvasRenderingContext2D } from "nsh";
import {
  createDiagnostic,
  type Diagnostic,
  type DiagnosticCode,
  E_CANVAS_BUDGET,
  W_CANVAS_INVALID,
} from "../protocol/diagnostics";
import {
  resolveLogicBudget,
  type LogicBudgetOptions,
} from "../logic/budget";
import type { LogicStateApi } from "../logic/interpreter";
import type { LogicRuntime } from "../logic/registry";
import type { CanvasRunner } from "../answer/types";

/** Theme color tokens a Canvas command may name (SPEC §6 semantic tokens). */
export const CANVAS_COLOR_TOKENS: readonly string[] = Object.freeze([
  "accent",
  "accent-foreground",
  "background",
  "border",
  "card",
  "card-foreground",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "destructive",
  "foreground",
  "input",
  "muted",
  "muted-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "ring",
  "secondary",
  "secondary-foreground",
  "sidebar",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-ring",
]);

const CANVAS_COLOR_TOKEN_SET = new Set<string>(CANVAS_COLOR_TOKENS);

export type CanvasTextSize = "xs" | "sm" | "base" | "lg";
export type CanvasTextWeight = "normal" | "medium" | "semibold" | "bold";

const TEXT_SIZE_VALUES: readonly CanvasTextSize[] = ["xs", "sm", "base", "lg"];
const TEXT_WEIGHT_VALUES: readonly CanvasTextWeight[] = [
  "normal",
  "medium",
  "semibold",
  "bold",
];

const TEXT_SIZE_PX: Readonly<Record<CanvasTextSize, number>> = {
  xs: 11,
  sm: 12,
  base: 14,
  lg: 17,
};

const TEXT_WEIGHT_NUM: Readonly<Record<CanvasTextWeight, number>> = {
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
};

export interface CanvasClearCommand {
  op: "clear";
  fill?: string;
}

export interface CanvasRectCommand {
  op: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
}

export interface CanvasLineCommand {
  op: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke?: string;
  strokeWidth?: number;
  dash?: number[];
}

export interface CanvasCircleCommand {
  op: "circle";
  cx: number;
  cy: number;
  r: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

export interface CanvasPathCommand {
  op: "path";
  points: Array<readonly [number, number]>;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  closed?: boolean;
}

export interface CanvasTextCommand {
  op: "text";
  x: number;
  y: number;
  text: string;
  fill: string;
  size?: CanvasTextSize;
  weight?: CanvasTextWeight;
}

export type CanvasDrawCommand =
  | CanvasClearCommand
  | CanvasRectCommand
  | CanvasLineCommand
  | CanvasCircleCommand
  | CanvasPathCommand
  | CanvasTextCommand;

export interface CanvasCommandError {
  code: DiagnosticCode;
  message: string;
  detail?: unknown;
}

export interface CanvasRecorderResult {
  ok: boolean;
  commands: CanvasDrawCommand[];
  diagnostics: Diagnostic[];
  error?: CanvasCommandError;
}

export interface CanvasRecorderOptions {
  /** Maximum commands per draw call (default 500, hard-capped at 500). */
  maxCanvasOps?: number;
  /** Optional diagnostic sink for recorder failures. */
  diagnostics?: (diagnostic: Diagnostic) => void;
  /** Node key used in diagnostics. */
  key?: string;
  /** Attribute used in diagnostics (default "draw"). */
  attr?: string;
}

export interface CanvasCommandValidation {
  ok: boolean;
  command?: CanvasDrawCommand;
  error?: CanvasCommandError;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** True when `value` is a theme token name accepted by Canvas commands. */
export function isCanvasColorToken(value: unknown): value is string {
  return typeof value === "string" && CANVAS_COLOR_TOKEN_SET.has(value);
}

/**
 * Resolve a theme token name to a concrete color string through `token()`.
 * Unknown names fall back to `foreground`/`background` so execution never
 * receives `undefined`.
 */
export function resolveCanvasColor(name: string): string {
  const key = isCanvasColorToken(name) ? name : "foreground";
  const read = (candidate: string): string | undefined => {
    try {
      const value = token(candidate as Parameters<typeof token>[0]);
      return typeof value === "string" && value.length > 0 ? value : undefined;
    } catch {
      return undefined;
    }
  };
  return (
    read(key) ??
    read("foreground") ??
    read("background") ??
    "transparent"
  );
}

class CanvasCommandInvalid extends Error {
  readonly detail?: unknown;
  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "CanvasCommandInvalid";
    this.detail = detail;
  }
}

function invalid(message: string, detail?: unknown): never {
  throw new CanvasCommandInvalid(message, detail);
}

function requireNumber(value: unknown, label: string, op: string): number {
  if (!isFiniteNumber(value)) {
    invalid(`${op}() ${label} must be a finite number`, { command: op, field: label });
  }
  return value;
}

function requireColor(
  value: unknown,
  key: "fill" | "stroke",
  op: string,
  allowNone: boolean,
): string {
  if (value === "none") {
    if (allowNone) return "none";
    invalid(`${op}() ${key} must be a theme token name`, {
      command: op,
      option: key,
    });
  }
  if (!isCanvasColorToken(value)) {
    invalid(`${op}() ${key} must be a theme token name`, {
      command: op,
      option: key,
    });
  }
  return value;
}

function requireStrokeWidth(value: unknown, op: string): number {
  if (!isFiniteNumber(value) || value < 1 || value > 8) {
    invalid(`${op}() strokeWidth must be 1-8`, { command: op, option: "strokeWidth" });
  }
  return value;
}

function requireRadius(value: unknown, op: string): number {
  if (!isFiniteNumber(value) || value < 0 || value > 24) {
    invalid(`${op}() radius must be 0-24`, { command: op, option: "radius" });
  }
  return value;
}

function collectOptions(
  raw: Record<string, unknown>,
  positional: readonly string[],
  optionKeys: readonly string[],
  op: string,
): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (hasOwn(raw, "opts")) {
    const opts = raw.opts;
    if (opts !== undefined) {
      if (!isPlainObject(opts)) {
        invalid(`${op}() options must be a plain object`, { command: op });
      }
      for (const key of Object.keys(opts)) {
        if (optionKeys.indexOf(key) < 0) {
          invalid(`${op}() option "${key}" is not allowed`, {
            command: op,
            option: key,
          });
        }
        options[key] = opts[key];
      }
    }
  }
  for (const key of Object.keys(raw)) {
    if (key === "op" || key === "opts") continue;
    if (positional.indexOf(key) >= 0) continue;
    if (optionKeys.indexOf(key) >= 0) {
      options[key] = raw[key];
      continue;
    }
    invalid(`${op}() option "${key}" is not allowed`, { command: op, option: key });
  }
  return options;
}

function normalizeOne(raw: unknown): CanvasDrawCommand {
  if (!isPlainObject(raw)) {
    invalid("Canvas command must be a plain object");
  }
  const op = raw.op;
  if (typeof op !== "string") {
    invalid("Canvas command is missing its op");
  }
  switch (op) {
    case "clear": {
      const options = collectOptions(raw, [], ["fill"], "clear");
      const command: CanvasClearCommand = { op: "clear" };
      if (hasOwn(options, "fill") && options.fill !== undefined) {
        command.fill = requireColor(options.fill, "fill", "clear", true);
      }
      return command;
    }
    case "rect": {
      const x = requireNumber(raw.x, "x", "rect");
      const y = requireNumber(raw.y, "y", "rect");
      const w = requireNumber(raw.w, "w", "rect");
      const h = requireNumber(raw.h, "h", "rect");
      const options = collectOptions(
        raw,
        ["x", "y", "w", "h"],
        ["fill", "stroke", "strokeWidth", "radius"],
        "rect",
      );
      const command: CanvasRectCommand = { op: "rect", x, y, w, h };
      if (hasOwn(options, "fill") && options.fill !== undefined) {
        command.fill = requireColor(options.fill, "fill", "rect", true);
      }
      if (hasOwn(options, "stroke") && options.stroke !== undefined) {
        command.stroke = requireColor(options.stroke, "stroke", "rect", true);
      }
      if (hasOwn(options, "strokeWidth") && options.strokeWidth !== undefined) {
        command.strokeWidth = requireStrokeWidth(options.strokeWidth, "rect");
      }
      if (hasOwn(options, "radius") && options.radius !== undefined) {
        command.radius = requireRadius(options.radius, "rect");
      }
      return command;
    }
    case "line": {
      const x1 = requireNumber(raw.x1, "x1", "line");
      const y1 = requireNumber(raw.y1, "y1", "line");
      const x2 = requireNumber(raw.x2, "x2", "line");
      const y2 = requireNumber(raw.y2, "y2", "line");
      const options = collectOptions(
        raw,
        ["x1", "y1", "x2", "y2"],
        ["stroke", "strokeWidth", "dash"],
        "line",
      );
      const command: CanvasLineCommand = { op: "line", x1, y1, x2, y2 };
      if (hasOwn(options, "stroke") && options.stroke !== undefined) {
        command.stroke = requireColor(options.stroke, "stroke", "line", true);
      }
      if (hasOwn(options, "strokeWidth") && options.strokeWidth !== undefined) {
        command.strokeWidth = requireStrokeWidth(options.strokeWidth, "line");
      }
      if (hasOwn(options, "dash") && options.dash !== undefined) {
        const dash = options.dash;
        if (
          !Array.isArray(dash) ||
          dash.length > 64 ||
          dash.some((item) => !isFiniteNumber(item) || item < 0)
        ) {
          invalid("line() dash must be an array of non-negative numbers", {
            command: "line",
            option: "dash",
          });
        }
        command.dash = dash.slice();
      }
      return command;
    }
    case "circle": {
      const cx = requireNumber(raw.cx, "cx", "circle");
      const cy = requireNumber(raw.cy, "cy", "circle");
      const r = requireNumber(raw.r, "r", "circle");
      if (r < 0) {
        invalid("circle() r must be non-negative", { command: "circle", field: "r" });
      }
      const options = collectOptions(
        raw,
        ["cx", "cy", "r"],
        ["fill", "stroke", "strokeWidth"],
        "circle",
      );
      const command: CanvasCircleCommand = { op: "circle", cx, cy, r };
      if (hasOwn(options, "fill") && options.fill !== undefined) {
        command.fill = requireColor(options.fill, "fill", "circle", true);
      }
      if (hasOwn(options, "stroke") && options.stroke !== undefined) {
        command.stroke = requireColor(options.stroke, "stroke", "circle", true);
      }
      if (hasOwn(options, "strokeWidth") && options.strokeWidth !== undefined) {
        command.strokeWidth = requireStrokeWidth(options.strokeWidth, "circle");
      }
      return command;
    }
    case "path": {
      const points = raw.points;
      if (!Array.isArray(points) || points.length > 2048) {
        invalid("path() points must be an array (max 2048)", { command: "path" });
      }
      const normalizedPoints: Array<readonly [number, number]> = [];
      for (const point of points) {
        if (
          !Array.isArray(point) ||
          point.length !== 2 ||
          !isFiniteNumber(point[0]) ||
          !isFiniteNumber(point[1])
        ) {
          invalid("path() points must be [x, y] pairs", { command: "path" });
        }
        normalizedPoints.push([point[0], point[1]]);
      }
      const options = collectOptions(
        raw,
        ["points"],
        ["fill", "stroke", "strokeWidth", "closed"],
        "path",
      );
      const command: CanvasPathCommand = { op: "path", points: normalizedPoints };
      if (hasOwn(options, "fill") && options.fill !== undefined) {
        command.fill = requireColor(options.fill, "fill", "path", true);
      }
      if (hasOwn(options, "stroke") && options.stroke !== undefined) {
        command.stroke = requireColor(options.stroke, "stroke", "path", true);
      }
      if (hasOwn(options, "strokeWidth") && options.strokeWidth !== undefined) {
        command.strokeWidth = requireStrokeWidth(options.strokeWidth, "path");
      }
      if (hasOwn(options, "closed") && options.closed !== undefined) {
        if (typeof options.closed !== "boolean") {
          invalid("path() closed must be a boolean", { command: "path" });
        }
        command.closed = options.closed;
      }
      return command;
    }
    case "text": {
      const x = requireNumber(raw.x, "x", "text");
      const y = requireNumber(raw.y, "y", "text");
      const text = raw.text;
      if (typeof text !== "string" || text.length > 1024) {
        invalid("text() text must be a string (max 1024 chars)", { command: "text" });
      }
      const options = collectOptions(raw, ["x", "y", "text"], ["fill", "size", "weight"], "text");
      let fill = "foreground";
      if (hasOwn(options, "fill") && options.fill !== undefined) {
        fill = requireColor(options.fill, "fill", "text", false);
      }
      const command: CanvasTextCommand = { op: "text", x, y, text, fill };
      if (hasOwn(options, "size") && options.size !== undefined) {
        if (
          typeof options.size !== "string" ||
          TEXT_SIZE_VALUES.indexOf(options.size as CanvasTextSize) < 0
        ) {
          invalid("text() size must be xs|sm|base|lg", {
            command: "text",
            option: "size",
          });
        }
        command.size = options.size as CanvasTextSize;
      }
      if (hasOwn(options, "weight") && options.weight !== undefined) {
        if (
          typeof options.weight !== "string" ||
          TEXT_WEIGHT_VALUES.indexOf(options.weight as CanvasTextWeight) < 0
        ) {
          invalid("text() weight must be normal|medium|semibold|bold", {
            command: "text",
            option: "weight",
          });
        }
        command.weight = options.weight as CanvasTextWeight;
      }
      return command;
    }
    default:
      invalid(`Unknown Canvas command "${op}"`, { command: op });
  }
}

/** Validate and normalize one Canvas command (accepts nested `opts`). */
export function validateCanvasCommand(raw: unknown): CanvasCommandValidation {
  try {
    const command = normalizeOne(raw);
    return { ok: true, command };
  } catch (error) {
    if (error instanceof CanvasCommandInvalid) {
      return {
        ok: false,
        error: {
          code: W_CANVAS_INVALID,
          message: error.message,
          ...(error.detail !== undefined ? { detail: error.detail } : {}),
        },
      };
    }
    return {
      ok: false,
      error: {
        code: W_CANVAS_INVALID,
        message: error instanceof Error ? error.message : "Invalid Canvas command",
      },
    };
  }
}

function reportRecorderDiagnostic(
  options: CanvasRecorderOptions,
  code: DiagnosticCode,
  message: string,
  detail?: unknown,
): Diagnostic {
  const diagnostic = createDiagnostic(code, message, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    attr: options.attr ?? "draw",
    ...(detail !== undefined ? { detail } : {}),
  });
  if (typeof options.diagnostics === "function") {
    try {
      options.diagnostics(diagnostic);
    } catch {
      // Host diagnostic callbacks must never break Canvas recording.
    }
  }
  return diagnostic;
}

/**
 * Validate and normalize a whole command list atomically. Any invalid command
 * or exceeding `maxCanvasOps` discards all commands and returns a diagnostic.
 */
export function normalizeCanvasCommands(
  input: readonly unknown[],
  options: CanvasRecorderOptions = {},
): CanvasRecorderResult {
  const limit = resolveLogicBudget(
    options.maxCanvasOps !== undefined
      ? { maxCanvasOps: options.maxCanvasOps }
      : undefined,
  ).maxCanvasOps;
  const commands: CanvasDrawCommand[] = [];
  const diagnostics: Diagnostic[] = [];
  if (!Array.isArray(input)) {
    const diagnostic = reportRecorderDiagnostic(
      options,
      W_CANVAS_INVALID,
      "Canvas command list must be an array",
    );
    return {
      ok: false,
      commands: [],
      diagnostics: [diagnostic],
      error: { code: W_CANVAS_INVALID, message: diagnostic.message },
    };
  }
  for (let index = 0; index < input.length; index += 1) {
    if (commands.length + 1 > limit) {
      const diagnostic = reportRecorderDiagnostic(
        options,
        E_CANVAS_BUDGET,
        `Canvas draw exceeded maxCanvasOps (${limit})`,
        { limit, ops: index + 1 },
      );
      diagnostics.push(diagnostic);
      return {
        ok: false,
        commands: [],
        diagnostics,
        error: {
          code: E_CANVAS_BUDGET,
          message: diagnostic.message,
          ...(diagnostic.detail !== undefined ? { detail: diagnostic.detail } : {}),
        },
      };
    }
    const validated = validateCanvasCommand(input[index]);
    if (!validated.ok || validated.command === undefined) {
      const failure = validated.error ?? {
        code: W_CANVAS_INVALID,
        message: "Invalid Canvas command",
      };
      const diagnostic = reportRecorderDiagnostic(
        options,
        failure.code,
        failure.message,
        failure.detail,
      );
      diagnostics.push(diagnostic);
      return { ok: false, commands: [], diagnostics, error: failure };
    }
    commands.push(validated.command);
  }
  return { ok: true, commands, diagnostics };
}

/** Incremental command recorder (same validation/budget as the batch helper). */
export class CanvasRecorder {
  private readonly options: CanvasRecorderOptions;
  private readonly limit: number;
  private readonly commands: CanvasDrawCommand[] = [];
  private readonly diagnostics: Diagnostic[] = [];
  private failure: CanvasCommandError | undefined;

  constructor(options: CanvasRecorderOptions = {}) {
    this.options = options;
    this.limit = resolveLogicBudget(
      options.maxCanvasOps !== undefined
        ? { maxCanvasOps: options.maxCanvasOps }
        : undefined,
    ).maxCanvasOps;
  }

  get count(): number {
    return this.commands.length;
  }

  get failed(): boolean {
    return this.failure !== undefined;
  }

  record(command: unknown): boolean {
    if (this.failure !== undefined) return false;
    if (this.commands.length + 1 > this.limit) {
      const diagnostic = reportRecorderDiagnostic(
        this.options,
        E_CANVAS_BUDGET,
        `Canvas draw exceeded maxCanvasOps (${this.limit})`,
        { limit: this.limit, ops: this.commands.length + 1 },
      );
      this.diagnostics.push(diagnostic);
      this.failure = {
        code: E_CANVAS_BUDGET,
        message: diagnostic.message,
        ...(diagnostic.detail !== undefined ? { detail: diagnostic.detail } : {}),
      };
      return false;
    }
    const validated = validateCanvasCommand(command);
    if (!validated.ok || validated.command === undefined) {
      const failure = validated.error ?? {
        code: W_CANVAS_INVALID,
        message: "Invalid Canvas command",
      };
      const diagnostic = reportRecorderDiagnostic(
        this.options,
        failure.code,
        failure.message,
        failure.detail,
      );
      this.diagnostics.push(diagnostic);
      this.failure = failure;
      return false;
    }
    this.commands.push(validated.command);
    return true;
  }

  finish(): CanvasRecorderResult {
    if (this.failure !== undefined) {
      return {
        ok: false,
        commands: [],
        diagnostics: this.diagnostics.slice(),
        error: this.failure,
      };
    }
    return {
      ok: true,
      commands: this.commands.slice(),
      diagnostics: this.diagnostics.slice(),
    };
  }
}

export function createCanvasRecorder(options: CanvasRecorderOptions = {}): CanvasRecorder {
  return new CanvasRecorder(options);
}

export interface RunCanvasDrawOptions {
  runtime: LogicRuntime;
  draw: string;
  width: number;
  height: number;
  state?: LogicStateApi | Record<string, unknown>;
  key?: string;
  attr?: string;
  budget?: LogicBudgetOptions;
  maxCanvasOps?: number;
  diagnostics?: (diagnostic: Diagnostic) => void;
}

function failureResult(
  code: DiagnosticCode,
  message: string,
  options: {
    key?: string;
    attr?: string;
    detail?: unknown;
    diagnostics?: (diagnostic: Diagnostic) => void;
  },
): CanvasRecorderResult {
  const diagnostic = createDiagnostic(code, message, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    attr: options.attr ?? "draw",
    ...(options.detail !== undefined ? { detail: options.detail } : {}),
  });
  if (typeof options.diagnostics === "function") {
    try {
      options.diagnostics(diagnostic);
    } catch {
      // ignore sink failures
    }
  }
  return {
    ok: false,
    commands: [],
    diagnostics: [diagnostic],
    error: {
      code,
      message,
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
    },
  };
}

export interface RunCanvasDrawWithRunnerOptions {
  runner: CanvasRunner;
  draw: string;
  width: number;
  height: number;
  key?: string;
  attr?: string;
  maxCanvasOps?: number;
  diagnostics?: (diagnostic: Diagnostic) => void;
}

/**
 * Run a Canvas draw function through an answer-scoped runner (or any runner
 * with the same contract), validate its emitted commands, and return the
 * normalized frame result. Never throws.
 */
export function runCanvasDrawWithRunner(
  options: RunCanvasDrawWithRunnerOptions,
): CanvasRecorderResult {
  const attr = options.attr ?? "draw";
  const key = options.key;
  const name = typeof options.draw === "string" ? options.draw.trim() : "";
  if (name.length === 0) {
    return failureResult(W_CANVAS_INVALID, "Canvas draw prop must name a logic function", {
      ...(key !== undefined ? { key } : {}),
      attr,
      detail: { component: "Canvas", reason: "missing-or-invalid" },
      ...(options.diagnostics !== undefined ? { diagnostics: options.diagnostics } : {}),
    });
  }
  if (
    !isFiniteNumber(options.width) ||
    options.width <= 0 ||
    !isFiniteNumber(options.height) ||
    options.height <= 0
  ) {
    return failureResult(W_CANVAS_INVALID, "Canvas size must be positive and finite", {
      ...(key !== undefined ? { key } : {}),
      attr,
      detail: { component: "Canvas" },
      ...(options.diagnostics !== undefined ? { diagnostics: options.diagnostics } : {}),
    });
  }

  const outcome = options.runner(name, [options.width, options.height], {
    ...(key !== undefined ? { key } : {}),
    attr,
    ...(options.maxCanvasOps !== undefined
      ? { maxCanvasOps: options.maxCanvasOps }
      : {}),
  });

  if (!outcome.ok) {
    const primary = outcome.error;
    if (primary !== undefined && primary.code === "W_UNKNOWN_ACTION") {
      return failureResult(
        W_CANVAS_INVALID,
        `Canvas draw function "${name}" is not defined in a logic block`,
        {
          ...(key !== undefined ? { key } : {}),
          attr,
          detail: { component: "Canvas", function: name },
          ...(options.diagnostics !== undefined ? { diagnostics: options.diagnostics } : {}),
        },
      );
    }
    const diagnostics = outcome.diagnostics.slice();
    if (diagnostics.length === 0) {
      const code = (primary?.code ?? "W_LOGIC_ERROR") as DiagnosticCode;
      const message = primary?.message ?? `Canvas draw function "${name}" failed`;
      diagnostics.push(
        createDiagnostic(code, message, {
          ...(key !== undefined ? { key } : {}),
          attr,
          ...(primary?.detail !== undefined ? { detail: primary.detail } : {}),
        }),
      );
    }
    if (typeof options.diagnostics === "function") {
      for (const diagnostic of diagnostics) {
        try {
          options.diagnostics(diagnostic);
        } catch {
          // ignore sink failures
        }
      }
    }
    return {
      ok: false,
      commands: [],
      diagnostics,
      ...(primary !== undefined
        ? {
            error: {
              code: primary.code,
              message: primary.message,
              ...(primary.detail !== undefined ? { detail: primary.detail } : {}),
            },
          }
        : {}),
    };
  }

  const unknownHelper = outcome.diagnostics.find(
    (diagnostic) => diagnostic.code === "W_UNKNOWN_ACTION",
  );
  if (unknownHelper !== undefined) {
    return failureResult(
      W_CANVAS_INVALID,
      `Canvas draw function "${name}" calls an unknown function`,
      {
        ...(key !== undefined ? { key } : {}),
        attr,
        detail: {
          component: "Canvas",
          function: name,
          ...(unknownHelper.detail !== undefined ? { cause: unknownHelper.detail } : {}),
        },
        ...(options.diagnostics !== undefined ? { diagnostics: options.diagnostics } : {}),
      },
    );
  }

  const normalized = normalizeCanvasCommands(outcome.commands, {
    ...(options.maxCanvasOps !== undefined
      ? { maxCanvasOps: options.maxCanvasOps }
      : {}),
    ...(key !== undefined ? { key } : {}),
    attr,
    ...(options.diagnostics !== undefined ? { diagnostics: options.diagnostics } : {}),
  });
  if (!normalized.ok) return normalized;
  return {
    ok: true,
    commands: normalized.commands,
    diagnostics: [...outcome.diagnostics, ...normalized.diagnostics],
  };
}

/**
 * Execute one logic function in Canvas draw mode for a `width x height` box
 * and return the validated, normalized command list. Never throws; failures
 * are reported as diagnostics (W_CANVAS_INVALID / W_LOGIC_WRITE_IN_EXPR /
 * E_LOGIC_BUDGET / E_CANVAS_BUDGET / W_LOGIC_ERROR).
 */
export function runCanvasDraw(options: RunCanvasDrawOptions): CanvasRecorderResult {
  const runner: CanvasRunner = (name, args, runOptions = {}) => {
    const budget = {
      ...(options.budget ?? {}),
      ...(options.maxCanvasOps !== undefined
        ? { maxCanvasOps: options.maxCanvasOps }
        : {}),
      ...(runOptions.maxCanvasOps !== undefined
        ? { maxCanvasOps: runOptions.maxCanvasOps }
        : {}),
    };
    const result = options.runtime.invokeCanvas(name, args, {
      ...(options.state !== undefined ? { state: options.state } : {}),
      ...(runOptions.key !== undefined ? { key: runOptions.key } : {}),
      attr: runOptions.attr ?? options.attr ?? "draw",
      ...(Object.keys(budget).length > 0 ? { budget } : {}),
    });
    return {
      ok: result.ok,
      commands: result.commands,
      diagnostics: result.diagnostics,
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
  };
  return runCanvasDrawWithRunner({
    runner,
    draw: options.draw,
    width: options.width,
    height: options.height,
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.attr !== undefined ? { attr: options.attr } : {}),
    ...(options.maxCanvasOps !== undefined
      ? { maxCanvasOps: options.maxCanvasOps }
      : {}),
    ...(options.diagnostics !== undefined
      ? { diagnostics: options.diagnostics }
      : {}),
  });
}

export interface CanvasDrawSize {
  width: number;
  height: number;
}

function fillOrStrokePath(
  cx: CanvasRenderingContext2D,
  fill: string | undefined,
  stroke: string | undefined,
  strokeWidth: number | undefined,
): void {
  if (fill !== undefined && fill !== "none") {
    cx.fillStyle = resolveCanvasColor(fill);
    cx.fill();
  }
  if (stroke !== undefined && stroke !== "none") {
    cx.strokeStyle = resolveCanvasColor(stroke);
    cx.lineWidth = strokeWidth ?? 1;
    cx.stroke();
  }
}

function defaultFill(
  fill: string | undefined,
  stroke: string | undefined,
): string | undefined {
  if (fill !== undefined) return fill;
  return stroke === undefined ? "foreground" : undefined;
}

/**
 * Replay normalized commands onto an NSH Canvas 2D context. Colors are
 * resolved from theme tokens at execution time (so light/dark switches are
 * honored on the next redraw).
 */
export function executeCanvasCommands(
  cx: CanvasRenderingContext2D,
  commands: readonly CanvasDrawCommand[],
  size?: CanvasDrawSize,
): void {
  const width =
    size?.width ??
    (cx.canvas !== undefined && typeof cx.canvas.width === "number"
      ? cx.canvas.width
      : 0);
  const height =
    size?.height ??
    (cx.canvas !== undefined && typeof cx.canvas.height === "number"
      ? cx.canvas.height
      : 0);
  for (const command of commands) {
    switch (command.op) {
      case "clear": {
        cx.clearRect(0, 0, width, height);
        if (command.fill !== undefined && command.fill !== "none") {
          cx.fillStyle = resolveCanvasColor(command.fill);
          cx.fillRect(0, 0, width, height);
        }
        break;
      }
      case "rect": {
        const fill = defaultFill(command.fill, command.stroke);
        const stroke = command.stroke;
        const radius = command.radius ?? 0;
        if (radius > 0) {
          cx.beginPath();
          cx.roundRect(command.x, command.y, command.w, command.h, radius);
          fillOrStrokePath(cx, fill, stroke, command.strokeWidth);
        } else {
          if (fill !== undefined && fill !== "none") {
            cx.fillStyle = resolveCanvasColor(fill);
            cx.fillRect(command.x, command.y, command.w, command.h);
          }
          if (stroke !== undefined && stroke !== "none") {
            cx.strokeStyle = resolveCanvasColor(stroke);
            cx.lineWidth = command.strokeWidth ?? 1;
            cx.strokeRect(command.x, command.y, command.w, command.h);
          }
        }
        break;
      }
      case "line": {
        const stroke = command.stroke ?? "foreground";
        if (stroke === "none") break;
        cx.beginPath();
        cx.moveTo(command.x1, command.y1);
        cx.lineTo(command.x2, command.y2);
        cx.setLineDash(command.dash !== undefined ? command.dash.slice() : []);
        cx.strokeStyle = resolveCanvasColor(stroke);
        cx.lineWidth = command.strokeWidth ?? 1;
        cx.stroke();
        cx.setLineDash([]);
        break;
      }
      case "circle": {
        const fill = defaultFill(command.fill, command.stroke);
        const stroke = command.stroke;
        const paintsFill = fill !== undefined && fill !== "none";
        const paintsStroke = stroke !== undefined && stroke !== "none";
        if (!paintsFill && !paintsStroke) break;
        cx.beginPath();
        cx.arc(command.cx, command.cy, command.r, 0, Math.PI * 2);
        fillOrStrokePath(cx, fill, stroke, command.strokeWidth);
        break;
      }
      case "path": {
        if (command.points.length === 0) break;
        const fill = command.fill;
        const stroke =
          command.stroke === undefined && fill === undefined
            ? "foreground"
            : command.stroke;
        const paintsFill = fill !== undefined && fill !== "none";
        const paintsStroke = stroke !== undefined && stroke !== "none";
        if (!paintsFill && !paintsStroke) break;
        cx.beginPath();
        const first = command.points[0];
        cx.moveTo(first[0], first[1]);
        for (let index = 1; index < command.points.length; index += 1) {
          const point = command.points[index];
          cx.lineTo(point[0], point[1]);
        }
        if (command.closed === true) cx.closePath();
        fillOrStrokePath(cx, fill, stroke, command.strokeWidth);
        break;
      }
      case "text": {
        const weight = TEXT_WEIGHT_NUM[command.weight ?? "normal"];
        const size = TEXT_SIZE_PX[command.size ?? "base"];
        cx.font = `${weight} ${size}px sans-serif`;
        cx.fillStyle = resolveCanvasColor(command.fill);
        cx.fillText(command.text, command.x, command.y);
        break;
      }
    }
  }
}

