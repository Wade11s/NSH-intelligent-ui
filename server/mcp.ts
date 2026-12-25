#!/usr/bin/env bun
/**
 * Stdio MCP server for NSH-intelligent-ui (IU-053, ecosystem).
 *
 * Zero npm dependencies: plain JSON-RPC 2.0 over stdio using newline-delimited
 * JSON messages (current MCP stdio transport). Content-Length header framing is
 * also accepted on input for compatibility with older clients. All responses
 * are emitted as single-line JSON on stdout; diagnostics go to stderr only.
 *
 * Tools (all static / offline, no GUI, no network):
 * - get_protocol_spec  read docs/SPEC.md sections as Markdown
 * - check_answer       static checkAnswer() validation with built-in specs
 * - render_preview     StreamLexer normalized Markdown + node plan preview
 *
 * Usage: bun server/mcp.ts   (normally spawned by an MCP client)
 */

import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import path from "node:path";
import { builtinSpecs, checkAnswer } from "../src/prompt/index.tsx";
import { createRegistry } from "../src/protocol/registry.ts";
import {
  StreamLexer,
  type NodePlan,
  type StreamLexerSnapshot,
} from "../src/stream/stream-lexer.ts";

export const MCP_SERVER_NAME = "nsh-intelligent-ui";
export const MCP_SERVER_VERSION = "0.1.0";
export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** Protocol versions this server can negotiate (newest first). */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2024-11-05",
] as const;
export const MCP_PROTOCOL = "iui/1";

/** Hard output cap for spec Markdown returned by `get_protocol_spec`. */
export const MAX_SPEC_CHARS = 120_000;
/** Hard input cap for `markdown` in `check_answer` / `render_preview`. */
export const MAX_MARKDOWN_CHARS = 200_000;
/** Maximum node plans summarized by `check_answer` / `render_preview`. */
export const MAX_PLAN_SUMMARY = 200;
/** Maximum accepted stdio frame body size in bytes (4 MiB). */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
/** Maximum accepted stdio header block size in bytes (64 KiB). */
export const MAX_HEADER_BYTES = 64 * 1024;

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpContentBlock {
  type: "text";
  text: string;
}

export interface McpToolResult {
  content: McpContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpContext {
  /** Override the path to docs/SPEC.md (tests / embedding). */
  specPath?: string;
  /** Provide spec Markdown directly instead of reading from disk. */
  specText?: string;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = Object.freeze([
  Object.freeze({
    name: "get_protocol_spec",
    description:
      'Read the iui/1 protocol specification (docs/SPEC.md) as Markdown. Omit "section" for the section outline, pass a section number such as "3.5", "5", or "3.5.1" for one section (including its subsections), or "all" for the full document. Static docs only.',
    inputSchema: {
      type: "object",
      properties: {
        section: {
          type: "string",
          description:
            'Section number (for example "3.5", "5", "3.5.1") or "all". Omit for the outline of available sections.',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: "check_answer",
    description:
      "Statically validate candidate IUI answer Markdown with checkAnswer() against the built-in component specs. Pure: no tools are called, no actions run, no logic executes, and no state is written. Returns ok/valid, diagnostics, stats, plan count and a plan summary.",
    inputSchema: {
      type: "object",
      properties: {
        markdown: {
          type: "string",
          description: "Complete IUI answer Markdown (Markdown + controlled PascalCase tags + optional logic blocks).",
        },
        allowInlineExpressions: {
          type: "boolean",
          description: "Allow inline {expr} interpolation (default true).",
        },
        allowLogic: {
          type: "boolean",
          description: "Validate logic blocks and Canvas draw functions (default true).",
        },
      },
      required: ["markdown"],
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: "render_preview",
    description:
      "Static preview of how IUI answer Markdown normalizes: runs StreamLexer (final snapshot, or streaming holdback when streaming=true) and returns normalized Markdown, heldBack tail, node plans (first 200), diagnostics and stats. In streaming mode ok/valid/diagnostics come from the streaming lexer snapshot (a held-back partial tag is not an error), while finalCheck always reports the current final-mode checkAnswer result (valid, diagnostics, stats). No pixels are rendered; use an NSH host with <IntelligentAnswer> for visual output.",
    inputSchema: {
      type: "object",
      properties: {
        markdown: {
          type: "string",
          description: "IUI answer Markdown to normalize.",
        },
        streaming: {
          type: "boolean",
          description: "Simulate streaming mode: withhold an incomplete trailing tag (default false).",
        },
      },
      required: ["markdown"],
      additionalProperties: false,
    },
  }),
]);

// ---------------------------------------------------------------------------
// Spec reading and section slicing
// ---------------------------------------------------------------------------

interface SpecHeading {
  number: string;
  title: string;
  hashes: number;
  line: number;
}

const SPEC_HEADING_RE = /^(#{2,3})\s+(\d+(?:\.\d+)*)\.?\s+(.*)$/;

function parseSpecHeadings(lines: readonly string[]): SpecHeading[] {
  const headings: SpecHeading[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = SPEC_HEADING_RE.exec(lines[i]);
    if (match === null) continue;
    headings.push({
      number: match[2],
      title: match[3].trim(),
      hashes: match[1].length,
      line: i,
    });
  }
  return headings;
}

function loadSpecText(context?: McpContext): string {
  if (typeof context?.specText === "string") return context.specText;
  const specPath =
    context?.specPath ??
    path.resolve(import.meta.dir, "..", "docs", "SPEC.md");
  return readFileSync(specPath, "utf8");
}

function normalizeSectionNumber(value: string): string {
  return value
    .trim()
    .replace(/^§\s*/, "")
    .replace(/^section\s+/i, "")
    .replace(/\.+$/, "");
}

function sectionList(headings: readonly SpecHeading[]): Array<{
  number: string;
  title: string;
}> {
  return headings.map((heading) => ({
    number: heading.number,
    title: heading.title,
  }));
}

export interface SpecSliceResult {
  ok: boolean;
  section?: string;
  title?: string;
  markdown?: string;
  chars?: number;
  truncated?: boolean;
  totalChars?: number;
  error?: string;
  sections?: Array<{ number: string; title: string }>;
}

/** Slice one numbered SPEC section (including its numbered subsections). */
export function sliceProtocolSpec(text: string, rawSection?: string): SpecSliceResult {
  const lines = text.split(/\r?\n/);
  const headings = parseSpecHeadings(lines);
  const sections = sectionList(headings);
  const totalChars = text.length;

  if (rawSection === undefined || rawSection.trim().length === 0) {
    return {
      ok: true,
      section: "outline",
      title: "NSH-intelligent-ui SPEC (iui/1)",
      chars: 0,
      totalChars,
      sections,
    };
  }

  const section = normalizeSectionNumber(rawSection);
  if (section.toLowerCase() === "all") {
    const truncated = text.length > MAX_SPEC_CHARS;
    const markdown = truncated ? text.slice(0, MAX_SPEC_CHARS) : text;
    return {
      ok: true,
      section: "all",
      title: "NSH-intelligent-ui SPEC (iui/1)",
      markdown,
      chars: markdown.length,
      truncated,
      totalChars,
      sections,
    };
  }

  const index = headings.findIndex((heading) => heading.number === section);
  if (index < 0) {
    return {
      ok: false,
      error: `Unknown SPEC section "${rawSection}"; available sections are listed in "sections".`,
      sections,
      totalChars,
    };
  }
  const target = headings[index];
  let endLine = lines.length;
  for (let next = index + 1; next < headings.length; next += 1) {
    const candidate = headings[next];
    if (
      candidate.number !== target.number &&
      !candidate.number.startsWith(`${target.number}.`)
    ) {
      endLine = candidate.line;
      break;
    }
  }
  const rawMarkdown = lines.slice(target.line, endLine).join("\n").trimEnd();
  const truncated = rawMarkdown.length > MAX_SPEC_CHARS;
  const markdown = truncated
    ? rawMarkdown.slice(0, MAX_SPEC_CHARS)
    : rawMarkdown;
  return {
    ok: true,
    section: target.number,
    title: target.title,
    markdown,
    chars: markdown.length,
    truncated,
    totalChars,
    sections,
  };
}

// ---------------------------------------------------------------------------
// Tool result helpers
// ---------------------------------------------------------------------------

function jsonRpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function toolSuccess(payload: unknown): McpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolFailure(message: string, details?: Record<string, unknown>): McpToolResult {
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    structuredContent: { ok: false, error: message, ...(details ?? {}) },
    isError: true,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summarizePlan(plan: NodePlan): Record<string, unknown> {
  return {
    key: plan.key,
    name: plan.name,
    kind: plan.kind,
    childrenAllowed: plan.childrenAllowed,
    position: plan.position,
    hasSource: plan.source !== undefined,
    ...(plan.source !== undefined ? { sourceName: plan.source.name } : {}),
  };
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

export function runGetProtocolSpec(
  args: Record<string, unknown>,
  context?: McpContext,
): McpToolResult {
  const section = args.section;
  if (section !== undefined && typeof section !== "string") {
    return toolFailure('get_protocol_spec: "section" must be a string');
  }
  let specText: string;
  try {
    specText = loadSpecText(context);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return toolFailure(`get_protocol_spec: cannot read docs/SPEC.md (${message})`);
  }
  const sliced = sliceProtocolSpec(specText, section);
  if (!sliced.ok) {
    return toolSuccess({ ...sliced, protocol: MCP_PROTOCOL });
  }
  if (sliced.section === "outline") {
    return toolSuccess({
      ...sliced,
      protocol: MCP_PROTOCOL,
      hint: 'Pass section: "3.5", "5", or "all" for Markdown content.',
    });
  }
  return toolSuccess({ ...sliced, protocol: MCP_PROTOCOL });
}

export function runCheckAnswerTool(args: Record<string, unknown>): McpToolResult {
  const markdown = args.markdown;
  if (typeof markdown !== "string") {
    return toolFailure('check_answer: "markdown" is required and must be a string');
  }
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    return toolFailure(
      `check_answer: markdown exceeds ${MAX_MARKDOWN_CHARS} characters (${markdown.length})`,
    );
  }
  const allowInlineExpressions = args.allowInlineExpressions;
  if (
    allowInlineExpressions !== undefined &&
    typeof allowInlineExpressions !== "boolean"
  ) {
    return toolFailure(
      'check_answer: "allowInlineExpressions" must be a boolean',
    );
  }
  const allowLogic = args.allowLogic;
  if (allowLogic !== undefined && typeof allowLogic !== "boolean") {
    return toolFailure('check_answer: "allowLogic" must be a boolean');
  }
  try {
    const result = checkAnswer(markdown, {
      specs: builtinSpecs(),
      ...(allowInlineExpressions !== undefined ? { allowInlineExpressions } : {}),
      ...(allowLogic !== undefined ? { allowLogic } : {}),
    });
    const plans = result.plans;
    const summary = plans.slice(0, MAX_PLAN_SUMMARY).map(summarizePlan);
    const payload = {
      ok: result.stats.valid,
      valid: result.stats.valid,
      diagnostics: result.diagnostics,
      stats: result.stats,
      planCount: plans.length,
      plansSummary: summary,
      plansTruncated: plans.length > MAX_PLAN_SUMMARY,
    };
    return toolSuccess(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return toolFailure(`check_answer failed: ${message}`);
  }
}

/**
 * Static render preview: StreamLexer normalized Markdown, heldBack tail and
 * node plans (first MAX_PLAN_SUMMARY) plus diagnostics/stats. With
 * `streaming: true`, ok/valid/diagnostics come from the streaming snapshot (a
 * held-back partial tag is not an error); `finalCheck` always carries the
 * current final-mode checkAnswer result for comparison.
 */
export function runRenderPreviewTool(args: Record<string, unknown>): McpToolResult {
  const markdown = args.markdown;
  if (typeof markdown !== "string") {
    return toolFailure('render_preview: "markdown" is required and must be a string');
  }
  if (markdown.length > MAX_MARKDOWN_CHARS) {
    return toolFailure(
      `render_preview: markdown exceeds ${MAX_MARKDOWN_CHARS} characters (${markdown.length})`,
    );
  }
  const streaming = args.streaming;
  if (streaming !== undefined && typeof streaming !== "boolean") {
    return toolFailure('render_preview: "streaming" must be a boolean');
  }
  try {
    const isStreaming = streaming === true;
    const registry = createRegistry(builtinSpecs());
    const lexer = new StreamLexer({
      registry,
      streaming: isStreaming,
      allowInlineExpressions: true,
    });
    const snapshot: StreamLexerSnapshot = lexer.setRaw(markdown);
    const finalResult = checkAnswer(markdown, { registry });
    const planList: NodePlan[] = [];
    snapshot.plans.forEach((plan) => planList.push(plan));

    const finalCheck = {
      valid: finalResult.stats.valid,
      diagnostics: finalResult.diagnostics,
      stats: finalResult.stats,
    };

    let ok = finalResult.stats.valid;
    let diagnostics = finalResult.diagnostics;
    let stats = finalResult.stats;
    if (isStreaming) {
      // In streaming mode an incomplete tag is held back, not an error: report
      // the streaming snapshot's own diagnostics and validity.
      diagnostics = snapshot.diagnostics.slice();
      const error = diagnostics.filter((d) => d.severity === "error").length;
      const warning = diagnostics.filter((d) => d.severity === "warning").length;
      const info = diagnostics.filter((d) => d.severity === "info").length;
      ok = error === 0;
      stats = {
        ...finalResult.stats,
        chars: markdown.length,
        tags: planList.length,
        nodes: planList.length,
        plans: planList.length,
        valid: ok,
        truncated: snapshot.truncated,
        diagnostics: {
          total: diagnostics.length,
          retained: diagnostics.length,
          suppressed: 0,
          error,
          warning,
          info,
        },
      };
    }

    const payload = {
      ok,
      valid: ok,
      streaming: isStreaming,
      normalized: snapshot.normalized,
      heldBack: snapshot.heldBack,
      truncated: snapshot.truncated,
      plans: planList.slice(0, MAX_PLAN_SUMMARY).map(summarizePlan),
      totalPlans: planList.length,
      plansTruncated: planList.length > MAX_PLAN_SUMMARY,
      diagnostics,
      stats,
      finalCheck,
      note:
        "Static normalized Markdown and node-plan preview only; no pixels are rendered. finalCheck reports the current final-mode checkAnswer result.",
    };
    return toolSuccess(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return toolFailure(`render_preview failed: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// MCP / JSON-RPC 2.0 request handling
// ---------------------------------------------------------------------------

function callTool(
  name: string,
  args: Record<string, unknown>,
  context?: McpContext,
): McpToolResult {
  switch (name) {
    case "get_protocol_spec":
      return runGetProtocolSpec(args, context);
    case "check_answer":
      return runCheckAnswerTool(args);
    case "render_preview":
      return runRenderPreviewTool(args);
    default:
      return toolFailure(`Unknown tool "${name}"`);
  }
}

function isValidRpcId(value: unknown): value is JsonRpcId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function handleSingleMessage(
  message: unknown,
  context?: McpContext,
): JsonRpcResponse | undefined {
  if (!isPlainRecord(message)) {
    return jsonRpcError(null, -32600, "Invalid Request");
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  const rawId = message.id;
  const idValid = !hasId || isValidRpcId(rawId);
  const responseId: JsonRpcId =
    hasId && isValidRpcId(rawId) ? rawId : null;
  if (message.jsonrpc !== "2.0") {
    return jsonRpcError(responseId, -32600, "Invalid Request");
  }
  if (!idValid) {
    return jsonRpcError(null, -32600, "Invalid Request");
  }
  const method = message.method;
  if (typeof method !== "string") {
    return jsonRpcError(responseId, -32600, "Invalid Request");
  }
  const isNotification = !hasId;
  if (isNotification) {
    // Valid notifications (JSON-RPC 2.0, no own id) never receive a response.
    return undefined;
  }
  const id: JsonRpcId = responseId;

  const params = isPlainRecord(message.params) ? message.params : undefined;

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      const protocolVersion =
        typeof requested === "string" &&
        (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : MCP_PROTOCOL_VERSION;
      return jsonRpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
        },
      });
    }
    case "ping":
      return jsonRpcResult(id, {});
    case "tools/list":
      return jsonRpcResult(id, { tools: MCP_TOOLS });
    case "tools/call": {
      if (params === undefined || typeof params.name !== "string") {
        return jsonRpcError(id, -32602, "Invalid params");
      }
      const rawArgs = params.arguments;
      if (rawArgs !== undefined && !isPlainRecord(rawArgs)) {
        return jsonRpcResult(
          id,
          toolFailure("tools/call: arguments must be an object"),
        );
      }
      const args = rawArgs ?? {};
      return jsonRpcResult(id, callTool(params.name, args, context));
    }
    default:
      return jsonRpcError(id, -32601, "Method not found");
  }
}

/**
 * Handle one JSON-RPC 2.0 message (object or batch array). Notifications
 * return `undefined`; batch requests return an array of responses (or
 * `undefined` when every entry was a notification).
 */
export function handleMcpRequest(
  message: unknown,
  context?: McpContext,
): JsonRpcResponse | JsonRpcResponse[] | undefined {
  if (Array.isArray(message)) {
    if (message.length === 0) {
      return jsonRpcError(null, -32600, "Invalid Request");
    }
    const responses: JsonRpcResponse[] = [];
    for (const entry of message) {
      const response = handleSingleMessage(entry, context);
      if (response !== undefined) responses.push(response);
    }
    return responses.length > 0 ? responses : undefined;
  }
  return handleSingleMessage(message, context);
}

/**
 * Parse one input line and handle it. Malformed JSON returns a -32700 parse
 * error response with `id: null` and never throws.
 */
export function handleMcpLine(
  line: string,
  context?: McpContext,
): JsonRpcResponse | JsonRpcResponse[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return jsonRpcError(null, -32700, "Parse error");
  }
  return handleMcpRequest(parsed, context);
}

// ---------------------------------------------------------------------------
// Stdio transport (newline-delimited JSON; Content-Length input compatible)
// ---------------------------------------------------------------------------

const HEADER_END_CRLF = Buffer.from("\r\n\r\n");
const HEADER_END_LF = Buffer.from("\n\n");

function findHeaderEnd(buffer: Buffer): { headerEnd: number; bodyStart: number } | undefined {
  const crlf = buffer.indexOf(HEADER_END_CRLF);
  const lf = buffer.indexOf(HEADER_END_LF);
  if (crlf < 0 && lf < 0) return undefined;
  if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
    return { headerEnd: crlf, bodyStart: crlf + HEADER_END_CRLF.length };
  }
  return { headerEnd: lf, bodyStart: lf + HEADER_END_LF.length };
}

function looksLikeHeaderFrame(buffer: Buffer): boolean {
  const sample = buffer
    .subarray(0, Math.min(buffer.length, 64))
    .toString("latin1")
    .toLowerCase();
  return /^content-(length|type)\s*:/.test(sample);
}

/** Non-JSON sentinel returned for malformed frames -> handleMcpLine emits -32700. */
const INVALID_FRAME_LINE = "<invalid header frame>";

function parseContentLength(headerText: string): number | undefined {
  let found: number | undefined;
  for (const rawLine of headerText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return undefined;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(name)) return undefined;
    if (name.toLowerCase() !== "content-length") continue;
    if (!/^\d+$/.test(value)) return undefined;
    const parsed = Number.parseInt(value, 10);
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < 0 ||
      parsed > MAX_FRAME_BYTES
    ) {
      return undefined;
    }
    if (found !== undefined && found !== parsed) return undefined;
    found = parsed;
  }
  return found;
}

/** Find the start of the next newline-delimited JSON object/array line. */
function findNextJsonLineStart(buffer: Buffer, from = 0): number {
  let search = from;
  while (search < buffer.length) {
    const newline = buffer.indexOf(0x0a, search);
    if (newline < 0) return -1;
    let next = newline + 1;
    while (
      next < buffer.length &&
      (buffer[next] === 0x0d ||
        buffer[next] === 0x0a ||
        buffer[next] === 0x20 ||
        buffer[next] === 0x09)
    ) {
      next += 1;
    }
    if (next < buffer.length && (buffer[next] === 0x7b || buffer[next] === 0x5b)) {
      return next;
    }
    search = newline + 1;
  }
  return -1;
}

/** Incremental stdio message framer supporting newline and Content-Length framing. */
export class McpStdioParser {
  private buffer: Buffer = Buffer.alloc(0);

  /** Current buffered byte count (for bounded-buffer tests/diagnostics). */
  get bufferedBytes(): number {
    return this.buffer.length;
  }

  push(chunk: string | Uint8Array): string[] {
    const incoming =
      typeof chunk === "string"
        ? Buffer.from(chunk, "utf8")
        : Buffer.from(chunk);
    if (incoming.length === 0) return [];
    this.buffer =
      this.buffer.length === 0
        ? incoming
        : Buffer.concat([this.buffer, incoming]);
    const messages: string[] = [];

    while (this.buffer.length > 0) {
      if (looksLikeHeaderFrame(this.buffer)) {
        const header = findHeaderEnd(this.buffer);
        if (header === undefined) {
          if (this.buffer.length > MAX_HEADER_BYTES) {
            // Oversized header block without a terminator: report a parse
            // error and resync at the next JSON line (or clear the buffer).
            messages.push(INVALID_FRAME_LINE);
            const resync = findNextJsonLineStart(this.buffer);
            this.buffer =
              resync >= 0 ? this.buffer.subarray(resync) : Buffer.alloc(0);
            continue;
          }
          break;
        }
        if (header.headerEnd > MAX_HEADER_BYTES) {
          messages.push(INVALID_FRAME_LINE);
          this.buffer = this.buffer.subarray(header.bodyStart);
          continue;
        }
        const headerText = this.buffer
          .subarray(0, header.headerEnd)
          .toString("utf8");
        const length = parseContentLength(headerText);
        if (length === undefined) {
          // Invalid header (bad syntax or out-of-range Content-Length): emit a
          // parse error and drop only this header block, preserving any
          // subsequent buffered messages for resync.
          messages.push(INVALID_FRAME_LINE);
          this.buffer = this.buffer.subarray(header.bodyStart);
          continue;
        }
        const bodyEnd = header.bodyStart + length;
        if (this.buffer.length < bodyEnd) break;
        messages.push(
          this.buffer.subarray(header.bodyStart, bodyEnd).toString("utf8"),
        );
        this.buffer = this.buffer.subarray(bodyEnd);
        continue;
      }
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) break;
      let line = this.buffer.subarray(0, newline).toString("utf8");
      this.buffer = this.buffer.subarray(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim().length === 0) continue;
      messages.push(line);
    }
    return messages;
  }

  flush(): string[] {
    if (this.buffer.length === 0) return [];
    const rest = this.buffer.toString("utf8").trim();
    this.buffer = Buffer.alloc(0);
    return rest.length > 0 ? [rest] : [];
  }
}

export interface McpStdioWriters {
  write: (text: string) => void;
  writeError?: (text: string) => void;
}

function emitResponse(
  response: JsonRpcResponse | JsonRpcResponse[] | undefined,
  io: McpStdioWriters,
): void {
  if (response === undefined) return;
  // JSON.stringify never contains raw newlines, so each response is exactly
  // one newline-delimited JSON message on stdout.
  io.write(`${JSON.stringify(response)}\n`);
}

/**
 * Process a sequence of framed messages, writing JSON-RPC responses via `io`.
 * Exported for deterministic transport tests without spawning a process.
 */
export function processMcpMessages(
  messages: readonly string[],
  io: McpStdioWriters,
  context?: McpContext,
): void {
  for (const message of messages) {
    try {
      const response = handleMcpLine(message, context);
      emitResponse(response, io);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (io.writeError !== undefined) {
        io.writeError(`mcp: internal message error: ${detail}\n`);
      }
      emitResponse(jsonRpcError(null, -32603, "Internal error"), io);
    }
  }
}

/**
 * Run the blocking stdio server loop until stdin ends. Logs/diagnostics go to
 * stderr only; stdout carries strict JSON-RPC messages.
 */
export async function runMcpStdio(
  input: AsyncIterable<Uint8Array | string> = process.stdin as AsyncIterable<Uint8Array>,
  io: McpStdioWriters = {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
  },
  context?: McpContext,
): Promise<void> {
  const parser = new McpStdioParser();
  try {
    for await (const chunk of input) {
      const messages = parser.push(chunk);
      processMcpMessages(messages, io, context);
    }
    processMcpMessages(parser.flush(), io, context);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (io.writeError !== undefined) {
      io.writeError(`mcp: stdin read failed: ${detail}\n`);
    }
  }
}

if (import.meta.main) {
  runMcpStdio().then(
    () => {
      process.exitCode = 0;
    },
    (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(`mcp: fatal error: ${detail}\n`);
      process.exitCode = 1;
    },
  );
}
