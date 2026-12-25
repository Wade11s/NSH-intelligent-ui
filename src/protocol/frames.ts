/**
 * Frame protocol codec for `iui/1` (SPEC §3.9).
 *
 * Frames are transport-agnostic JSON objects. `parseFrame` validates a JSON
 * string or plain object without ever throwing: malformed frames and unknown
 * frame types yield an `E_FRAME_INVALID` diagnostic (error for malformed,
 * info for unknown types); unknown fields are ignored with an info diagnostic.
 */

import {
  createDiagnostic,
  E_FRAME_INVALID,
  type Diagnostic,
  type DiagnosticInit,
} from "./diagnostics";
import { isValidNodeId } from "./ids";

export type FinishReason = "stop" | "length" | "abort" | "error";

const FINISH_REASONS: readonly FinishReason[] = ["stop", "length", "abort", "error"];

export function isFinishReason(value: unknown): value is FinishReason {
  return (
    typeof value === "string" &&
    (FINISH_REASONS as readonly string[]).indexOf(value) >= 0
  );
}

export interface AnswerUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface AnswerMeta {
  protocol?: string;
  id?: string;
  model?: string;
  tools?: unknown;
}

export interface AnswerMetaFrame {
  type: "answer.meta";
  protocol: string;
  id?: string;
  model?: string;
  tools?: unknown;
}

export interface AnswerDeltaFrame {
  type: "answer.delta";
  text: string;
}

export interface ReasoningDeltaFrame {
  type: "reasoning.delta";
  text: string;
}

export interface AnswerPatchFrame {
  type: "answer.patch";
  key: string;
  data?: unknown;
  error?: string;
}

export interface AnswerDoneFrame {
  type: "answer.done";
  finishReason: FinishReason;
  usage?: AnswerUsage;
}

export interface AnswerErrorFrame {
  type: "answer.error";
  code: string;
  message: string;
}

export type Frame =
  | AnswerMetaFrame
  | AnswerDeltaFrame
  | ReasoningDeltaFrame
  | AnswerPatchFrame
  | AnswerDoneFrame
  | AnswerErrorFrame;

export const FRAME_TYPES = [
  "answer.meta",
  "answer.delta",
  "reasoning.delta",
  "answer.patch",
  "answer.done",
  "answer.error",
] as const;

export type FrameType = (typeof FRAME_TYPES)[number];

export function isFrameType(value: unknown): value is FrameType {
  return (
    typeof value === "string" &&
    (FRAME_TYPES as readonly string[]).indexOf(value) >= 0
  );
}

const KNOWN_FIELDS: Record<FrameType, readonly string[]> = {
  "answer.meta": ["type", "protocol", "id", "model", "tools"],
  "answer.delta": ["type", "text"],
  "reasoning.delta": ["type", "text"],
  "answer.patch": ["type", "key", "data", "error"],
  "answer.done": ["type", "finishReason", "usage"],
  "answer.error": ["type", "code", "message"],
};

const MAX_DIAG_STRING = 64;
const MAX_DIAG_MESSAGE = 100;

function truncateText(value: string, max = MAX_DIAG_STRING): string {
  return value.length <= max ? value : value.slice(0, max);
}

function truncateMessage(message: string): string {
  return truncateText(message, MAX_DIAG_MESSAGE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function makeDiagnostic(
  message: string,
  init: DiagnosticInit = {},
): Diagnostic {
  return createDiagnostic(E_FRAME_INVALID, truncateMessage(message), init);
}

/** Extract the major version of an `iui/<major>[.<minor>]` protocol string. */
export function protocolMajor(protocol: string): string | undefined {
  const slash = protocol.indexOf("/");
  if (slash <= 0) return undefined;
  if (protocol.slice(0, slash) !== "iui") return undefined;
  const rest = protocol.slice(slash + 1);
  const dot = rest.indexOf(".");
  const major = dot >= 0 ? rest.slice(0, dot) : rest;
  return major.length > 0 ? major : undefined;
}

function parseUsage(value: unknown): AnswerUsage | undefined | null {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const usage: AnswerUsage = {};
  if (value.inputTokens !== undefined) {
    if (
      typeof value.inputTokens !== "number" ||
      !Number.isFinite(value.inputTokens) ||
      value.inputTokens < 0
    ) {
      return null;
    }
    usage.inputTokens = value.inputTokens;
  }
  if (value.outputTokens !== undefined) {
    if (
      typeof value.outputTokens !== "number" ||
      !Number.isFinite(value.outputTokens) ||
      value.outputTokens < 0
    ) {
      return null;
    }
    usage.outputTokens = value.outputTokens;
  }
  return usage;
}

export interface ParseFrameResult {
  /** True when a known, well-formed Frame was produced. */
  readonly ok: boolean;
  /** The normalized Frame (known fields only) when `ok` is true. */
  readonly frame?: Frame;
  /** The first diagnostic, if any (primary error when `ok` is false). */
  readonly diagnostic?: Diagnostic;
  /** Every diagnostic produced while parsing this frame (never empty when `ok` is false). */
  readonly diagnostics: Diagnostic[];
}

function failure(
  severity: "error" | "info",
  message: string,
  detail?: unknown,
): ParseFrameResult {
  const diagnostic = makeDiagnostic(message, {
    severity,
    ...(detail !== undefined ? { detail } : {}),
  });
  return { ok: false, diagnostic, diagnostics: [diagnostic] };
}

function unknownFields(
  record: Record<string, unknown>,
  type: FrameType,
): string[] {
  const allowed = KNOWN_FIELDS[type];
  const extras: string[] = [];
  for (const key of Object.keys(record)) {
    if (allowed.indexOf(key) < 0) extras.push(key);
  }
  return extras;
}

function fieldDiagnostic(
  diagnostics: Diagnostic[],
  message: string,
  detail?: unknown,
): Diagnostic {
  const diagnostic = makeDiagnostic(message, {
    ...(detail !== undefined ? { detail } : {}),
  });
  diagnostics.push(diagnostic);
  return diagnostic;
}

/**
 * Parse and validate a Frame from either a JSON string or an already-decoded
 * value. Never throws. Malformed input yields `ok: false` with an
 * `E_FRAME_INVALID` error diagnostic; unknown frame types yield `ok: false`
 * with an `E_FRAME_INVALID` info diagnostic; unknown fields are ignored with
 * an info diagnostic while the frame is still accepted.
 */
export function parseFrame(input: unknown): ParseFrameResult {
  try {
    return parseFrameValue(input);
  } catch (error) {
    let reason = "unknown error";
    try {
      if (error instanceof Error && typeof error.message === "string") {
        reason = error.message;
      } else if (typeof error === "string") {
        reason = error;
      }
    } catch {
      reason = "unknown error";
    }
    const diagnostic = makeDiagnostic(
      `Frame parsing failed: ${truncateText(reason, 48)}`,
      { detail: { reason: truncateText(reason, MAX_DIAG_STRING) } },
    );
    return { ok: false, diagnostic, diagnostics: [diagnostic] };
  }
}

function parseFrameValue(input: unknown): ParseFrameResult {
  let value: unknown = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      return failure(
        "error",
        `Invalid frame JSON: ${truncateText(input, 40)}`,
        { raw: truncateText(input, MAX_DIAG_STRING) },
      );
    }
  }

  if (!isRecord(value)) {
    return failure("error", "Frame must be a JSON object", {
      valueType: value === null ? "null" : typeof value,
    });
  }

  const typeValue = value.type;
  if (typeof typeValue !== "string") {
    return failure("error", "Frame requires a string type", {
      typeType: typeof typeValue,
    });
  }

  if (!isFrameType(typeValue)) {
    return failure(
      "info",
      `Unknown frame type "${truncateText(typeValue, 48)}" ignored`,
      { type: truncateText(typeValue, MAX_DIAG_STRING) },
    );
  }

  const diagnostics: Diagnostic[] = [];
  const extras = unknownFields(value, typeValue);
  if (extras.length > 0) {
    const shown = extras
      .slice(0, 4)
      .map((name) => truncateText(name, 24))
      .join(", ");
    diagnostics.push(
      makeDiagnostic(`Unknown frame fields ignored: ${shown}`, {
        severity: "info",
        detail: {
          type: typeValue,
          fields: extras.slice(0, 8).map((name) => truncateText(name, MAX_DIAG_STRING)),
          count: extras.length,
        },
      }),
    );
  }

  let frame: Frame | undefined;
  let error: Diagnostic | undefined;

  switch (typeValue) {
    case "answer.meta": {
      if (typeof value.protocol !== "string") {
        error = fieldDiagnostic(
          diagnostics,
          "answer.meta requires a string protocol",
        );
        break;
      }
      const protocol = value.protocol;
      if (protocolMajor(protocol) !== "1") {
        diagnostics.push(
          makeDiagnostic(
            `Unsupported protocol "${truncateText(protocol, 48)}"; parsing as iui/1`,
            {
              severity: "info",
              detail: { protocol: truncateText(protocol, MAX_DIAG_STRING) },
            },
          ),
        );
      }
      if (value.id !== undefined && typeof value.id !== "string") {
        error = fieldDiagnostic(diagnostics, "answer.meta.id must be a string");
        break;
      }
      if (value.model !== undefined && typeof value.model !== "string") {
        error = fieldDiagnostic(diagnostics, "answer.meta.model must be a string");
        break;
      }
      const meta: AnswerMetaFrame = { type: "answer.meta", protocol };
      if (typeof value.id === "string") meta.id = value.id;
      if (typeof value.model === "string") meta.model = value.model;
      if (value.tools !== undefined) meta.tools = value.tools;
      frame = meta;
      break;
    }
    case "answer.delta": {
      if (typeof value.text !== "string") {
        error = fieldDiagnostic(
          diagnostics,
          "answer.delta requires a string text",
        );
        break;
      }
      frame = { type: "answer.delta", text: value.text };
      break;
    }
    case "reasoning.delta": {
      if (typeof value.text !== "string") {
        error = fieldDiagnostic(
          diagnostics,
          "reasoning.delta requires a string text",
        );
        break;
      }
      frame = { type: "reasoning.delta", text: value.text };
      break;
    }
    case "answer.patch": {
      if (typeof value.key !== "string" || !isValidNodeId(value.key)) {
        error = fieldDiagnostic(
          diagnostics,
          "answer.patch requires a valid string key",
        );
        break;
      }
      if (value.error !== undefined && typeof value.error !== "string") {
        error = fieldDiagnostic(
          diagnostics,
          "answer.patch.error must be a string",
        );
        break;
      }
      const hasData = Object.prototype.hasOwnProperty.call(value, "data");
      const hasError = value.error !== undefined;
      if (!hasData && !hasError) {
        error = fieldDiagnostic(
          diagnostics,
          "answer.patch requires data or error",
        );
        break;
      }
      const patch: AnswerPatchFrame = { type: "answer.patch", key: value.key };
      if (hasData) patch.data = value.data;
      if (hasError) patch.error = value.error as string;
      frame = patch;
      break;
    }
    case "answer.done": {
      if (!isFinishReason(value.finishReason)) {
        error = fieldDiagnostic(
          diagnostics,
          "answer.done requires finishReason stop|length|abort|error",
        );
        break;
      }
      const usage = parseUsage(value.usage);
      if (usage === null) {
        error = fieldDiagnostic(
          diagnostics,
          "answer.done usage must contain numeric tokens",
        );
        break;
      }
      const done: AnswerDoneFrame = {
        type: "answer.done",
        finishReason: value.finishReason,
      };
      if (usage !== undefined) done.usage = usage;
      frame = done;
      break;
    }
    case "answer.error": {
      if (
        typeof value.code !== "string" ||
        typeof value.message !== "string"
      ) {
        error = fieldDiagnostic(
          diagnostics,
          "answer.error requires string code and message",
        );
        break;
      }
      frame = {
        type: "answer.error",
        code: value.code,
        message: value.message,
      };
      break;
    }
  }

  if (error !== undefined || frame === undefined) {
    const primary =
      error ??
      makeDiagnostic("Frame could not be parsed");
    if (error === undefined) diagnostics.push(primary);
    return { ok: false, diagnostic: primary, diagnostics };
  }

  const result: ParseFrameResult = {
    ok: true,
    frame,
    diagnostics,
  };
  if (diagnostics.length > 0) {
    return {
      ok: true,
      frame,
      diagnostic: diagnostics[0],
      diagnostics,
    };
  }
  return result;
}

/** Serialize a Frame as a single JSON object (the SSE `data:` payload). */
export function encodeFrame(frame: Frame): string {
  return JSON.stringify(frame);
}
