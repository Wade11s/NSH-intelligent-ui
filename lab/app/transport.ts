/**
 * Gateway transport for the lab host (SPEC §3.9, §8.2).
 *
 * Pure async functions with an injectable `fetchImpl` so UI tests never touch
 * the network. No API keys are ever placed in client headers.
 */

import {
  readAnswerFrames,
  SseDecoder,
  type Diagnostic,
  type FinishReason,
  type Frame,
} from "nsh-intelligent-ui";
import type {
  GatewayTrace,
  GatewayTraceDiagnostic,
  GatewayTraceStats,
} from "./types";
import { errorMessage, isPlainRecord, truncateText } from "./util";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export interface ChatTurn {
  role: "system" | "user" | "assistant";
  content: string;
}

export type GatewayUrlParseResult =
  | { ok: true; baseUrl: string }
  | { ok: false; error: string };

function isLoopbackGatewayHost(hostname: string): boolean {
  const host = typeof hostname === "string" ? hostname.toLowerCase() : "";
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

/**
 * Validate and normalize a gateway base URL.
 *
 * Accepts `http://` only for loopback hosts (127.0.0.1, localhost, [::1]) and
 * `https://` for any host. Rejects credentials, queries, fragments and other
 * schemes with a clean error message; trailing slashes on the base path are
 * trimmed so `${baseUrl}/models` and `${baseUrl}/answer` join cleanly.
 */
export function parseGatewayUrl(gatewayUrl: string): GatewayUrlParseResult {
  const trimmed = typeof gatewayUrl === "string" ? gatewayUrl.trim() : "";
  if (trimmed.length === 0) {
    return { ok: false, error: "Gateway URL is empty" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Gateway URL must be a valid http:// or https:// URL" };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    const scheme = protocol.endsWith(":") ? protocol.slice(0, -1) : protocol;
    return {
      ok: false,
      error: `Unsupported URL scheme "${scheme}": use http:// or https://`,
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, error: "Gateway URL must not include credentials" };
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return { ok: false, error: "Gateway URL must not include a query or fragment" };
  }
  if (protocol === "http:" && !isLoopbackGatewayHost(parsed.hostname)) {
    return {
      ok: false,
      error:
        "Plain http is only allowed for loopback gateways (127.0.0.1, localhost, [::1]); use https:// for other hosts",
    };
  }
  let pathname = parsed.pathname;
  while (pathname.length > 1 && pathname.charAt(pathname.length - 1) === "/") {
    pathname = pathname.slice(0, -1);
  }
  if (pathname === "/") pathname = "";
  return { ok: true, baseUrl: `${parsed.origin}${pathname}` };
}

/** Normalize a gateway base URL or throw a clean validation error. */
export function normalizeGatewayUrl(gatewayUrl: string): string {
  const parsed = parseGatewayUrl(gatewayUrl);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.baseUrl;
}

async function responseError(response: Response, label: string): Promise<Error> {
  let detail = "";
  try {
    const text = await response.text();
    if (text.length > 0) {
      const payload: unknown = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      })();
      if (isPlainRecord(payload)) {
        const message =
          typeof payload.message === "string"
            ? payload.message
            : typeof payload.error === "string"
              ? payload.error
              : "";
        if (message.length > 0) detail = `: ${message}`;
      } else {
        detail = `: ${truncateText(text.replace(/\s+/g, " ").trim(), 160)}`;
      }
    }
  } catch {
    detail = "";
  }
  return new Error(`${label} HTTP ${response.status}${detail}`);
}

/** GET `{gatewayUrl}/models` -> model id list. Throws a clean Error on failure. */
export async function fetchModels(
  gatewayUrl: string,
  fetchImpl: FetchLike = defaultFetch,
  signal?: AbortSignal,
): Promise<string[]> {
  const base = normalizeGatewayUrl(gatewayUrl);
  const response = await fetchImpl(`${base}/models`, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response, "Gateway /models");
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Gateway /models returned invalid JSON");
  }
  if (!isPlainRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error("Gateway /models response is missing data[]");
  }
  const ids: string[] = [];
  for (const item of payload.data) {
    if (isPlainRecord(item) && typeof item.id === "string" && item.id.length > 0) {
      if (ids.indexOf(item.id) < 0) ids.push(item.id);
    } else if (typeof item === "string" && item.length > 0) {
      if (ids.indexOf(item) < 0) ids.push(item);
    }
  }
  return ids;
}

export interface StreamAnswerOptions {
  gatewayUrl: string;
  model?: string;
  messages: readonly ChatTurn[];
  fault?: Record<string, unknown>;
  signal?: AbortSignal;
  onFrame: (frame: Frame) => void;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  fetchImpl?: FetchLike;
}

export interface StreamAnswerResult {
  finishReason?: FinishReason;
  metaId?: string;
  frames: number;
  hadError: boolean;
  aborted: boolean;
}

interface StreamState {
  finishReason?: FinishReason;
  metaId?: string;
  frames: number;
  hadError: boolean;
}

function handleFrame(
  frame: Frame,
  state: StreamState,
  onFrame: (frame: Frame) => void,
): void {
  state.frames += 1;
  if (frame.type === "answer.meta") {
    if (typeof frame.id === "string" && frame.id.length > 0) state.metaId = frame.id;
  } else if (frame.type === "answer.done") {
    state.finishReason = frame.finishReason;
  } else if (frame.type === "answer.error") {
    state.hadError = true;
  }
  try {
    onFrame(frame);
  } catch {
    // Host frame callbacks must never break stream reading.
  }
}

function bodyIsStreamable(body: unknown): boolean {
  if (body === null || body === undefined) return false;
  if (typeof body !== "object" && typeof body !== "function") return false;
  const candidate = body as Record<string | symbol, unknown>;
  if (typeof candidate.getReader === "function") return true;
  if (typeof candidate[Symbol.asyncIterator] === "function") return true;
  if (typeof candidate[Symbol.iterator] === "function") return true;
  return false;
}

/**
 * Fallback for runtimes/wrappers whose fetch Response has no streaming body:
 * read the full text and feed the incremental SSE decoder in small chunks so
 * abort checks and frame ordering stay identical.
 */
function feedSseText(
  text: string,
  state: StreamState,
  onFrame: (frame: Frame) => void,
  onDiagnostic: ((diagnostic: Diagnostic) => void) | undefined,
  signal: AbortSignal | undefined,
): void {
  const decoder = new SseDecoder(
    onDiagnostic !== undefined ? { onDiagnostic } : {},
  );
  let offset = 0;
  const chunkChars = 64;
  while (offset < text.length) {
    if (signal?.aborted) return;
    const next = text.slice(offset, offset + chunkChars);
    offset += next.length;
    for (const frame of decoder.push(next)) {
      handleFrame(frame, state, onFrame);
    }
  }
  if (signal?.aborted) return;
  for (const frame of decoder.flush()) {
    handleFrame(frame, state, onFrame);
  }
}

/**
 * POST `{gatewayUrl}/answer` and relay SSE Frames. Uses `readAnswerFrames`
 * when the Response body is streamable and falls back to text + incremental
 * SseDecoder when it is not.
 */
export async function streamAnswerFromGateway(
  options: StreamAnswerOptions,
): Promise<StreamAnswerResult> {
  const base = normalizeGatewayUrl(options.gatewayUrl);
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const body: Record<string, unknown> = {
    messages: options.messages,
  };
  if (options.model !== undefined && options.model.length > 0) {
    body.model = options.model;
  }
  if (options.fault !== undefined) {
    body.fault = options.fault;
  }
  let response: Response;
  try {
    response = await fetchImpl(`${base}/answer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } catch (error) {
    throw new Error(`Gateway /answer failed: ${errorMessage(error)}`);
  }
  if (!response.ok) {
    throw await responseError(response, "Gateway /answer");
  }

  const state: StreamState = { frames: 0, hadError: false };
  const handle = (frame: Frame): void => handleFrame(frame, state, options.onFrame);

  if (options.signal?.aborted) {
    return { ...state, finishReason: "abort", aborted: true };
  }

  const rawBody = (response as unknown as { body?: unknown }).body;
  if (bodyIsStreamable(rawBody)) {
    const readOptions: {
      signal?: AbortSignal;
      onDiagnostic?: (diagnostic: Diagnostic) => void;
      throwOnStreamError?: boolean;
    } = { throwOnStreamError: true };
    if (options.signal !== undefined) readOptions.signal = options.signal;
    if (options.onDiagnostic !== undefined) readOptions.onDiagnostic = options.onDiagnostic;
    for await (const frame of readAnswerFrames(response, readOptions)) {
      handle(frame);
      if (options.signal?.aborted) break;
    }
  } else {
    let text = "";
    try {
      text = await response.text();
    } catch (error) {
      if (options.signal?.aborted) {
        return { ...state, finishReason: "abort", aborted: true };
      }
      throw new Error(`Gateway /answer stream read failed: ${errorMessage(error)}`);
    }
    feedSseText(text, state, options.onFrame, options.onDiagnostic, options.signal);
  }

  const aborted = options.signal?.aborted === true;
  if (aborted) {
    return { ...state, finishReason: state.finishReason ?? "abort", aborted: true };
  }
  // A gateway answer stream must terminate with answer.done or answer.error.
  // Premature EOF (clean close without a terminal frame) must never be reported
  // as a normal "stop" completion (SPEC §7.2).
  if (state.finishReason === undefined && !state.hadError) {
    throw new Error("Gateway /answer SSE stream ended before answer.done");
  }
  return { ...state, aborted: false };
}

function traceDiagnostics(value: unknown): GatewayTraceDiagnostic[] {
  if (!Array.isArray(value)) return [];
  const list: GatewayTraceDiagnostic[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) continue;
    list.push({
      code: typeof item.code === "string" ? item.code : "UNKNOWN",
      severity: typeof item.severity === "string" ? item.severity : "info",
      message: typeof item.message === "string" ? item.message : "",
    });
  }
  return list;
}

function traceEntries(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const list: Array<Record<string, unknown>> = [];
  for (const item of value) {
    if (isPlainRecord(item)) list.push(item);
  }
  return list;
}

function traceStats(value: unknown): GatewayTraceStats | undefined {
  if (!isPlainRecord(value)) return undefined;
  const stats: GatewayTraceStats = {};
  if (typeof value.valid === "boolean") stats.valid = value.valid;
  if (typeof value.chars === "number") stats.chars = value.chars;
  if (typeof value.tags === "number") stats.tags = value.tags;
  if (typeof value.nodes === "number") stats.nodes = value.nodes;
  if (typeof value.plans === "number") stats.plans = value.plans;
  if (typeof value.logicBlocks === "number") stats.logicBlocks = value.logicBlocks;
  if (typeof value.logicFunctions === "number") stats.logicFunctions = value.logicFunctions;
  return stats;
}

/** GET `{gatewayUrl}/traces/{id}` -> normalized server validation summary. */
export async function fetchTrace(
  gatewayUrl: string,
  traceId: string,
  fetchImpl: FetchLike = defaultFetch,
  signal?: AbortSignal,
): Promise<GatewayTrace> {
  const base = normalizeGatewayUrl(gatewayUrl);
  const id = typeof traceId === "string" ? traceId.trim() : "";
  if (id.length === 0) throw new Error("Trace id is empty");
  let response: Response;
  try {
    response = await fetchImpl(`${base}/traces/${encodeURIComponent(id)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch (error) {
    throw new Error(`Gateway /traces/${id} failed: ${errorMessage(error)}`);
  }
  if (!response.ok) throw await responseError(response, `Gateway /traces/${id}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Gateway trace response is invalid JSON");
  }
  if (!isPlainRecord(payload)) throw new Error("Gateway trace response is not an object");
  if (payload.ok === false) {
    throw new Error(
      typeof payload.message === "string" ? payload.message : "Gateway trace not available",
    );
  }
  const header = isPlainRecord(payload.header) ? payload.header : undefined;
  return {
    id: typeof payload.id === "string" ? payload.id : id,
    ...(header !== undefined && typeof header.model === "string"
      ? { model: header.model }
      : {}),
    stats: traceStats(payload.stats),
    diagnostics: traceDiagnostics(payload.diagnostics),
    frames: Array.isArray(payload.frames) ? payload.frames.length : 0,
    entries: traceEntries(payload.entries),
  };
}
