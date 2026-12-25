/**
 * JSONL trace recording and reading (SPEC §8.2, Trace format v1).
 *
 * Format:
 * - First line: `{ "type": "trace.header", "version": 1, "prompt", "model",
 *   "mode", "id" }`.
 * - Following lines: `{ "t": <ms offset>, ...frame }` for every Frame emitted
 *   to the client (including patches injected by the scheduler hook), plus one
 *   trailing `{ "t", "type": "trace.diagnostics", "diagnostics", "stats" }`
 *   line produced by the compiler/validation pass.
 *
 * Non-frame lines (`trace.header`, `trace.diagnostics`) are never replayed as
 * SSE frames. Trace ids are restricted to `/^[A-Za-z0-9_-]+$/` and resolved
 * strictly inside the trace directory to prevent path traversal.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isFrameType } from "../../src/protocol/frames.ts";

export const TRACE_ID_RE = /^[A-Za-z0-9_-]+$/;
export const TRACE_VERSION = 1;
export const TRACE_HEADER_TYPE = "trace.header";
export const TRACE_DIAGNOSTICS_TYPE = "trace.diagnostics";

export interface TraceHeader {
  type: "trace.header";
  version: 1;
  prompt: string;
  model: string;
  mode: string;
  id: string;
}

export interface TraceReadOk {
  ok: true;
  id: string;
  filePath: string;
  header: Record<string, unknown> | null;
  /** All timed (non-header) records in file order. */
  entries: Record<string, unknown>[];
  /** Timed records whose `type` is a real Frame type. */
  frames: Record<string, unknown>[];
  diagnostics: unknown[];
  stats: unknown;
}

export interface TraceReadError {
  ok: false;
  status: 400 | 404 | 500;
  error: string;
  message: string;
}

export type TraceReadOutcome = TraceReadOk | TraceReadError;

export function isValidTraceId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 128 && TRACE_ID_RE.test(id);
}

export function createTraceId(): string {
  return randomUUID().replace(/-/g, "");
}

function sanitizeTraceValue(
  value: unknown,
  seen: Set<object>,
  depth: number,
): unknown {
  if (value === null) return null;
  const type = typeof value;
  if (type === "string" || type === "boolean") return value;
  if (type === "number") return Number.isFinite(value) ? value : null;
  if (type === "bigint") return value.toString();
  if (type === "undefined" || type === "function" || type === "symbol") {
    return undefined;
  }
  if (type !== "object") return String(value);
  if (depth > 16) return "[MaxDepth]";
  const object = value as object;
  if (seen.has(object)) return "[Circular]";
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? value.toISOString() : null;
  }
  if (value instanceof Error) {
    return sanitizeTraceValue(
      { name: value.name, message: value.message },
      seen,
      depth + 1,
    );
  }
  if (Array.isArray(value)) {
    seen.add(object);
    const out: unknown[] = [];
    const limit = Math.min(value.length, 2000);
    for (let i = 0; i < limit; i++) {
      let item: unknown;
      try {
        item = sanitizeTraceValue(value[i], seen, depth + 1);
      } catch {
        item = "[Unserializable]";
      }
      out.push(item === undefined ? null : item);
    }
    if (value.length > limit) out.push("[Truncated]");
    seen.delete(object);
    return out;
  }
  if (value instanceof Map || value instanceof Set) {
    return `[${value.constructor.name}]`;
  }
  seen.add(object);
  const out: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(object);
  } catch {
    seen.delete(object);
    return "[Unserializable]";
  }
  let count = 0;
  for (const key of keys) {
    if (count >= 2000) {
      out["[Truncated]"] = true;
      break;
    }
    let item: unknown;
    try {
      item = sanitizeTraceValue(
        (object as Record<string, unknown>)[key],
        seen,
        depth + 1,
      );
    } catch {
      item = "[Unserializable]";
    }
    if (item !== undefined) {
      out[key] = item;
      count += 1;
    }
  }
  seen.delete(object);
  return out;
}

/**
 * Serialize a trace value to a single JSON line. Hostile values (circular
 * references, BigInt, non-finite numbers, throwing getters, functions) are
 * converted to safe JSON values; this function never throws.
 */
export function safeTraceJson(value: unknown): string {
  try {
    const sanitized = sanitizeTraceValue(value, new Set<object>(), 0);
    const json = JSON.stringify(sanitized);
    return typeof json === "string" ? json : "null";
  } catch {
    return JSON.stringify({ type: "trace.serialization_error" });
  }
}

export class TraceWriter {
  readonly id: string;
  readonly traceDir: string;
  readonly filePath: string;
  private readonly header: TraceHeader;
  private started = false;
  private dirReady = false;

  constructor(traceDir: string, id: string, header: TraceHeader) {
    this.traceDir = traceDir;
    this.id = id;
    this.header = header;
    this.filePath = path.join(traceDir, `${id}.jsonl`);
  }

  private ensureDir(): void {
    if (this.dirReady) return;
    try {
      mkdirSync(this.traceDir, { recursive: true });
    } catch {
      // Trace persistence failures must never break the answer stream.
    }
    this.dirReady = true;
  }

  /** Write the header line (idempotent). */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.ensureDir();
    try {
      writeFileSync(this.filePath, `${safeTraceJson(this.header)}\n`, "utf8");
    } catch {
      // Ignore trace write failures.
    }
  }

  /** Append one timed record line. */
  append(record: Record<string, unknown>): void {
    if (!this.started) this.start();
    try {
      appendFileSync(this.filePath, `${safeTraceJson(record)}\n`, "utf8");
    } catch {
      // Ignore trace write failures.
    }
  }
}

function parseTraceText(text: string): {
  header: Record<string, unknown> | null;
  entries: Record<string, unknown>[];
  frames: Record<string, unknown>[];
  diagnostics: unknown[];
  stats: unknown;
} {
  let header: Record<string, unknown> | null = null;
  const entries: Record<string, unknown>[] = [];
  const frames: Record<string, unknown>[] = [];
  let diagnostics: unknown[] = [];
  let stats: unknown = null;
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // Ignore malformed lines gracefully.
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const type = record.type;
    if (type === TRACE_HEADER_TYPE && header === null) {
      header = record;
      continue;
    }
    entries.push(record);
    if (type === TRACE_DIAGNOSTICS_TYPE) {
      if (Array.isArray(record.diagnostics)) diagnostics = record.diagnostics;
      if (record.stats !== undefined) stats = record.stats;
      continue;
    }
    if (typeof type === "string" && isFrameType(type)) {
      frames.push(record);
    }
  }
  return { header, entries, frames, diagnostics, stats };
}

function resolveTracePath(
  traceDir: string,
  id: string,
): { ok: true; filePath: string } | TraceReadError {
  if (!isValidTraceId(id)) {
    return {
      ok: false,
      status: 400,
      error: "invalid_trace_id",
      message: "Trace id is invalid",
    };
  }
  const root = path.resolve(traceDir);
  const filePath = path.resolve(root, `${id}.jsonl`);
  if (path.dirname(filePath) !== root) {
    return {
      ok: false,
      status: 400,
      error: "invalid_trace_id",
      message: "Trace id is invalid",
    };
  }
  if (!existsSync(filePath)) {
    return {
      ok: false,
      status: 404,
      error: "trace_not_found",
      message: "Trace not found",
    };
  }
  return { ok: true, filePath };
}

export function readTrace(traceDir: string, id: string): TraceReadOutcome {
  const resolved = resolveTracePath(traceDir, id);
  if (!resolved.ok) return resolved;
  let text: string;
  try {
    text = readFileSync(resolved.filePath, "utf8");
  } catch {
    return {
      ok: false,
      status: 404,
      error: "trace_not_found",
      message: "Trace not found",
    };
  }
  const parsed = parseTraceText(text);
  return {
    ok: true,
    id,
    filePath: resolved.filePath,
    header: parsed.header,
    entries: parsed.entries,
    frames: parsed.frames,
    diagnostics: parsed.diagnostics,
    stats: parsed.stats,
  };
}

export interface TraceSummary {
  id: string;
  model: string | null;
  promptPreview: string;
  stats: unknown;
  diagnosticCounts: { error: number; warning: number; info: number };
}

function summarizeTrace(
  id: string,
  text: string,
): TraceSummary {
  const parsed = parseTraceText(text);
  const header = parsed.header;
  const model =
    header !== null && typeof header.model === "string" ? header.model : null;
  let promptPreview = "";
  if (header !== null && typeof header.prompt === "string") {
    promptPreview = header.prompt.slice(0, 120);
  }
  const counts = { error: 0, warning: 0, info: 0 };
  if (Array.isArray(parsed.diagnostics)) {
    for (const item of parsed.diagnostics) {
      if (item === null || typeof item !== "object") continue;
      const severity = (item as Record<string, unknown>).severity;
      if (severity === "error") counts.error += 1;
      else if (severity === "warning") counts.warning += 1;
      else if (severity === "info") counts.info += 1;
    }
  }
  return {
    id,
    model,
    promptPreview,
    stats: parsed.stats,
    diagnosticCounts: counts,
  };
}

/** List recent trace summaries (newest first, bounded by `limit`). */
export function listTraceSummaries(
  traceDir: string,
  limit = 100,
): TraceSummary[] {
  let names: string[];
  try {
    names = readdirSync(traceDir);
  } catch {
    return [];
  }
  const candidates: Array<{ id: string; filePath: string; mtimeMs: number }> = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const id = name.slice(0, -".jsonl".length);
    if (!isValidTraceId(id)) continue;
    const filePath = path.join(traceDir, name);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(filePath).mtimeMs;
    } catch {
      continue;
    }
    candidates.push({ id, filePath, mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const max = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 100;
  const summaries: TraceSummary[] = [];
  for (const candidate of candidates.slice(0, max)) {
    try {
      const text = readFileSync(candidate.filePath, "utf8");
      summaries.push(summarizeTrace(candidate.id, text));
    } catch {
      // Skip unreadable trace files.
    }
  }
  return summaries;
}

/** Clamp `/replay/:id?speed=` to [0.1, 20]; invalid/missing values use 1. */
export function clampReplaySpeed(value: unknown): number {
  if (value === undefined || value === null || value === "") return 1;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed)) return 1;
  if (parsed < 0.1) return 0.1;
  if (parsed > 20) return 20;
  return parsed;
}
