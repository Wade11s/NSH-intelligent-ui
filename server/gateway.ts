#!/usr/bin/env bun
/**
 * Local IUI gateway (SPEC §3.9, §7.3, §8.2; IU-031 / Issue #18).
 *
 * Bun built-ins only (no npm dependencies). Default bind is loopback
 * `127.0.0.1:8788` (`GATEWAY_HOST=0.0.0.0` only when explicitly set).
 *
 * Endpoints:
 * - `GET  /health`            -> `{ ok: true, protocol: "iui/1", ... }`
 * - `GET  /models`            -> proxy Magpie `GET /models` (`{ data: [...] }`)
 * - `POST /answer`            -> live SSE proxy to Magpie `/chat/completions`,
 *                                mapped to `iui/1` Frames, trace recording,
 *                                compiler/validation pass, fault injection
 * - `GET  /traces`            -> recent trace summaries
 * - `GET  /traces/:id`        -> full trace (header, entries, diagnostics, stats)
 * - `GET  /replay/:id?speed=` -> replay recorded Frames by adjacent `t` deltas
 * - `ANY  /honey`             -> honeypot (all methods logged, returns 200)
 * - `GET  /__honeypot`        -> `{ count, entries }` in-memory honeypot view
 * - `POST /__honeypot/reset`  -> clear memory (optionally `?file=1`)
 *
 * `POST /answer` body: `{ model?, messages, promptVariant?, params?, mode?,
 * fault? }`. Query fault params (`chunk`, `jitter`, `burst`, `abortAt`,
 * `maxTokens`, `abortMode`) override/merge `body.fault`; `validate=strict`
 * (query or body) rejects invalid answers with `answer.error`
 * (`code: "E_ANSWER_INVALID"`) + `answer.done` (`finishReason: "error"`).
 *
 * Scheduler hook (#20 / IU-033): pass `onSourceTag(event, context)` to
 * `startGateway`; the compiler pass emits each newly completed `source` tag
 * once, and `context.emitFrame(frame)` writes validated frames (typically
 * `answer.patch`) to the client and trace. See `server/lib/compiler-pass.ts`.
 */

import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  encodeFrame,
  parseFrame,
  type AnswerDoneFrame,
  type AnswerUsage,
  type FinishReason,
  type Frame,
} from "../src/protocol/frames.ts";
import {
  AnswerCompilerPass,
  type CheckAnswerResult,
  type CompilerPassOptions,
  type OnSourceTag,
  type SourceHookContext,
  type SourceTagEvent,
} from "./lib/compiler-pass.ts";
import {
  ServerSourceScheduler,
  type ServerSourceSchedulerOptions,
} from "./scheduler.ts";
import { serverTools } from "./tools/index.ts";
import { warmWeatherService } from "./tools/weather.ts";
import type { ToolEntry } from "./tools/types.ts";
import {
  FaultDeltaEmitter,
  normalizeFault,
  parseFaultPartial,
  parseFaultQuery,
  sleep,
  type FaultConfig,
} from "./lib/fault.ts";
import {
  corsHeadersFor,
  errorResponse,
  HttpError,
  isAllowedRequestHost,
  isAllowedUnsafeRequest,
  isCrossSiteFetch,
  isJsonContentType,
  isPlainRecord,
  jsonResponse,
  preflightResponse,
  readBodyBytes,
  readJsonBody,
  readResponseTextBounded,
  sseHeadersFor,
} from "./lib/http.ts";
import { Honeypot, isHoneypotPath } from "./lib/honeypot.ts";
import {
  extractErrorMessage,
  sanitizeMessage,
} from "./lib/sanitize.ts";
import {
  clampReplaySpeed,
  createTraceId,
  isValidTraceId,
  listTraceSummaries,
  readTrace,
  TRACE_DIAGNOSTICS_TYPE,
  TRACE_VERSION,
  TraceWriter,
  type TraceHeader,
} from "./lib/trace.ts";
import { UpstreamSseParser } from "./lib/upstream-sse.ts";

export const PROTOCOL_VERSION = "iui/1";
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8788;
export const DEFAULT_MAGPIE_BASE_URL = "http://127.0.0.1:3425/v1";
export const DEFAULT_MODEL = "workbuddy/kimi-k3.2-flash";
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_TRACE_PROMPT_CHARS = 8000;

export interface BunServerLike {
  port?: number;
  hostname?: string;
  stop(closeActiveConnections?: boolean): Promise<void> | void;
  requestIP?(request: Request): { address?: string; port?: number } | null;
}

export interface GatewayOptions {
  /** Bind host; defaults to `GATEWAY_HOST` env or `127.0.0.1`. */
  host?: string;
  /** Bind port (0 = ephemeral); defaults to `GATEWAY_PORT`/`PORT` or 8788. */
  port?: number;
  /** Upstream Magpie base URL (env `MAGPIE_BASE_URL`); never request-controlled. */
  magpieBaseUrl?: string;
  /** Optional upstream API key (env `MAGPIE_API_KEY`), sent only upstream. */
  magpieApiKey?: string;
  /** Default model when the request omits `model`. */
  defaultModel?: string;
  /** Trace directory (env `GATEWAY_TRACE_DIR` or `./traces`). */
  traceDir?: string;
  /** Honeypot log path (default `server/honey.log`; `null` disables). */
  honeyLogPath?: string | null;
  /** Request body cap in bytes (default 2MB). */
  maxBodyBytes?: number;
  /** Optional fetch implementation override (tests). */
  fetchImpl?: typeof fetch;
  /** Random source for jitter (tests). */
  random?: () => number;
  /** Clock source for trace `t` offsets (tests). */
  now?: () => number;
  /** Early-trigger source scheduler hook (#20 / IU-033). */
  onSourceTag?: OnSourceTag;
  /**
   * Server-side source tools for early triggers (#20 / IU-033). When set,
   * each answer pipeline instantiates a `ServerSourceScheduler`; registered
   * names are also forwarded to `checkAnswer` so `source` tags validate.
   */
  sourceTools?: Record<string, ToolEntry>;
  /** Scheduler tuning/injection for `sourceTools` (clock/timers/summary). */
  schedulerOptions?: Omit<
    ServerSourceSchedulerOptions,
    "tools" | "emitFrame" | "signal"
  >;
  /** Host tool names forwarded to `checkAnswer` for `source` validation. */
  tools?: CompilerPassOptions["tools"];
  /** Extra compiler pass options (specs/allowLogic/etc.). */
  compilerOptions?: Omit<CompilerPassOptions, "tools">;
  /** Timeout for `/models` upstream call (ms, default 10000). */
  modelsTimeoutMs?: number;
  /** Explicit opt-out for cross-site Origin/Fetch-Site guards (tests only; Host guard stays on). */
  allowCrossSiteRequests?: boolean;
}

export interface GatewayHandle {
  url: string;
  host: string;
  port: number;
  traceDir: string;
  honeyLogPath: string | null;
  server: BunServerLike;
  close(): Promise<void>;
}

function resolveHost(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  return value.length > 0 ? value : DEFAULT_HOST;
}

function parsePort(raw: string | number | undefined, fallback: number): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 && raw <= 65535 && Number.isInteger(raw)
      ? raw
      : fallback;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw.trim());
    if (
      Number.isFinite(parsed) &&
      parsed >= 0 &&
      parsed <= 65535 &&
      Number.isInteger(parsed)
    ) {
      return parsed;
    }
  }
  return fallback;
}

function resolveBaseUrl(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  const base = value.length > 0 ? value : DEFAULT_MAGPIE_BASE_URL;
  return base.replace(/\/+$/, "");
}

function resolveDefaultModel(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (value.length === 0) return DEFAULT_MODEL;
  if (!/^[A-Za-z0-9._:\/@+-]+$/.test(value)) return DEFAULT_MODEL;
  return value;
}

function formatHostForUrl(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function composeKnownTools(
  sourceTools: Record<string, ToolEntry> | undefined,
  tools: CompilerPassOptions["tools"],
): CompilerPassOptions["tools"] {
  if (sourceTools === undefined) return tools;
  const names = new Set<string>();
  if (Array.isArray(tools)) {
    for (const item of tools) {
      if (typeof item === "string") {
        if (item.length > 0) names.add(item);
        continue;
      }
      if (item !== null && typeof item === "object") {
        const candidate = (item as { name?: unknown }).name;
        if (typeof candidate === "string" && candidate.length > 0) {
          names.add(candidate);
        }
      }
    }
  } else if (tools !== null && typeof tools === "object") {
    for (const key of Object.keys(tools as Record<string, unknown>)) {
      if (key.length > 0) names.add(key);
    }
  }
  for (const key of Object.keys(sourceTools)) {
    if (key.length > 0) names.add(key);
  }
  return Array.from(names);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function decodeIdSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function finiteNonNegative(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

function mapUsageFromChunk(value: unknown): AnswerUsage | undefined {
  if (!isPlainRecord(value)) return undefined;
  const input =
    finiteNonNegative(value.prompt_tokens) ??
    finiteNonNegative(value.input_tokens);
  const output =
    finiteNonNegative(value.completion_tokens) ??
    finiteNonNegative(value.output_tokens);
  if (input === undefined && output === undefined) return undefined;
  const usage: AnswerUsage = {};
  if (input !== undefined) usage.inputTokens = input;
  if (output !== undefined) usage.outputTokens = output;
  return usage;
}

function mapFinishReason(raw: string | null): FinishReason {
  switch (raw) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "abort":
      return "abort";
    case "error":
      return "error";
    default:
      return "stop";
  }
}

const ALLOWED_ROLES = new Set([
  "system",
  "user",
  "assistant",
  "tool",
  "developer",
]);

interface ChatMessage {
  role: string;
  content: string;
}

function validateMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, "E_BAD_REQUEST", "messages must be a non-empty array");
  }
  if (raw.length > 200) {
    throw new HttpError(400, "E_BAD_REQUEST", "messages has too many entries");
  }
  const out: ChatMessage[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainRecord(item)) {
      throw new HttpError(400, "E_BAD_REQUEST", `messages[${i}] must be an object`);
    }
    const role = item.role;
    const content = item.content;
    if (
      typeof role !== "string" ||
      role.length === 0 ||
      role.length > 64 ||
      !ALLOWED_ROLES.has(role)
    ) {
      throw new HttpError(400, "E_BAD_REQUEST", `messages[${i}].role is invalid`);
    }
    if (typeof content !== "string") {
      throw new HttpError(
        400,
        "E_BAD_REQUEST",
        `messages[${i}].content must be a string`,
      );
    }
    out.push({ role, content });
  }
  return out;
}

function resolveModel(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "string") {
    throw new HttpError(400, "E_BAD_REQUEST", "model must be a string");
  }
  const model = raw.trim();
  if (
    model.length === 0 ||
    model.length > 200 ||
    !/^[A-Za-z0-9._:\/@+-]+$/.test(model)
  ) {
    throw new HttpError(400, "E_BAD_REQUEST", "model is invalid");
  }
  return model;
}

function resolveMode(raw: unknown): string {
  if (raw === undefined || raw === null) return "live";
  if (typeof raw !== "string") {
    throw new HttpError(400, "E_BAD_REQUEST", "mode must be a string");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "live";
  if (trimmed.length > 64) {
    throw new HttpError(400, "E_BAD_REQUEST", "mode is too long");
  }
  return trimmed.replace(/[^A-Za-z0-9._:-]/g, "_");
}

const NUMERIC_PARAM_NAMES = new Set([
  "temperature",
  "top_p",
  "top_k",
  "presence_penalty",
  "frequency_penalty",
  "max_tokens",
  "max_completion_tokens",
  "seed",
  "n",
  "logprobs",
  "top_logprobs",
]);

function validateParams(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isPlainRecord(raw)) {
    throw new HttpError(400, "E_BAD_REQUEST", "params must be an object");
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (NUMERIC_PARAM_NAMES.has(key)) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new HttpError(
          400,
          "E_BAD_REQUEST",
          `params.${key} must be a finite number`,
        );
      }
      if (key === "max_tokens" || key === "max_completion_tokens") {
        if (!Number.isInteger(value) || value < 1 || value > 200_000) {
          throw new HttpError(
            400,
            "E_BAD_REQUEST",
            `params.${key} must be an integer in 1..200000`,
          );
        }
      }
      out[key] = value;
    } else if (key === "stop") {
      if (typeof value === "string") {
        out.stop = value;
      } else if (
        Array.isArray(value) &&
        value.length <= 8 &&
        value.every((item) => typeof item === "string")
      ) {
        out.stop = value.slice();
      } else {
        throw new HttpError(
          400,
          "E_BAD_REQUEST",
          "params.stop must be a string or string array",
        );
      }
    } else if (key === "reasoning_effort") {
      if (typeof value !== "string" || value.length > 64) {
        throw new HttpError(
          400,
          "E_BAD_REQUEST",
          "params.reasoning_effort must be a short string",
        );
      }
      out.reasoning_effort = value;
    } else if (key === "response_format" || key === "logit_bias") {
      if (!isPlainRecord(value) && !Array.isArray(value)) {
        throw new HttpError(
          400,
          "E_BAD_REQUEST",
          `params.${key} must be an object or array`,
        );
      }
      out[key] = value;
    }
    // Unknown keys (including baseUrl/stream/stream_options/model/messages/
    // headers/apiKey) are silently ignored and never forwarded upstream.
  }
  return out;
}

function isStrictValidation(
  query: URLSearchParams,
  bodyValidate: unknown,
): boolean {
  const q = query.get("validate");
  if (q !== null) {
    const normalized = q.trim().toLowerCase();
    if (normalized === "strict" || normalized === "1" || normalized === "true") {
      return true;
    }
  }
  if (bodyValidate === true) return true;
  if (typeof bodyValidate === "string" && bodyValidate.trim().toLowerCase() === "strict") {
    return true;
  }
  return false;
}

function extractPrompt(messages: readonly ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i].content;
  }
  return messages.length > 0 ? messages[messages.length - 1].content : "";
}

function methodNotAllowed(request: Request, allow: string): Response {
  return jsonResponse(
    request,
    { ok: false, error: "method_not_allowed", message: "Method not allowed" },
    405,
    { Allow: allow },
  );
}

function emptyCompilerResult(): CheckAnswerResult {
  return {
    plans: [],
    diagnostics: [],
    stats: {
      chars: 0,
      tags: 0,
      nodes: 0,
      plans: 0,
      logicBlocks: 0,
      logicFunctions: 0,
      logicFunctionNames: [],
      diagnostics: {
        total: 0,
        retained: 0,
        suppressed: 0,
        error: 0,
        warning: 0,
        info: 0,
      },
      valid: true,
      truncated: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Lab loopback sample image (GET /lab/sample-image.png)
// ---------------------------------------------------------------------------

const LAB_SAMPLE_IMAGE_WIDTH = 96;
const LAB_SAMPLE_IMAGE_HEIGHT = 64;

let labSampleImagePng: Uint8Array | undefined;

function pngCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let index = 0; index < 4; index += 1) {
    out[4 + index] = type.charCodeAt(index);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, pngCrc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function buildLabSampleImagePng(): Uint8Array {
  const width = LAB_SAMPLE_IMAGE_WIDTH;
  const height = LAB_SAMPLE_IMAGE_HEIGHT;
  const rowBytes = 1 + width * 3;
  const raw = new Uint8Array(rowBytes * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0; // filter type: None
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      const stripe = Math.floor(x / 12) % 2 === 0 ? 0 : 26;
      raw[offset] = Math.min(255, 24 + stripe + Math.round((190 * x) / (width - 1)));
      raw[offset + 1] = Math.min(255, 70 + stripe + Math.round((100 * y) / (height - 1)));
      raw[offset + 2] = Math.min(255, 190 - Math.round((110 * y) / (height - 1)) + stripe);
      offset += 3;
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const idat = new Uint8Array(deflateSync(raw));
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const png = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    png.set(chunk, position);
    position += chunk.length;
  }
  return png;
}

function labSampleImageResponse(request: Request): Response {
  if (labSampleImagePng === undefined) {
    labSampleImagePng = buildLabSampleImagePng();
  }
  return new Response(labSampleImagePng, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=3600",
      ...corsHeadersFor(request),
    },
  });
}

export function startGateway(options: GatewayOptions = {}): GatewayHandle {
  const host = resolveHost(options.host ?? process.env.GATEWAY_HOST);
  const port =
    options.port !== undefined
      ? parsePort(options.port, DEFAULT_PORT)
      : parsePort(
          process.env.GATEWAY_PORT ?? process.env.PORT,
          DEFAULT_PORT,
        );
  const magpieBaseUrl = resolveBaseUrl(
    options.magpieBaseUrl ?? process.env.MAGPIE_BASE_URL,
  );
  const rawApiKey =
    options.magpieApiKey !== undefined
      ? options.magpieApiKey
      : process.env.MAGPIE_API_KEY;
  const apiKey =
    typeof rawApiKey === "string" && rawApiKey.trim().length > 0
      ? rawApiKey.trim()
      : undefined;
  const defaultModel = resolveDefaultModel(
    options.defaultModel ?? process.env.MAGPIE_MODEL,
  );
  const traceDir =
    options.traceDir !== undefined
      ? options.traceDir
      : process.env.GATEWAY_TRACE_DIR !== undefined &&
          process.env.GATEWAY_TRACE_DIR.trim().length > 0
        ? process.env.GATEWAY_TRACE_DIR
        : path.join(process.cwd(), "traces");
  const honeyLogPath =
    options.honeyLogPath !== undefined
      ? options.honeyLogPath
      : process.env.HONEY_LOG_PATH !== undefined
        ? process.env.HONEY_LOG_PATH
        : path.join(process.cwd(), "server", "honey.log");
  const maxBodyBytes =
    typeof options.maxBodyBytes === "number" &&
    Number.isFinite(options.maxBodyBytes) &&
    options.maxBodyBytes > 0
      ? Math.floor(options.maxBodyBytes)
      : DEFAULT_MAX_BODY_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const modelsTimeoutMs =
    typeof options.modelsTimeoutMs === "number" &&
    Number.isFinite(options.modelsTimeoutMs) &&
    options.modelsTimeoutMs > 0
      ? options.modelsTimeoutMs
      : 10_000;
  const honeypot = new Honeypot({ logPath: honeyLogPath, now });
  const activeAborters = new Set<() => void>();

  const upstreamHeaders = (
    accept: string,
    contentType?: string,
  ): Record<string, string> => {
    const headers: Record<string, string> = { Accept: accept };
    if (contentType !== undefined) headers["Content-Type"] = contentType;
    if (apiKey !== undefined) headers.Authorization = `Bearer ${apiKey}`;
    return headers;
  };

  const handleModels = async (request: Request): Promise<Response> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, modelsTimeoutMs);
    const onAbort = (): void => controller.abort();
    if (request.signal.aborted) controller.abort();
    else request.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await fetchImpl(`${magpieBaseUrl}/models`, {
        method: "GET",
        headers: upstreamHeaders("application/json"),
        signal: controller.signal,
      });
      if (!response.ok) {
        let detail = "";
        try {
          const text = await readResponseTextBounded(response, 4096);
          detail = extractErrorMessage(safeJsonParse(text)) || "";
        } catch {
          detail = "";
        }
        const message = detail.length > 0
          ? `Upstream returned HTTP ${response.status}: ${detail}`
          : `Upstream returned HTTP ${response.status}`;
        return errorResponse(
          request,
          502,
          "upstream_error",
          sanitizeMessage(message, [apiKey]),
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        return errorResponse(
          request,
          502,
          "upstream_invalid_response",
          "Upstream returned invalid JSON",
        );
      }
      if (!isPlainRecord(payload) || !Array.isArray(payload.data)) {
        return errorResponse(
          request,
          502,
          "upstream_invalid_response",
          "Upstream response is missing data",
        );
      }
      return jsonResponse(request, { data: payload.data }, 200);
    } catch (error) {
      if (timedOut) {
        return errorResponse(
          request,
          502,
          "upstream_timeout",
          "Upstream request timed out",
        );
      }
      return errorResponse(
        request,
        502,
        "upstream_unavailable",
        sanitizeMessage(error, [apiKey]),
      );
    } finally {
      clearTimeout(timer);
      try {
        request.signal.removeEventListener("abort", onAbort);
      } catch {
        // Ignore listener cleanup failures.
      }
    }
  };

  const handleAnswer = async (
    request: Request,
    url: URL,
  ): Promise<Response> => {
    const body = await readJsonBody(request, maxBodyBytes);
    if (!isPlainRecord(body)) {
      throw new HttpError(400, "E_BAD_REQUEST", "Request body must be a JSON object");
    }
    const messages = validateMessages(body.messages);
    const model = resolveModel(body.model, defaultModel);
    const mode = resolveMode(body.mode);
    if (
      body.promptVariant !== undefined &&
      body.promptVariant !== null &&
      (typeof body.promptVariant !== "string" || body.promptVariant.length > 200)
    ) {
      throw new HttpError(
        400,
        "E_BAD_REQUEST",
        "promptVariant must be a short string",
      );
    }
    const filteredParams = validateParams(body.params);
    if (body.fault !== undefined && body.fault !== null && !isPlainRecord(body.fault)) {
      throw new HttpError(400, "E_BAD_REQUEST", "fault must be an object");
    }
    const fault: FaultConfig = normalizeFault(
      parseFaultPartial(body.fault),
      parseFaultQuery(url.searchParams),
    );
    const strict = isStrictValidation(url.searchParams, body.validate);

    const upstreamBody: Record<string, unknown> = {
      model,
      messages,
      ...filteredParams,
      // Always request a single completion; multi-choice output is never
      // concatenated into one IUI answer.
      n: 1,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (fault.maxTokens !== undefined) {
      upstreamBody.max_tokens = fault.maxTokens;
      delete upstreamBody.max_completion_tokens;
    }

    const traceId = createTraceId();
    const prompt = extractPrompt(messages);
    const header: TraceHeader = {
      type: "trace.header",
      version: TRACE_VERSION,
      prompt:
        prompt.length > MAX_TRACE_PROMPT_CHARS
          ? prompt.slice(0, MAX_TRACE_PROMPT_CHARS)
          : prompt,
      model,
      mode,
      id: traceId,
    };
    const trace = new TraceWriter(traceDir, traceId, header);
    trace.start();

    const streamAbort = new AbortController();
    const upstreamAbort = new AbortController();
    const hookAbort = new AbortController();
    const abortAll = (): void => {
      try {
        streamAbort.abort();
      } catch {
        // Ignore abort failures.
      }
      try {
        upstreamAbort.abort();
      } catch {
        // Ignore abort failures.
      }
      try {
        hookAbort.abort();
      } catch {
        // Ignore abort failures.
      }
    };
    activeAborters.add(abortAll);
    const onRequestAbort = (): void => abortAll();
    if (request.signal.aborted) onRequestAbort();
    else request.signal.addEventListener("abort", onRequestAbort, { once: true });

    const encoder = new TextEncoder();
    const startTime = now();
    let lastT = 0;
    const nextT = (): number => {
      const elapsed = now() - startTime;
      const rounded = Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0;
      if (rounded < lastT) return lastT;
      lastT = rounded;
      return lastT;
    };

    let activeController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let streamClosed = false;
    let hardClosed = false;
    let finished = false;
    let traceDiagnosticsWritten = false;

    const writeRaw = (payload: string): boolean => {
      if (streamClosed || hardClosed || activeController === null) return false;
      try {
        activeController.enqueue(encoder.encode(payload));
        return true;
      } catch {
        streamClosed = true;
        return false;
      }
    };

    const emitFrame = (frame: Frame): boolean => {
      if (
        finished ||
        streamClosed ||
        hardClosed ||
        streamAbort.signal.aborted
      ) {
        return false;
      }
      const t = nextT();
      const ok = writeRaw(`data: ${encodeFrame(frame)}\n\n`);
      if (ok) trace.append({ t, ...frame });
      return ok;
    };

    const runPipeline = async (
      controller: ReadableStreamDefaultController<Uint8Array>,
    ): Promise<void> => {
      // Constructed inside the try block below so a bad compilerOptions
      // override cannot reject before cleanup or leave the SSE stream open.
      let compiler: AnswerCompilerPass | undefined;
      let sourceScheduler: ServerSourceScheduler | undefined;
      const emitCompiledFrame = (frame: Frame): boolean => {
        if (
          finished ||
          streamClosed ||
          hardClosed ||
          hookAbort.signal.aborted
        ) {
          return false;
        }
        const parsed = parseFrame(frame);
        if (!parsed.ok || parsed.frame === undefined) return false;
        return emitFrame(parsed.frame);
      };
      if (options.sourceTools !== undefined) {
        try {
          sourceScheduler = new ServerSourceScheduler({
            now,
            ...(options.schedulerOptions ?? {}),
            tools: options.sourceTools,
            emitFrame: emitCompiledFrame,
            signal: hookAbort.signal,
          });
        } catch {
          sourceScheduler = undefined;
        }
      }

      const recordDiagnostics = (result: CheckAnswerResult): void => {
        if (traceDiagnosticsWritten) return;
        traceDiagnosticsWritten = true;
        const schedulerSummary =
          sourceScheduler !== undefined ? sourceScheduler.summary() : undefined;
        trace.append({
          t: nextT(),
          type: TRACE_DIAGNOSTICS_TYPE,
          diagnostics: result.diagnostics,
          stats: result.stats,
          ...(schedulerSummary !== undefined
            ? { scheduler: schedulerSummary }
            : {}),
        });
      };

      const dispatchSourceTag = (event: SourceTagEvent): void => {
        if (finished || hookAbort.signal.aborted) return;
        if (options.onSourceTag === undefined && sourceScheduler === undefined) {
          return;
        }
        const context: SourceHookContext = {
          traceId,
          model,
          signal: hookAbort.signal,
          emitFrame: emitCompiledFrame,
        };
        if (options.onSourceTag !== undefined) {
          try {
            const result = options.onSourceTag(event, context);
            if (
              result !== undefined &&
              result !== null &&
              typeof (result as Promise<unknown>).then === "function"
            ) {
              Promise.resolve(result).catch(() => {});
            }
          } catch {
            // Scheduler hooks must never break the answer stream.
          }
        }
        if (sourceScheduler !== undefined) {
          try {
            sourceScheduler.trigger(event, context);
          } catch {
            // The scheduler must never break the answer stream.
          }
        }
      };

      const emitDelta = async (text: string): Promise<void> => {
        if (streamAbort.signal.aborted || finished) return;
        const ok = emitFrame({ type: "answer.delta", text });
        if (!ok) return;
        if (compiler === undefined) return;
        let feed: { sourceTags: SourceTagEvent[] };
        try {
          feed = compiler.feed(text);
        } catch {
          feed = { sourceTags: [] };
        }
        for (const event of feed.sourceTags) dispatchSourceTag(event);
      };

      const emitter = new FaultDeltaEmitter({
        fault,
        emit: emitDelta,
        signal: streamAbort.signal,
        random,
      });

      let upstreamError: { code: string; message: string } | undefined;
      let finishReasonRaw: string | null = null;
      let usage: AnswerUsage | undefined;
      let earlyAbortAtZero = false;

      const handleUpstreamPayload = async (
        payload: string,
      ): Promise<"continue" | "stop"> => {
        const trimmed = payload.trim();
        if (trimmed.length === 0) return "continue";
        if (trimmed === "[DONE]") return "stop";
        let parsed: unknown;
        try {
          parsed = JSON.parse(payload);
        } catch {
          return "continue"; // Tolerate malformed upstream chunk.
        }
        if (!isPlainRecord(parsed)) return "continue";
        if (parsed.error !== undefined) {
          const detail =
            extractErrorMessage(parsed.error) || extractErrorMessage(parsed);
          upstreamError = {
            code: "E_UPSTREAM_ERROR",
            message: sanitizeMessage(detail || "Upstream stream error", [apiKey]),
          };
          return "stop";
        }
        const mappedUsage = mapUsageFromChunk(parsed.usage);
        if (mappedUsage !== undefined) usage = mappedUsage;
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        // Only process the first completion: choice with index 0, or the
        // first choice when `index` is omitted. Never concatenate multiple
        // choices into one answer.
        let selectedChoice: Record<string, unknown> | undefined;
        for (const candidate of choices) {
          if (!isPlainRecord(candidate)) continue;
          if (candidate.index === 0) {
            selectedChoice = candidate;
            break;
          }
          if (candidate.index === undefined && selectedChoice === undefined) {
            selectedChoice = candidate;
          }
        }
        if (selectedChoice !== undefined) {
          const delta = isPlainRecord(selectedChoice.delta)
            ? selectedChoice.delta
            : undefined;
          if (delta !== undefined) {
            const reasoning = delta.reasoning_content;
            if (typeof reasoning === "string" && reasoning.length > 0) {
              if (emitter.pendingCount > 0) await emitter.flushPending();
              if (streamAbort.signal.aborted) return "stop";
              if (emitter.aborted) {
                upstreamAbort.abort();
                return "stop";
              }
              emitFrame({ type: "reasoning.delta", text: reasoning });
            }
            const content = delta.content;
            if (typeof content === "string" && content.length > 0) {
              await emitter.push(content);
              if (streamAbort.signal.aborted) return "stop";
              if (emitter.aborted) {
                upstreamAbort.abort();
                return "stop";
              }
            }
          }
          const finish = selectedChoice.finish_reason;
          if (typeof finish === "string" && finish.length > 0) {
            finishReasonRaw = finish;
          }
        }
        return "continue";
      };

      try {
        const knownTools = composeKnownTools(options.sourceTools, options.tools);
        compiler = new AnswerCompilerPass({
          ...(options.compilerOptions ?? {}),
          ...(knownTools !== undefined ? { tools: knownTools } : {}),
        });
        const activeCompiler = compiler;

        emitFrame({
          type: "answer.meta",
          protocol: PROTOCOL_VERSION,
          model,
          id: traceId,
        });

        if (fault.abortAt === 0) {
          earlyAbortAtZero = true;
        } else if (!streamAbort.signal.aborted) {
          let response: Response | undefined;
          try {
            response = await fetchImpl(`${magpieBaseUrl}/chat/completions`, {
              method: "POST",
              headers: upstreamHeaders("text/event-stream", "application/json"),
              body: JSON.stringify(upstreamBody),
              signal: upstreamAbort.signal,
            });
          } catch (error) {
            if (!streamAbort.signal.aborted) {
              upstreamError = {
                code: "E_UPSTREAM_NETWORK",
                message: sanitizeMessage(error, [apiKey]),
              };
            }
          }
          if (
            response !== undefined &&
            upstreamError === undefined &&
            !streamAbort.signal.aborted
          ) {
            if (!response.ok) {
              let detail = "";
              try {
                const text = await readResponseTextBounded(response, 8192);
                detail = extractErrorMessage(safeJsonParse(text)) || "";
              } catch {
                detail = "";
              }
              const message = detail.length > 0
                ? `Upstream returned HTTP ${response.status}: ${detail}`
                : `Upstream returned HTTP ${response.status}`;
              upstreamError = {
                code: "E_UPSTREAM_HTTP",
                message: sanitizeMessage(message, [apiKey]),
              };
            } else if (response.body === null || response.body === undefined) {
              upstreamError = {
                code: "E_UPSTREAM_STREAM",
                message: "Upstream returned an empty stream",
              };
            } else {
              const parser = new UpstreamSseParser();
              const reader = response.body.getReader();
              let stop = false;
              try {
                while (!stop) {
                  if (streamAbort.signal.aborted || emitter.aborted) break;
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value === undefined || value.byteLength === 0) continue;
                  for (const payload of parser.push(value)) {
                    const action = await handleUpstreamPayload(payload);
                    if (action === "stop") {
                      stop = true;
                      break;
                    }
                    if (streamAbort.signal.aborted || emitter.aborted) {
                      stop = true;
                      break;
                    }
                  }
                }
                if (
                  !stop &&
                  !streamAbort.signal.aborted &&
                  !emitter.aborted &&
                  upstreamError === undefined
                ) {
                  for (const payload of parser.flush()) {
                    const action = await handleUpstreamPayload(payload);
                    if (action === "stop") break;
                  }
                }
              } catch (error) {
                if (!streamAbort.signal.aborted && !emitter.aborted) {
                  upstreamError = {
                    code: "E_UPSTREAM_STREAM",
                    message: sanitizeMessage(error, [apiKey]),
                  };
                }
              } finally {
                try {
                  await reader.cancel();
                } catch {
                  // Ignore cancel failures.
                }
                try {
                  reader.releaseLock();
                } catch {
                  // Ignore lock release failures.
                }
              }
            }
          }
        }

        if (streamAbort.signal.aborted) return;

        if (!earlyAbortAtZero && !emitter.aborted) {
          await emitter.finish();
        }
        if (streamAbort.signal.aborted) return;

        const faultAborted = earlyAbortAtZero || emitter.aborted;
        let compileResult: CheckAnswerResult;
        try {
          compileResult = activeCompiler.finish();
        } catch {
          compileResult = emptyCompilerResult();
        }

        if (upstreamError !== undefined) {
          emitFrame({
            type: "answer.error",
            code: upstreamError.code,
            message: upstreamError.message,
          });
          emitFrame({ type: "answer.done", finishReason: "error" });
        } else if (faultAborted) {
          if (fault.abortMode === "clean") {
            emitFrame({ type: "answer.done", finishReason: "abort" });
          } else {
            hardClosed = true;
          }
        } else if (strict && !compileResult.stats.valid) {
          emitFrame({
            type: "answer.error",
            code: "E_ANSWER_INVALID",
            message: "Answer failed validation",
          });
          emitFrame({ type: "answer.done", finishReason: "error" });
        } else {
          const finishReason = mapFinishReason(finishReasonRaw);
          const done: AnswerDoneFrame = {
            type: "answer.done",
            finishReason,
          };
          if (usage !== undefined) done.usage = usage;
          emitFrame(done);
        }

        if (sourceScheduler !== undefined) sourceScheduler.finish();
        recordDiagnostics(compileResult);
        finished = true;
        try {
          hookAbort.abort();
        } catch {
          // Ignore abort failures.
        }
        // Hard abort terminates the stream right after the truncated deltas
        // with no `answer.done` frame (clean abort emits done/abort above).
        try {
          controller.close();
        } catch {
          // Ignore close failures after disconnect.
        }
        streamClosed = true;
      } catch (error) {
        if (
          !streamAbort.signal.aborted &&
          !streamClosed &&
          !finished
        ) {
          const message = sanitizeMessage(error, [apiKey]);
          emitFrame({ type: "answer.error", code: "E_GATEWAY", message });
          emitFrame({ type: "answer.done", finishReason: "error" });
          finished = true;
          try {
            controller.close();
          } catch {
            // Ignore close failures.
          }
          streamClosed = true;
        }
      } finally {
        if (sourceScheduler !== undefined) {
          if (
            streamAbort.signal.aborted ||
            hookAbort.signal.aborted ||
            request.signal.aborted
          ) {
            sourceScheduler.abort("disconnect");
          } else {
            sourceScheduler.finish();
          }
        }
        finished = true;
        try {
          hookAbort.abort();
        } catch {
          // Ignore abort failures.
        }
        try {
          upstreamAbort.abort();
        } catch {
          // Ignore abort failures.
        }
        try {
          request.signal.removeEventListener("abort", onRequestAbort);
        } catch {
          // Ignore listener cleanup failures.
        }
        activeAborters.delete(abortAll);
        if (!traceDiagnosticsWritten) {
          try {
            recordDiagnostics(
              compiler !== undefined
                ? compiler.finish()
                : emptyCompilerResult(),
            );
          } catch {
            // Ignore final trace failures.
          }
        }
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        activeController = controller;
        void runPipeline(controller).catch(() => {
          // Defensive last resort: never let an error escape unhandled or
          // leave the client stream/abort registry dangling.
          finished = true;
          streamClosed = true;
          try {
            hookAbort.abort();
          } catch {
            // Ignore abort failures.
          }
          try {
            upstreamAbort.abort();
          } catch {
            // Ignore abort failures.
          }
          activeAborters.delete(abortAll);
          try {
            controller.close();
          } catch {
            // Ignore close failures after disconnect.
          }
        });
      },
      cancel() {
        abortAll();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: sseHeadersFor(request),
    });
  };

  const handleListTraces = (request: Request): Response => {
    const traces = listTraceSummaries(traceDir);
    return jsonResponse(request, {
      ok: true,
      count: traces.length,
      traces,
    });
  };

  const handleGetTrace = (request: Request, rawId: string): Response => {
    const id = decodeIdSegment(rawId);
    if (id === null || !isValidTraceId(id)) {
      return errorResponse(
        request,
        400,
        "invalid_trace_id",
        "Trace id is invalid",
      );
    }
    const result = readTrace(traceDir, id);
    if (!result.ok) {
      return errorResponse(request, result.status, result.error, result.message);
    }
    return jsonResponse(request, {
      ok: true,
      id: result.id,
      header: result.header,
      entries: result.entries,
      frames: result.frames,
      diagnostics: result.diagnostics,
      stats: result.stats,
    });
  };

  const handleReplay = (
    request: Request,
    url: URL,
    rawId: string,
  ): Response => {
    const id = decodeIdSegment(rawId);
    if (id === null || !isValidTraceId(id)) {
      return errorResponse(
        request,
        400,
        "invalid_trace_id",
        "Trace id is invalid",
      );
    }
    const result = readTrace(traceDir, id);
    if (!result.ok) {
      return errorResponse(request, result.status, result.error, result.message);
    }
    const speed = clampReplaySpeed(url.searchParams.get("speed"));
    const frames: Array<{ t: number; frame: Frame }> = [];
    for (const entry of result.entries) {
      if (entry.type === TRACE_DIAGNOSTICS_TYPE) continue;
      const { t: rawT, ...frameFields } = entry;
      const parsed = parseFrame(frameFields);
      if (!parsed.ok || parsed.frame === undefined) continue;
      const t =
        typeof rawT === "number" && Number.isFinite(rawT) && rawT >= 0
          ? rawT
          : 0;
      frames.push({ t, frame: parsed.frame });
    }

    const streamAbort = new AbortController();
    const abortReplay = (): void => {
      try {
        streamAbort.abort();
      } catch {
        // Ignore abort failures.
      }
    };
    activeAborters.add(abortReplay);
    const onRequestAbort = (): void => abortReplay();
    if (request.signal.aborted) abortReplay();
    else request.signal.addEventListener("abort", onRequestAbort, { once: true });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        void (async () => {
          let closed = false;
          try {
            for (let i = 0; i < frames.length; i++) {
              if (streamAbort.signal.aborted) break;
              if (i > 0) {
                const delta = Math.max(0, frames[i].t - frames[i - 1].t);
                const delay = delta / speed;
                if (delay > 0) await sleep(delay, streamAbort.signal);
              }
              if (streamAbort.signal.aborted) break;
              const payload = `data: ${encodeFrame(frames[i].frame)}\n\n`;
              try {
                controller.enqueue(encoder.encode(payload));
              } catch {
                closed = true;
                break;
              }
            }
            if (!closed) {
              try {
                controller.close();
              } catch {
                // Ignore close failures after disconnect.
              }
            }
          } catch {
            if (!closed) {
              try {
                controller.close();
              } catch {
                // Ignore close failures.
              }
            }
          } finally {
            try {
              request.signal.removeEventListener("abort", onRequestAbort);
            } catch {
              // Ignore listener cleanup failures.
            }
            activeAborters.delete(abortReplay);
          }
        })();
      },
      cancel() {
        abortReplay();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: sseHeadersFor(request),
    });
  };

  const handleHoneypotReset = async (
    request: Request,
    url: URL,
  ): Promise<Response> => {
    let body: Record<string, unknown> | null = null;
    try {
      const bytes = await readBodyBytes(request, 8192);
      if (bytes.byteLength > 0) {
        const parsed = safeJsonParse(new TextDecoder().decode(bytes));
        if (isPlainRecord(parsed)) body = parsed;
      }
    } catch {
      body = null;
    }
    const queryFlag = (
      url.searchParams.get("file") ??
      url.searchParams.get("clearFile") ??
      ""
    )
      .trim()
      .toLowerCase();
    const clearFile =
      queryFlag === "1" ||
      queryFlag === "true" ||
      queryFlag === "yes" ||
      body?.clearFile === true ||
      body?.file === true;
    honeypot.reset({ clearFile });
    return jsonResponse(request, {
      ok: true,
      count: honeypot.count,
      clearedFile: clearFile,
    });
  };

  const handleRequest = async (
    request: Request,
    srv: BunServerLike,
  ): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return errorResponse(request, 400, "E_BAD_REQUEST", "Invalid URL");
    }
    const pathname = url.pathname;
    try {
      // Honeypot captures ALL methods (including OPTIONS) on /honey paths.
      if (isHoneypotPath(pathname)) {
        let ip: string | undefined;
        try {
          const info =
            typeof srv?.requestIP === "function" ? srv.requestIP(request) : null;
          if (info !== null && info !== undefined && typeof info.address === "string") {
            ip = info.address;
          }
        } catch {
          ip = undefined;
        }
        await honeypot.record(request, url, ip);
        return jsonResponse(request, { ok: true }, 200);
      }
      if (!isAllowedRequestHost(request, host)) {
        return errorResponse(request, 403, "host_forbidden", "Host is not allowed");
      }
      if (
        request.method !== "OPTIONS" &&
        !options.allowCrossSiteRequests &&
        isCrossSiteFetch(request)
      ) {
        return errorResponse(
          request,
          403,
          "cross_site_forbidden",
          "Cross-site requests are not allowed",
        );
      }
      if (request.method === "OPTIONS") return preflightResponse(request);
      if (pathname === "/health") {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return jsonResponse(request, {
          ok: true,
          protocol: PROTOCOL_VERSION,
          gateway: "iui-local-gateway",
          version: 1,
        });
      }
      if (pathname === "/lab/sample-image.png") {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return labSampleImageResponse(request);
      }
      if (pathname === "/models") {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return await handleModels(request);
      }
      if (pathname === "/answer") {
        if (request.method !== "POST") return methodNotAllowed(request, "POST");
        if (
          !isAllowedUnsafeRequest(request, options.allowCrossSiteRequests)
        ) {
          return errorResponse(
            request,
            403,
            "origin_forbidden",
            "Origin is not allowed",
          );
        }
        if (!isJsonContentType(request)) {
          return errorResponse(
            request,
            415,
            "unsupported_media_type",
            "Content-Type must be application/json",
          );
        }
        return await handleAnswer(request, url);
      }
      if (pathname === "/traces") {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return handleListTraces(request);
      }
      if (pathname.startsWith("/traces/")) {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return handleGetTrace(request, pathname.slice("/traces/".length));
      }
      if (pathname.startsWith("/replay/")) {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return handleReplay(request, url, pathname.slice("/replay/".length));
      }
      if (pathname === "/__honeypot") {
        if (request.method !== "GET") return methodNotAllowed(request, "GET");
        return jsonResponse(request, {
          ok: true,
          count: honeypot.count,
          entries: honeypot.list(),
        });
      }
      if (pathname === "/__honeypot/reset") {
        if (request.method !== "POST") return methodNotAllowed(request, "POST");
        if (
          !isAllowedUnsafeRequest(request, options.allowCrossSiteRequests)
        ) {
          return errorResponse(
            request,
            403,
            "origin_forbidden",
            "Origin is not allowed",
          );
        }
        return await handleHoneypotReset(request, url);
      }
      return errorResponse(request, 404, "not_found", "Not found");
    } catch (error) {
      if (error instanceof HttpError) {
        return errorResponse(request, error.status, error.code, error.message);
      }
      return errorResponse(
        request,
        500,
        "internal_error",
        "Internal gateway error",
      );
    }
  };

  const server = Bun.serve({
    hostname: host,
    port,
    idleTimeout: 255,
    fetch: (request, srv) =>
      handleRequest(request, srv as unknown as BunServerLike),
  }) as unknown as BunServerLike;

  const actualPort =
    typeof server.port === "number" && server.port > 0 ? server.port : port;
  const url = `http://${formatHostForUrl(host)}:${actualPort}`;

  return {
    url,
    host,
    port: actualPort,
    traceDir,
    honeyLogPath,
    server,
    close: async (): Promise<void> => {
      for (const abort of Array.from(activeAborters)) {
        try {
          abort();
        } catch {
          // Ignore abort failures.
        }
      }
      activeAborters.clear();
      try {
        await server.stop(true);
      } catch {
        // Ignore stop failures.
      }
    },
  };
}

/**
 * Default options for the canonical standalone gateway (`bun server/gateway.ts`):
 * registers the real server source tools (`weather.forecast`, `image.search`)
 * so early-trigger patches work out of the box. Caller overrides merge over
 * the default source tools (useful for tests injecting fakes).
 */
export function createDefaultGatewayOptions(
  overrides: GatewayOptions = {},
): GatewayOptions {
  return {
    ...overrides,
    sourceTools: {
      ...serverTools,
      ...(overrides.sourceTools ?? {}),
    },
  };
}

/** Start the gateway with default real server source tools registered. */
export function startDefaultGateway(
  overrides: GatewayOptions = {},
): GatewayHandle {
  return startGateway(createDefaultGatewayOptions(overrides));
}

if (import.meta.main) {
  const gateway = startDefaultGateway();
  console.log(`iui gateway listening on ${gateway.url}`);
  void warmWeatherService().catch(() => undefined);
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void gateway.close().finally(() => {
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
