import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { startGateway, type GatewayHandle, type GatewayOptions } from "./gateway.ts";
import { readAnswerFrames } from "../src/protocol/sse.ts";
import type { Frame } from "../src/protocol/frames.ts";

// ---------------------------------------------------------------------------
// Test helpers: fake Magpie upstream + SSE script builders
// ---------------------------------------------------------------------------

type FakeHandler = (
  req: Request,
  url: URL,
  body: any,
  ctx: { aborted: () => boolean },
) => Response | Promise<Response>;

interface CapturedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

class FakeMagpie {
  server: any;
  url: string;
  requests: CapturedRequest[] = [];
  abortedCount = 0;
  handler: FakeHandler;

  constructor() {
    this.handler = () =>
      new Response(JSON.stringify({ error: { message: "no handler" } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 255,
      fetch: async (req: Request) => {
        const url = new URL(req.url);
        let body: any = null;
        const text = await req.text().catch(() => "");
        if (text.length > 0) {
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
        const headers: Record<string, string> = {};
        req.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
        this.requests.push({
          method: req.method,
          path: url.pathname,
          headers,
          body,
        });
        let aborted = false;
        req.signal.addEventListener("abort", () => {
          aborted = true;
          this.abortedCount += 1;
        });
        try {
          return await this.handler(req, url, body, {
            aborted: () => aborted || req.signal.aborted,
          });
        } catch (error) {
          return new Response(
            JSON.stringify({ error: { message: String(error) } }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
      },
    });
    this.url = `http://127.0.0.1:${this.server.port}/v1`;
  }

  reset(): void {
    this.requests = [];
    this.abortedCount = 0;
  }

  async close(): Promise<void> {
    try {
      await this.server.stop(true);
    } catch {
      // Already closed.
    }
  }
}

interface Setup {
  fake: FakeMagpie;
  tmpDir: string;
  gateway: GatewayHandle;
}

async function withGateway(
  fn: (ctx: Setup) => Promise<void>,
  overrides: Partial<GatewayOptions> = {},
): Promise<void> {
  const fake = new FakeMagpie();
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "iui-gw-test-"));
  const gateway = startGateway({
    host: "127.0.0.1",
    port: 0,
    magpieBaseUrl: fake.url,
    traceDir: path.join(tmpDir, "traces"),
    honeyLogPath: path.join(tmpDir, "honey.log"),
    ...overrides,
  });
  try {
    await fn({ fake, tmpDir, gateway });
  } finally {
    await gateway.close();
    await fake.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const BASIC_BODY = {
  model: "test-model",
  messages: [{ role: "user", content: "Hello" }],
};

function openAiChunk(fields: {
  reasoning?: string;
  content?: string;
  finish?: string | null;
  usage?: Record<string, unknown>;
  choices?: unknown[];
}): string {
  const chunk: Record<string, unknown> = {
    id: "cmpl-test",
    object: "chat.completion.chunk",
    choices:
      fields.choices !== undefined
        ? fields.choices
        : [
            {
              index: 0,
              delta: {
                ...(fields.reasoning !== undefined
                  ? { reasoning_content: fields.reasoning }
                  : {}),
                ...(fields.content !== undefined
                  ? { content: fields.content }
                  : {}),
              },
              finish_reason: fields.finish ?? null,
            },
          ],
  };
  if (fields.usage !== undefined) chunk.usage = fields.usage;
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

function scriptedSse(
  parts: Array<{
    reasoning?: string;
    content?: string;
    finish?: string | null;
    usage?: Record<string, unknown>;
  }>,
  options: { includeDone?: boolean; usage?: Record<string, unknown> } = {},
): string {
  let out = "";
  for (const part of parts) {
    out += openAiChunk(part);
  }
  if (options.usage !== undefined) {
    out += openAiChunk({ choices: [], usage: options.usage });
  }
  if (options.includeDone !== false) out += "data: [DONE]\n\n";
  return out;
}

function sseResponseFromBytes(
  text: string,
  options: {
    chunkBytes?: number;
    delayMs?: number;
    delayEvery?: number;
    onCancel?: () => void;
  } = {},
): Response {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  const size =
    typeof options.chunkBytes === "number" && options.chunkBytes > 0
      ? Math.floor(options.chunkBytes)
      : bytes.length;
  for (let i = 0; i < bytes.length; i += size) {
    chunks.push(bytes.slice(i, Math.min(bytes.length, i + size)));
  }
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      void (async () => {
        try {
          for (let i = 0; i < chunks.length; i++) {
            if (cancelled) break;
            controller.enqueue(chunks[i]);
            const every = options.delayEvery ?? 1;
            if (options.delayMs && options.delayMs > 0 && (i + 1) % every === 0) {
              await new Promise<void>((resolve) => {
                timer = setTimeout(resolve, options.delayMs as number);
              });
            }
          }
          if (!cancelled) {
            try {
              controller.close();
            } catch {
              // Ignore close failures.
            }
          }
        } catch {
          // Ignore enqueue failures after cancel.
        }
      })();
    },
    cancel() {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      options.onCancel?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** Enqueue each SSE event string, sleeping `delayMs` between events. */
function delayedSseResponse(
  events: string[],
  delayMs: number,
  hooks: { onCancel?: () => void } = {},
): Response {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      void (async () => {
        try {
          for (const event of events) {
            if (cancelled) break;
            controller.enqueue(encoder.encode(event));
            await new Promise<void>((resolve) => {
              timer = setTimeout(resolve, delayMs);
            });
          }
          if (!cancelled) {
            try {
              controller.close();
            } catch {
              // Ignore close failures.
            }
          }
        } catch {
          // Ignore enqueue failures after cancel.
        }
      })();
    },
    cancel() {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      hooks.onCancel?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function collectFrames(response: Response): Promise<Frame[]> {
  const frames: Frame[] = [];
  for await (const frame of readAnswerFrames(response)) {
    frames.push(frame);
  }
  return frames;
}

async function postAnswer(
  gatewayUrl: string,
  body: unknown,
  query = "",
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(`${gatewayUrl}/answer${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal !== undefined ? { signal } : {}),
  });
}

function answerText(frames: Frame[]): string {
  return frames
    .filter((f): f is Extract<Frame, { type: "answer.delta" }> => f.type === "answer.delta")
    .map((f) => f.text)
    .join("");
}

function reasoningText(frames: Frame[]): string {
  return frames
    .filter((f): f is Extract<Frame, { type: "reasoning.delta" }> => f.type === "reasoning.delta")
    .map((f) => f.text)
    .join("");
}

function traceFiles(tmpDir: string): string[] {
  const dir = path.join(tmpDir, "traces");
  if (!existsSync(dir)) return [];
  return readdirSafe(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => path.join(dir, name));
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function readTraceLines(filePath: string): any[] {
  return readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function readOnlyTrace(tmpDir: string): { filePath: string; lines: any[] } {
  const files = traceFiles(tmpDir);
  expect(files.length).toBe(1);
  return { filePath: files[0], lines: readTraceLines(files[0]) };
}

function findDiagnosticsLine(lines: any[]): any {
  const line = lines.find((entry) => entry.type === "trace.diagnostics");
  expect(line).toBeDefined();
  return line;
}

// ---------------------------------------------------------------------------
// Health, CORS, routing
// ---------------------------------------------------------------------------

describe("gateway health and CORS", () => {
  test("GET /health returns ok + protocol and local CORS only", async () => {
    await withGateway(async ({ gateway }) => {
      const res = await fetch(`${gateway.url}/health`, {
        headers: { Origin: "http://localhost:5173" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(
        "http://localhost:5173",
      );
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.protocol).toBe("iui/1");

      const localIp = await fetch(`${gateway.url}/health`, {
        headers: { Origin: "http://127.0.0.1:3000" },
      });
      expect(localIp.headers.get("access-control-allow-origin")).toBe(
        "http://127.0.0.1:3000",
      );

      for (const evil of [
        "https://evil.example",
        "http://localhost.evil.com",
        "http://127.0.0.1.evil.com:3000",
        "http://192.168.1.5:3000",
      ]) {
        const resEvil = await fetch(`${gateway.url}/health`, {
          headers: { Origin: evil },
        });
        expect(resEvil.status).toBe(200);
        expect(resEvil.headers.get("access-control-allow-origin")).toBeNull();
      }
    });
  });

  test("OPTIONS preflight: 204 for local origins, no CORS for evil origins", async () => {
    await withGateway(async ({ gateway }) => {
      const ok = await fetch(`${gateway.url}/answer`, {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:8080",
          "Access-Control-Request-Method": "POST",
        },
      });
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(
        "http://localhost:8080",
      );

      const evil = await fetch(`${gateway.url}/answer`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
          "Access-Control-Request-Method": "POST",
        },
      });
      expect(evil.status).toBe(403);
      expect(evil.headers.get("access-control-allow-origin")).toBeNull();

      const noOrigin = await fetch(`${gateway.url}/answer`, {
        method: "OPTIONS",
      });
      expect(noOrigin.status).toBe(204);
      expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  test("routing: 404 unknown, 405 wrong method with Allow", async () => {
    await withGateway(async ({ gateway }) => {
      const missing = await fetch(`${gateway.url}/nope`);
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toBe("not_found");

      const wrong = await fetch(`${gateway.url}/health`, { method: "POST" });
      expect(wrong.status).toBe(405);
      expect(wrong.headers.get("allow")).toBe("GET");
    });
  });
});

describe("loopback request guards (Host / Origin / Content-Type)", () => {
  const validBody = JSON.stringify({
    model: "test-model",
    messages: [{ role: "user", content: "hi" }],
  });

  test("evil Host header is rejected with 403 on /traces, /health and /answer", async () => {
    await withGateway(async ({ fake, gateway }) => {
      const before = fake.requests.length;
      for (const host of ["attacker.example:8788", "127.0.0.1.evil.com:8788"]) {
        const traces = await fetch(`${gateway.url}/traces`, { headers: { Host: host } });
        expect(traces.status).toBe(403);
        expect((await traces.json()).error).toBe("host_forbidden");

        const health = await fetch(`${gateway.url}/health`, { headers: { Host: host } });
        expect(health.status).toBe(403);

        const answer = await fetch(`${gateway.url}/answer`, {
          method: "POST",
          headers: { Host: host, "Content-Type": "application/json" },
          body: validBody,
        });
        expect(answer.status).toBe(403);
      }
      expect(fake.requests.length).toBe(before);
    });
  });

  test("cross-site POST /answer is rejected before upstream fetch, for any Content-Type", async () => {
    await withGateway(async ({ fake, gateway }) => {
      const before = fake.requests.length;
      const evilJson = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
        body: validBody,
      });
      expect(evilJson.status).toBe(403);
      expect(evilJson.headers.get("access-control-allow-origin")).toBeNull();

      const simple = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { Origin: "https://evil.example", "Content-Type": "text/plain" },
        body: validBody,
      });
      expect(simple.status).toBe(403);

      const fetchMeta = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
        body: validBody,
      });
      expect(fetchMeta.status).toBe(403);
      expect(fake.requests.length).toBe(before);

      const okLoopbackOrigin = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { Origin: "http://localhost:5173", "Content-Type": "application/json; charset=utf-8" },
        body: validBody,
      });
      expect(okLoopbackOrigin.status).toBe(200);
      expect(okLoopbackOrigin.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
      await okLoopbackOrigin.text();

      const nativeNoOrigin = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validBody,
      });
      expect(nativeNoOrigin.status).toBe(200);
      await nativeNoOrigin.text();
    });
  });

  test("non-JSON Content-Type on /answer returns 415 with zero upstream calls", async () => {
    await withGateway(async ({ fake, gateway }) => {
      const before = fake.requests.length;
      for (const ct of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
        const res = await fetch(`${gateway.url}/answer`, {
          method: "POST",
          headers: { "Content-Type": ct },
          body: validBody,
        });
        expect(res.status).toBe(415);
        expect((await res.json()).error).toBe("unsupported_media_type");
      }
      expect(fake.requests.length).toBe(before);
    });
  });

  test("cross-site honeypot reset is blocked without wiping evidence; /honey trap stays open", async () => {
    await withGateway(async ({ gateway, tmpDir }) => {
      const honeyLog = `${tmpDir}/honey.log`;
      await fetch(`${gateway.url}/honey?secret=probe`, {
        method: "POST",
        headers: { Host: "attacker.example", Origin: "https://evil.example" },
        body: "x=1",
      });
      const beforeView = await (await fetch(`${gateway.url}/__honeypot`)).json();
      expect(beforeView.count).toBe(1);
      const beforeFile = readFileSync(honeyLog, "utf8");
      expect(beforeFile.length).toBeGreaterThan(0);

      for (const headers of [
        { Origin: "https://evil.example" },
        { "Sec-Fetch-Site": "cross-site" },
        { Host: "attacker.example:8788" },
      ]) {
        const blocked = await fetch(`${gateway.url}/__honeypot/reset?file=1`, { method: "POST", headers });
        expect(blocked.status).toBe(403);
      }
      expect(readFileSync(honeyLog, "utf8")).toBe(beforeFile);
      expect((await (await fetch(`${gateway.url}/__honeypot`)).json()).count).toBe(1);

      const localReset = await fetch(`${gateway.url}/__honeypot/reset?file=1`, { method: "POST" });
      expect(localReset.status).toBe(200);
      expect(readFileSync(honeyLog, "utf8")).toBe("");
    });
  });
});

// ---------------------------------------------------------------------------
// /models proxy
// ---------------------------------------------------------------------------

describe("GET /models", () => {
  test("proxies upstream data, sends key upstream only, sanitizes failures", async () => {
    await withGateway(
      async ({ fake, gateway }) => {
        fake.handler = (_req, url) => {
          if (url.pathname === "/v1/models") {
            return new Response(
              JSON.stringify({
                object: "list",
                data: [
                  { id: "workbuddy/kimi-k3.2-flash", owned_by: "x" },
                  { id: "other-model" },
                ],
                extra: "dropped",
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response("not found", { status: 404 });
        };

        const res = await fetch(`${gateway.url}/models`, {
          headers: { Origin: "http://localhost:5173" },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("access-control-allow-origin")).toBe(
          "http://localhost:5173",
        );
        const body = await res.json();
        expect(body).toEqual({
          data: [
            { id: "workbuddy/kimi-k3.2-flash", owned_by: "x" },
            { id: "other-model" },
          ],
        });
        expect(JSON.stringify(body)).not.toContain("sk-secret-test");
        expect(fake.requests.length).toBe(1);
        expect(fake.requests[0].method).toBe("GET");
        expect(fake.requests[0].path).toBe("/v1/models");
        expect(fake.requests[0].headers.authorization).toBe(
          "Bearer sk-secret-test",
        );

        // Upstream non-200 -> sanitized 502.
        fake.handler = () =>
          new Response(
            JSON.stringify({
              error: { message: "upstream exploded with sk-secret-test" },
            }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        const failed = await fetch(`${gateway.url}/models`);
        expect(failed.status).toBe(502);
        const failedBody = await failed.json();
        expect(failedBody.ok).toBe(false);
        expect(failedBody.error).toBe("upstream_error");
        expect(failedBody.message).toContain("500");
        expect(failedBody.message).not.toContain("sk-secret-test");
        expect(JSON.stringify(failedBody)).not.toContain("sk-secret-test");

        // Invalid JSON -> 502.
        fake.handler = () =>
          new Response("not json", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        const invalid = await fetch(`${gateway.url}/models`);
        expect(invalid.status).toBe(502);
        expect((await invalid.json()).error).toBe("upstream_invalid_response");
      },
      { magpieApiKey: "sk-secret-test" },
    );
  });

  test("upstream network failure -> 502 sanitized JSON", async () => {
    await withGateway(
      async ({ gateway }) => {
        const res = await fetch(`${gateway.url}/models`);
        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.ok).toBe(false);
        expect(["upstream_unavailable", "upstream_timeout"]).toContain(
          body.error,
        );
        expect(JSON.stringify(body)).not.toContain("sk-secret-test");
      },
      {
        fetchImpl: (async () => {
          throw new Error("connect ECONNREFUSED Authorization: Bearer sk-secret-test");
        }) as unknown as typeof fetch,
        magpieApiKey: "sk-secret-test",
      },
    );
  });
});

// ---------------------------------------------------------------------------
// /answer SSE mapping
// ---------------------------------------------------------------------------

describe("POST /answer live SSE mapping", () => {
  test("maps meta/reasoning/content/done+usage across 1-byte UTF-8 splits", async () => {
    await withGateway(async ({ fake, gateway }) => {
      const reasoning = "Thinking 思考 🤔 about it";
      const content = "Hello **世界** 🚀\n\nSecond line.";
      // Build raw SSE with CRLF, comments/keep-alives, multi-line data, and a
      // separate usage-only chunk before [DONE].
      const reasoningJson = JSON.stringify({
        choices: [
          {
            index: 0,
            delta: { reasoning_content: reasoning },
            finish_reason: null,
          },
        ],
      });
      // Split the JSON payload across two `data:` lines (SSE joins with \n).
      const splitAt = reasoningJson.indexOf('"delta"');
      const multiLineData = `data: ${reasoningJson.slice(0, splitAt)}\ndata: ${reasoningJson.slice(splitAt)}\n\n`;
      const rest =
        `: keep-alive\n\n` +
        multiLineData +
        `: ping\n\n` +
        openAiChunk({ content: content.slice(0, 5) }) +
        openAiChunk({ content: content.slice(5, 13), reasoning: " (more)" }) +
        openAiChunk({ content: content.slice(13) }) +
        openAiChunk({ finish: "stop" }) +
        openAiChunk({
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
        }) +
        "data: [DONE]\n\n";
      // Use CRLF line endings throughout; 1-byte chunks split CR/LF pairs too.
      const raw = rest.replace(/\n/g, "\r\n");
      fake.handler = () => sseResponseFromBytes(raw, { chunkBytes: 1 });

      const res = await postAnswer(gateway.url, {
        model: "test-model",
        messages: [{ role: "user", content: "Hi" }],
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      const frames = await collectFrames(res);

      expect(frames.length).toBeGreaterThan(3);
      expect(frames[0].type).toBe("answer.meta");
      if (frames[0].type === "answer.meta") {
        expect(frames[0].protocol).toBe("iui/1");
        expect(frames[0].model).toBe("test-model");
        expect(frames[0].id).toMatch(/^[A-Za-z0-9_-]+$/);
      }
      expect(reasoningText(frames)).toBe(reasoning + " (more)");
      expect(answerText(frames)).toBe(content);
      expect(answerText(frames)).not.toContain("Thinking");
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") {
        expect(done.finishReason).toBe("stop");
        expect(done.usage).toEqual({ inputTokens: 12, outputTokens: 34 });
      }
      expect(frames.some((f) => f.type === "answer.error")).toBe(false);
      // Every emitted frame is a standard iui/1 Frame type.
      const known = new Set([
        "answer.meta",
        "answer.delta",
        "reasoning.delta",
        "answer.patch",
        "answer.done",
        "answer.error",
      ]);
      for (const frame of frames) expect(known.has(frame.type)).toBe(true);

      const upstreamReq = fake.requests[0];
      expect(upstreamReq.method).toBe("POST");
      expect(upstreamReq.path).toBe("/v1/chat/completions");
      expect(upstreamReq.body.model).toBe("test-model");
      expect(upstreamReq.body.stream).toBe(true);
      expect(upstreamReq.body.stream_options).toEqual({ include_usage: true });
      expect(upstreamReq.body.messages).toEqual([
        { role: "user", content: "Hi" },
      ]);
    });
  });

  test("only processes choice index 0 (never concatenates multiple completions)", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          openAiChunk({
            choices: [
              { index: 0, delta: { content: "A" }, finish_reason: null },
              { index: 1, delta: { content: "B" }, finish_reason: null },
            ],
          }) +
            openAiChunk({
              choices: [
                { index: 0, delta: { content: "C" }, finish_reason: "stop" },
                { index: 1, delta: { content: "D" }, finish_reason: "stop" },
              ],
            }) +
            "data: [DONE]\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe("AC");
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
    });
  });

  test("params.n is forced to 1 upstream and does not mix completions", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          openAiChunk({
            choices: [
              { index: 0, delta: { content: "only" }, finish_reason: "stop" },
              { index: 1, delta: { content: "other" }, finish_reason: "stop" },
            ],
          }) + "data: [DONE]\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, {
          ...BASIC_BODY,
          params: { n: 2 },
        }),
      );
      expect(answerText(frames)).toBe("only");
      expect(fake.requests.length).toBe(1);
      expect(fake.requests[0].body.n).toBe(1);
    });
  });

  test("finish_reason length maps to length and usage is camelCase", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse(
            [
              { content: "partial" },
              { finish: "length" },
            ],
            { usage: { prompt_tokens: 5, completion_tokens: 7 } },
          ),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") {
        expect(done.finishReason).toBe("length");
        expect(done.usage).toEqual({ inputTokens: 5, outputTokens: 7 });
      }
    });
  });

  test("upstream non-200 -> sanitized answer.error + done error", async () => {
    await withGateway(
      async ({ fake, gateway, tmpDir }) => {
        fake.handler = () =>
          new Response(
            JSON.stringify({
              error: { message: "rate limited sk-secret-test" },
            }),
            { status: 429, headers: { "Content-Type": "application/json" } },
          );
        const frames = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY),
        );
        expect(frames[0].type).toBe("answer.meta");
        const errorFrame = frames.find((f) => f.type === "answer.error");
        expect(errorFrame).toBeDefined();
        if (errorFrame !== undefined && errorFrame.type === "answer.error") {
          expect(errorFrame.code).toBe("E_UPSTREAM_HTTP");
          expect(errorFrame.message).toContain("429");
          expect(errorFrame.message).not.toContain("sk-secret-test");
        }
        const done = frames[frames.length - 1];
        expect(done.type).toBe("answer.done");
        if (done.type === "answer.done") {
          expect(done.finishReason).toBe("error");
        }
        const trace = readOnlyTrace(tmpDir);
        expect(findDiagnosticsLine(trace.lines)).toBeDefined();
      },
      { magpieApiKey: "sk-secret-test" },
    );

    // Network failure via injected fetch.
    await withGateway(
      async ({ gateway }) => {
        const frames = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY),
        );
        expect(frames[0].type).toBe("answer.meta");
        const errorFrame = frames.find((f) => f.type === "answer.error");
        expect(errorFrame).toBeDefined();
        if (errorFrame !== undefined && errorFrame.type === "answer.error") {
          expect(errorFrame.code).toBe("E_UPSTREAM_NETWORK");
          expect(errorFrame.message).not.toContain("sk-secret-test");
        }
        const done = frames[frames.length - 1];
        if (done.type === "answer.done") expect(done.finishReason).toBe("error");
      },
      {
        fetchImpl: (async () => {
          throw new Error("network down Bearer sk-secret-test");
        }) as unknown as typeof fetch,
        magpieApiKey: "sk-secret-test",
      },
    );
  });

  test("upstream error JSON event in stream -> answer.error + done error", async () => {
    await withGateway(
      async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          openAiChunk({ content: "before error" }) +
            `data: ${JSON.stringify({ error: { message: "stream exploded sk-secret-test" } })}\n\n` +
            "data: [DONE]\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe("before error");
      const errorFrame = frames.find((f) => f.type === "answer.error");
      expect(errorFrame).toBeDefined();
      if (errorFrame !== undefined && errorFrame.type === "answer.error") {
        expect(errorFrame.code).toBe("E_UPSTREAM_ERROR");
        expect(errorFrame.message).not.toContain("sk-secret-test");
      }
      const done = frames[frames.length - 1];
      if (done.type === "answer.done") expect(done.finishReason).toBe("error");
      },
      { magpieApiKey: "sk-secret-test" },
    );
  });

  test("malformed upstream JSON chunk is tolerated", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          "data: {not json}\n\n" +
            openAiChunk({ content: "ok" }) +
            openAiChunk({ finish: "stop" }) +
            "data: [DONE]\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe("ok");
      const done = frames[frames.length - 1];
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
    });
  });
});

// ---------------------------------------------------------------------------
// Request validation, security, params
// ---------------------------------------------------------------------------

describe("POST /answer validation and security", () => {
  test("rejects invalid messages/model/params/fault with 400", async () => {
    await withGateway(async ({ gateway }) => {
      const cases: unknown[] = [
        null,
        [],
        {},
        { messages: [] },
        { messages: "hi" },
        { messages: [{ role: "user" }] },
        { messages: [{ role: "user", content: 42 }] },
        { messages: [{ role: "", content: "x" }] },
        { messages: [{ role: "hacker", content: "x" }] },
        { messages: [{ role: "user", content: "x" }], model: "bad model!" },
        { messages: [{ role: "user", content: "x" }], params: [] },
        { messages: [{ role: "user", content: "x" }], params: { temperature: "hot" } },
        { messages: [{ role: "user", content: "x" }], fault: "nope" },
        { messages: [{ role: "user", content: "x" }], mode: 5 },
      ];
      for (const body of cases) {
        const res = await fetch(`${gateway.url}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.ok).toBe(false);
      }

      const invalidJson = await fetch(`${gateway.url}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{nope",
      });
      expect(invalidJson.status).toBe(400);
    });
  });

  test("enforces request body size cap (413)", async () => {
    await withGateway(
      async ({ gateway }) => {
        const res = await postAnswer(gateway.url, {
          messages: [{ role: "user", content: "x".repeat(2000) }],
        });
        expect(res.status).toBe(413);
        expect((await res.json()).error).toBe("E_BODY_TOO_LARGE");
      },
      { maxBodyBytes: 512 },
    );
  });

  test("filters params, forces stream, ignores baseUrl/SSRF overrides", async () => {
    await withGateway(
      async ({ fake, gateway }) => {
        fake.handler = () =>
          new Response(
            scriptedSse([{ content: "ok" }, { finish: "stop" }]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        const res = await postAnswer(
          gateway.url,
          {
            model: "test-model",
            messages: [{ role: "user", content: "Hi" }],
            params: {
              temperature: 0.25,
              top_p: 0.9,
              max_tokens: 64,
              stream: false,
              stream_options: { include_usage: false },
              baseUrl: "http://evil.example/v1",
              base_url: "http://evil.example/v1",
              apiKey: "leak-me",
              headers: { Authorization: "Bearer leak" },
            },
            baseUrl: "http://evil.example/v1",
            upstreamUrl: "http://evil.example/v1",
            apiKey: "leak-me",
          },
          "?baseUrl=http://evil.example/v1&apiKey=leak-me",
        );
        const frames = await collectFrames(res);
        expect(frames.some((f) => f.type === "answer.done")).toBe(true);
        expect(fake.requests.length).toBe(1);
        const captured = fake.requests[0];
        expect(captured.path).toBe("/v1/chat/completions");
        expect(captured.body.stream).toBe(true);
        expect(captured.body.stream_options).toEqual({ include_usage: true });
        expect(captured.body.temperature).toBe(0.25);
        expect(captured.body.top_p).toBe(0.9);
        expect(captured.body.max_tokens).toBe(64);
        expect(captured.body.baseUrl).toBeUndefined();
        expect(captured.body.base_url).toBeUndefined();
        expect(captured.body.apiKey).toBeUndefined();
        expect(captured.body.headers).toBeUndefined();
        expect(captured.body.upstreamUrl).toBeUndefined();
        // No gateway key configured: no Authorization header sent upstream.
        expect(captured.headers.authorization).toBeUndefined();
      },
      { magpieApiKey: "" },
    );
  });

  test("model defaults to configured default model", async () => {
    await withGateway(
      async ({ fake, gateway }) => {
        fake.handler = () =>
          new Response(
            scriptedSse([{ content: "ok" }, { finish: "stop" }]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        await collectFrames(
          await postAnswer(gateway.url, {
            messages: [{ role: "user", content: "Hi" }],
          }),
        );
        expect(fake.requests[0].body.model).toBe("workbuddy/kimi-k3.2-flash");
      },
      { defaultModel: "workbuddy/kimi-k3.2-flash" },
    );
  });
});

// ---------------------------------------------------------------------------
// Fault injection
// ---------------------------------------------------------------------------

describe("fault injection", () => {
  test("chunk splits answer.delta into <= N slices, concat identical", async () => {
    await withGateway(async ({ fake, gateway }) => {
      const content = "Hello wonderful world 😀";
      fake.handler = () =>
        new Response(
          scriptedSse([
            { content: content.slice(0, 7) },
            { content: content.slice(7, 15) },
            { content: content.slice(15) },
            { finish: "stop" },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?chunk=4"),
      );
      const deltas = frames.filter(
        (f): f is Extract<Frame, { type: "answer.delta" }> =>
          f.type === "answer.delta",
      );
      expect(deltas.length).toBeGreaterThan(1);
      for (const delta of deltas) {
        expect(Array.from(delta.text).length).toBeLessThanOrEqual(4);
        expect(delta.text.length).toBeGreaterThan(0);
      }
      expect(answerText(frames)).toBe(content);
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
    });
  });

  test("burst groups up to K answer.delta strings, concat identical", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([
            { content: "a" },
            { content: "b" },
            { content: "c" },
            { content: "d" },
            { content: "e" },
            { finish: "stop" },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?burst=3"),
      );
      const deltas = frames.filter(
        (f): f is Extract<Frame, { type: "answer.delta" }> =>
          f.type === "answer.delta",
      );
      expect(deltas.map((d) => d.text)).toEqual(["abc", "de"]);
      expect(answerText(frames)).toBe("abcde");
      const done = frames[frames.length - 1];
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
    });
  });

  test("chunk + burst compose with identical concatenated text", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "abcdefg" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?chunk=2&burst=3"),
      );
      const deltas = frames.filter(
        (f): f is Extract<Frame, { type: "answer.delta" }> =>
          f.type === "answer.delta",
      );
      // chunk=2 slices a,b,c,d,e,f,g; burst=3 groups 3 slices => "abcdef", "g".
      expect(deltas.map((d) => d.text)).toEqual(["abcdef", "g"]);
      expect(answerText(frames)).toBe("abcdefg");
    });
  });

  test("jitter delays between answer.delta emissions and still completes", async () => {
    await withGateway(
      async ({ fake, gateway }) => {
        fake.handler = () =>
          new Response(
            scriptedSse([
              { content: "one" },
              { content: "two" },
              { content: "three" },
              { finish: "stop" },
            ]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        const started = performance.now();
        const frames = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY, "?jitter=40"),
        );
        const elapsed = performance.now() - started;
        expect(answerText(frames)).toBe("onetwothree");
        const done = frames[frames.length - 1];
        expect(done.type).toBe("answer.done");
        if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
        // random() = 0.5 -> 20ms between 3 emissions => ~40ms.
        expect(elapsed).toBeGreaterThanOrEqual(25);
        expect(elapsed).toBeLessThan(2000);
      },
      { random: () => 0.5 },
    );
  });

  test("clamps fault values (chunk=0 -> 1, jitter<0 -> 0, burst=0 -> 1)", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "abc" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?chunk=0&jitter=-10&burst=0"),
      );
      const deltas = frames.filter(
        (f): f is Extract<Frame, { type: "answer.delta" }> =>
          f.type === "answer.delta",
      );
      expect(deltas.map((d) => d.text)).toEqual(["a", "b", "c"]);
      expect(answerText(frames)).toBe("abc");
    });
  });

  test("abortAt truncates at M characters and emits done abort (clean)", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "0123456789" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?abortAt=5"),
      );
      expect(answerText(frames)).toBe("01234");
      expect(frames.some((f) => f.type === "answer.error")).toBe(false);
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("abort");
      const trace = readOnlyTrace(tmpDir);
      const diag = findDiagnosticsLine(trace.lines);
      expect(diag.stats.chars).toBe(5);
    });
  });

  test("abortAt hard mode closes without answer.done", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "0123456789" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const res = await postAnswer(
        gateway.url,
        BASIC_BODY,
        "?abortAt=4&abortMode=hard",
      );
      const frames: Frame[] = [];
      try {
        for await (const frame of readAnswerFrames(res)) frames.push(frame);
      } catch {
        // Hard close may surface as a stream error on some transports.
      }
      expect(answerText(frames)).toBe("0123");
      expect(frames.some((f) => f.type === "answer.done")).toBe(false);
      expect(frames[0].type).toBe("answer.meta");
    });
  });

  test("abortAt=0 emits no answer deltas and ends with abort", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "abc" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?abortAt=0"),
      );
      expect(answerText(frames)).toBe("");
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("abort");
      expect(fake.requests.length).toBe(0);
    });
  });

  test("maxTokens forwarded upstream and query overrides body fault", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "ok" }, { finish: "length" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );

      await collectFrames(
        await postAnswer(gateway.url, {
          ...BASIC_BODY,
          params: { max_tokens: 10 },
          fault: { maxTokens: 444 },
        }),
      );
      expect(fake.requests[0].body.max_tokens).toBe(444);

      await collectFrames(
        await postAnswer(
          gateway.url,
          {
            ...BASIC_BODY,
            params: { max_completion_tokens: 99 },
            fault: { maxTokens: 444 },
          },
          "?maxTokens=777",
        ),
      );
      expect(fake.requests[1].body.max_tokens).toBe(777);
      expect(fake.requests[1].body.max_completion_tokens).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// Compiler/validation pass, traces, strict validation, scheduler hook
// ---------------------------------------------------------------------------

describe("compiler pass, traces, and validate=strict", () => {
  test("runs on plain Markdown answers; trace.diagnostics/stats recorded, no non-standard frames", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const content = "Hello plain **Markdown** answer.";
      fake.handler = () =>
        new Response(
          scriptedSse([{ content }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const prompt = "What is 2+2?";
      const frames = await collectFrames(
        await postAnswer(gateway.url, {
          model: "test-model",
          messages: [{ role: "user", content: prompt }],
          mode: "live",
        }),
      );
      expect(answerText(frames)).toBe(content);
      // Only standard frames: no diagnostic frame leaks into SSE.
      for (const frame of frames) {
        expect(frame.type).not.toBe("trace.diagnostics");
        expect(frame.type).not.toBe("trace.header");
      }

      const trace = readOnlyTrace(tmpDir);
      const header = trace.lines[0];
      expect(header).toMatchObject({
        type: "trace.header",
        version: 1,
        prompt,
        model: "test-model",
        mode: "live",
      });
      expect(header.id).toMatch(/^[A-Za-z0-9_-]+$/);
      const diag = findDiagnosticsLine(trace.lines);
      expect(Array.isArray(diag.diagnostics)).toBe(true);
      expect(diag.stats.valid).toBe(true);
      expect(diag.stats.chars).toBe(content.length);
      expect(typeof diag.t).toBe("number");

      // Frame lines are `{ t, ...frame }`.
      const frameLines = trace.lines.filter(
        (entry) =>
          entry.type !== "trace.header" &&
          entry.type !== "trace.diagnostics",
      );
      expect(frameLines.map((entry) => entry.type)).toEqual(
        frames.map((frame) => frame.type),
      );
      for (const line of frameLines) {
        expect(typeof line.t).toBe("number");
        expect(line.t).toBeGreaterThanOrEqual(0);
      }

      const list = await (await fetch(`${gateway.url}/traces`)).json();
      expect(list.ok).toBe(true);
      expect(list.count).toBe(1);
      expect(list.traces.length).toBe(1);
      const summary = list.traces[0];
      expect(summary.id).toBe(header.id);
      expect(summary.model).toBe("test-model");
      expect(summary.promptPreview).toBe(prompt);
      expect(summary.stats.valid).toBe(true);
      expect(summary.diagnosticCounts).toEqual({
        error: 0,
        warning: 0,
        info: 0,
      });

      const fullRes = await fetch(`${gateway.url}/traces/${header.id}`);
      expect(fullRes.status).toBe(200);
      const full = await fullRes.json();
      expect(full.ok).toBe(true);
      expect(full.id).toBe(header.id);
      expect(full.header.prompt).toBe(prompt);
      expect(full.diagnostics).toEqual([]);
      expect(full.stats.valid).toBe(true);
      expect(Array.isArray(full.frames)).toBe(true);
      expect(full.frames.length).toBe(frames.length);
      expect(full.entries.length).toBe(trace.lines.length - 1);
    });
  });

  test("valid logic block + Canvas parses cleanly (no E_LOGIC_PARSE)", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const content = [
        "```logic",
        "function drawDemo(w, h) {",
        '  clear("background");',
        '  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });',
        "}",
        "```",
        "",
        '<Canvas draw="drawDemo" label="Demo canvas" height={180} />',
      ].join("\n");
      fake.handler = () =>
        new Response(
          scriptedSse([{ content }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe(content);
      const done = frames[frames.length - 1];
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");

      const trace = readOnlyTrace(tmpDir);
      const diag = findDiagnosticsLine(trace.lines);
      expect(diag.stats.valid).toBe(true);
      expect(diag.stats.logicBlocks).toBe(1);
      expect(diag.stats.logicFunctions).toBe(1);
      const codes = diag.diagnostics.map((d: any) => d.code);
      expect(codes).not.toContain("E_LOGIC_PARSE");
      expect(codes).not.toContain("W_CANVAS_INVALID");
    });
  });

  test("malformed logic streams to done in default mode, trace records E_LOGIC_PARSE", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const content = [
        "```logic",
        "function broken( {",
        "  return 1;",
        "}",
        "```",
        "",
        "Still streams.",
      ].join("\n");
      fake.handler = () =>
        new Response(
          scriptedSse([{ content }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe(content);
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
      expect(frames.some((f) => f.type === "answer.error")).toBe(false);

      const trace = readOnlyTrace(tmpDir);
      const diag = findDiagnosticsLine(trace.lines);
      expect(diag.stats.valid).toBe(false);
      expect(diag.stats.diagnostics.error).toBeGreaterThan(0);
      const codes = diag.diagnostics.map((d: any) => d.code);
      expect(codes).toContain("E_LOGIC_PARSE");
    });
  });

  test("malformed Canvas produces trace diagnostics while streaming completes", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const content = [
        "```logic",
        "function drawDemo(w, h) {",
        '  clear("background");',
        "}",
        "```",
        "",
        '<Canvas draw="missingDraw" label="Demo" />',
      ].join("\n");
      fake.handler = () =>
        new Response(
          scriptedSse([{ content }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(answerText(frames)).toBe(content);
      const done = frames[frames.length - 1];
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
      const trace = readOnlyTrace(tmpDir);
      const diag = findDiagnosticsLine(trace.lines);
      const codes = diag.diagnostics.map((d: any) => d.code);
      expect(codes).toContain("W_CANVAS_INVALID");
      // Warnings only: valid remains true, so strict does not reject.
      expect(diag.stats.valid).toBe(true);
    });
  });

  test("validate=strict (query and body) emits E_ANSWER_INVALID + done error", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const content = [
        "```logic",
        "function broken( {",
        "}",
        "```",
      ].join("\n");
      fake.handler = () =>
        new Response(
          scriptedSse([{ content }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );

      for (const [body, query] of [
        [BASIC_BODY, "?validate=strict"],
        [{ ...BASIC_BODY, validate: "strict" }, ""],
        [{ ...BASIC_BODY, validate: true }, ""],
      ] as Array<[unknown, string]>) {
        const frames = await collectFrames(
          await postAnswer(gateway.url, body, query),
        );
        const errorFrame = frames.find((f) => f.type === "answer.error");
        expect(errorFrame).toBeDefined();
        if (errorFrame !== undefined && errorFrame.type === "answer.error") {
          expect(errorFrame.code).toBe("E_ANSWER_INVALID");
          expect(errorFrame.message).toBe("Answer failed validation");
        }
        const done = frames[frames.length - 1];
        expect(done.type).toBe("answer.done");
        if (done.type === "answer.done") expect(done.finishReason).toBe("error");
      }

      // Trace still records diagnostics for each strict run.
      const files = traceFiles(tmpDir);
      expect(files.length).toBe(3);
      for (const file of files) {
        const lines = readTraceLines(file);
        const diag = findDiagnosticsLine(lines);
        expect(diag.stats.valid).toBe(false);
      }
    });
  });

  test("validate=strict still rejects oversized answers with bounded StreamLexer buffer", async () => {
    await withGateway(
      async ({ fake, gateway, tmpDir }) => {
        fake.handler = () =>
          new Response(
            scriptedSse([{ content: "A".repeat(400) }, { finish: "stop" }]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        const frames = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY, "?validate=strict"),
        );
        const err = frames.find((f) => f.type === "answer.error");
        expect(err).toBeDefined();
        if (err !== undefined && err.type === "answer.error") {
          expect(err.code).toBe("E_ANSWER_INVALID");
        }
        const done = frames[frames.length - 1];
        expect(done.type).toBe("answer.done");
        if (done.type === "answer.done") expect(done.finishReason).toBe("error");
        const lines = traceFiles(tmpDir).map((f) => readTraceLines(f));
        const diag = findDiagnosticsLine(lines[lines.length - 1]);
        expect(diag.stats.valid).toBe(false);
        expect(diag.stats.truncated).toBe(true);
      },
      { compilerOptions: { maxAnswerChars: 100 } },
    );
  });

  test("strict accepts valid answers normally", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "Plain valid answer." }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const frames = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY, "?validate=strict"),
      );
      expect(frames.some((f) => f.type === "answer.error")).toBe(false);
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") expect(done.finishReason).toBe("stop");
    });
  });

  test("compiler initialization failure terminates stream cleanly and server stays healthy", async () => {
    const badCompilerOptions: Record<string, unknown> = {};
    Object.defineProperty(badCompilerOptions, "specs", {
      enumerable: true,
      get() {
        throw new Error("bad specs override");
      },
    });
    await withGateway(
      async ({ fake, gateway }) => {
        fake.handler = () =>
          new Response(
            scriptedSse([{ content: "ok" }, { finish: "stop" }]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        const res = await postAnswer(gateway.url, BASIC_BODY);
        expect(res.status).toBe(200);
        const frames = await collectFrames(res);
        const errorFrame = frames.find((f) => f.type === "answer.error");
        expect(errorFrame).toBeDefined();
        if (errorFrame !== undefined && errorFrame.type === "answer.error") {
          expect(errorFrame.code).toBe("E_GATEWAY");
          expect(errorFrame.message).toContain("bad specs override");
        }
        const done = frames[frames.length - 1];
        expect(done.type).toBe("answer.done");
        if (done.type === "answer.done") expect(done.finishReason).toBe("error");
        // Server remains healthy for the next request (no hang/leak).
        const health = await fetch(`${gateway.url}/health`);
        expect(health.status).toBe(200);
        const second = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY),
        );
        expect(second.some((f) => f.type === "answer.error")).toBe(true);
        const secondDone = second[second.length - 1];
        expect(secondDone.type).toBe("answer.done");
        if (secondDone.type === "answer.done") {
          expect(secondDone.finishReason).toBe("error");
        }
      },
      { compilerOptions: badCompilerOptions as any },
    );
  });

  test("onSourceTag hook emits early answer.patch frames recorded in trace", async () => {
    const seen: Array<{ id: string; source: string; component: string }> = [];
    let lateContext: any = null;
    await withGateway(
      async ({ fake, gateway, tmpDir }) => {
        const content =
          'Result: <Stat id="temp" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} value={data.temperature} /> done.';
        fake.handler = () =>
          new Response(
            scriptedSse([{ content }, { finish: "stop" }]),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        const frames = await collectFrames(
          await postAnswer(gateway.url, BASIC_BODY),
        );
        expect(seen).toEqual([
          { id: "temp", source: "weather.forecast", component: "Stat" },
        ]);
        const patchIndex = frames.findIndex((f) => f.type === "answer.patch");
        expect(patchIndex).toBeGreaterThan(0);
        const patch = frames[patchIndex];
        if (patch.type === "answer.patch") {
          expect(patch.key).toBe("temp");
          expect(patch.data).toEqual({ temperature: 12 });
        }
        const doneIndex = frames.findIndex((f) => f.type === "answer.done");
        expect(doneIndex).toBeGreaterThan(patchIndex);

        // Late scheduler emission after completion is rejected.
        expect(lateContext).not.toBeNull();
        expect(
          lateContext.emitFrame({
            type: "answer.patch",
            key: "temp",
            data: { temperature: 99 },
          }),
        ).toBe(false);

        const trace = readOnlyTrace(tmpDir);
        const patchLine = trace.lines.find(
          (entry) => entry.type === "answer.patch",
        );
        expect(patchLine).toBeDefined();
        expect(patchLine.key).toBe("temp");
        expect(typeof patchLine.t).toBe("number");
        // Replay reproduces the patch frame too, with zero upstream calls.
        const header = trace.lines[0];
        const before = fake.requests.length;
        const replayFrames = await collectFrames(
          await fetch(`${gateway.url}/replay/${header.id}?speed=20`),
        );
        expect(fake.requests.length).toBe(before);
        expect(replayFrames).toEqual(frames);
      },
      {
        tools: ["weather.forecast"],
        onSourceTag: (event, context) => {
          seen.push({
            id: event.id,
            source: event.source,
            component: event.component,
          });
          lateContext = context;
          context.emitFrame({
            type: "answer.patch",
            key: event.id,
            data: { temperature: 12 },
          });
        },
      },
    );
  });

  test("hostile prompt fields serialize cleanly to single-line trace header", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([{ content: "ok" }, { finish: "stop" }]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const hostilePrompt =
        'Line1\nLine2 \u0000 "quoted" 😀 \u2028 \u2029 \\ backslash';
      const frames = await collectFrames(
        await postAnswer(gateway.url, {
          messages: [{ role: "user", content: hostilePrompt }],
        }),
      );
      expect(frames.length).toBeGreaterThan(0);
      const trace = readOnlyTrace(tmpDir);
      expect(trace.lines[0].prompt).toBe(hostilePrompt);
    });
  });
});

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

describe("GET /replay/:id", () => {
  test("replays identical ordered Frames with zero upstream calls", async () => {
    await withGateway(async ({ fake, gateway }) => {
      fake.handler = () =>
        new Response(
          scriptedSse([
            { reasoning: "think " },
            { content: "A" },
            { content: "B" },
            { content: "C" },
            { finish: "stop" },
          ], { usage: { prompt_tokens: 3, completion_tokens: 4 } }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      const live = await collectFrames(
        await postAnswer(gateway.url, BASIC_BODY),
      );
      expect(fake.requests.length).toBe(1);
      const list = await (await fetch(`${gateway.url}/traces`)).json();
      const id = list.traces[0].id;
      const before = fake.requests.length;
      const replayRes = await fetch(`${gateway.url}/replay/${id}?speed=20`);
      expect(replayRes.status).toBe(200);
      expect(replayRes.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const replayed = await collectFrames(replayRes);
      expect(fake.requests.length).toBe(before);
      expect(replayed).toEqual(live);
    });
  });

  test("strictly advances by adjacent t deltas / speed and skips non-frame lines", async () => {
    await withGateway(async ({ gateway, tmpDir }) => {
      const traceDir = path.join(tmpDir, "traces");
      mkdirSync(traceDir, { recursive: true });
      const id = "timing_test-1";
      const lines = [
        JSON.stringify({
          type: "trace.header",
          version: 1,
          prompt: "p",
          model: "m",
          mode: "live",
          id,
        }),
        JSON.stringify({ t: 0, type: "answer.meta", protocol: "iui/1", model: "m", id }),
        JSON.stringify({ t: 40, type: "trace.diagnostics", diagnostics: [], stats: { valid: true } }),
        JSON.stringify({ t: 80, type: "answer.delta", text: "A" }),
        "not-json-at-all",
        JSON.stringify({ t: 160, type: "answer.delta", text: "B" }),
        JSON.stringify({ t: 240, type: "answer.done", finishReason: "stop" }),
      ];
      writeFileSync(path.join(traceDir, `${id}.jsonl`), `${lines.join("\n")}\n`);

      const started = performance.now();
      const frames = await collectFrames(
        await fetch(`${gateway.url}/replay/${id}?speed=2`),
      );
      const elapsed = performance.now() - started;
      expect(frames.map((f) => f.type)).toEqual([
        "answer.meta",
        "answer.delta",
        "answer.delta",
        "answer.done",
      ]);
      // Adjacent deltas: 80ms, 80ms, 80ms at speed 2 => 40+40+40 = 120ms.
      expect(elapsed).toBeGreaterThanOrEqual(80);
      expect(elapsed).toBeLessThan(1500);
      // No diagnostics/header frames leaked into SSE.
      for (const frame of frames) {
        expect(frame.type).not.toBe("trace.diagnostics");
        expect(frame.type).not.toBe("trace.header");
      }

      // Speed clamp high (1000 -> 20) still replays identical frames quickly.
      const fastStarted = performance.now();
      const fast = await collectFrames(
        await fetch(`${gateway.url}/replay/${id}?speed=1000`),
      );
      const fastElapsed = performance.now() - fastStarted;
      expect(fast).toEqual(frames);
      expect(fastElapsed).toBeLessThan(200);

      // Missing/invalid speed falls back to 1 (slow, but just verify frames).
      const slow = await collectFrames(
        await fetch(`${gateway.url}/replay/${id}?speed=not-a-number`),
      );
      expect(slow).toEqual(frames);
    });
  });

  test("invalid and missing trace ids return 400/404 JSON", async () => {
    await withGateway(async ({ gateway }) => {
      for (const bad of [
        "bad.id",
        "a%2Fb",
        "..%2F..%2Fetc%2Fpasswd",
        "",
      ]) {
        const res = await fetch(`${gateway.url}/replay/${bad}`);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.ok).toBe(false);
        expect(json.error).toBe("invalid_trace_id");
      }
      const missing = await fetch(`${gateway.url}/replay/does_not_exist`);
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toBe("trace_not_found");

      const badTrace = await fetch(`${gateway.url}/traces/bad.id`);
      expect(badTrace.status).toBe(400);
      const missingTrace = await fetch(`${gateway.url}/traces/does_not_exist`);
      expect(missingTrace.status).toBe(404);
    });
  });
});

// ---------------------------------------------------------------------------
// Client abort
// ---------------------------------------------------------------------------

describe("client disconnect", () => {
  test("aborts upstream fetch and stops emitting mid-answer", async () => {
    await withGateway(async ({ fake, gateway, tmpDir }) => {
      const events: string[] = [];
      for (let i = 0; i < 20; i++) {
        events.push(openAiChunk({ content: `part-${i};` }));
      }
      events.push(openAiChunk({ finish: "stop" }));
      events.push("data: [DONE]\n\n");
      let upstreamCancelled = false;
      let upstreamSignalAborted = false;
      fake.handler = (req) => {
        req.signal.addEventListener("abort", () => {
          upstreamSignalAborted = true;
        });
        return delayedSseResponse(events, 120, {
          onCancel: () => {
            upstreamCancelled = true;
          },
        });
      };

      const controller = new AbortController();
      const res = await postAnswer(gateway.url, BASIC_BODY, "", controller.signal);
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let seenText = "";
      while (!seenText.includes("answer.delta")) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) seenText += decoder.decode(value, { stream: true });
      }
      expect(seenText).toContain("answer.delta");
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel failures.
      }

      const deadline = Date.now() + 2000;
      while (
        !upstreamCancelled &&
        !upstreamSignalAborted &&
        !fake.requests.some(() => fake.abortedCount > 0) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(upstreamCancelled || upstreamSignalAborted || fake.abortedCount > 0).toBe(true);

      // Give the gateway a moment to finalize the partial trace.
      await new Promise((resolve) => setTimeout(resolve, 150));
      const trace = readOnlyTrace(tmpDir);
      const partial = trace.lines
        .filter((entry) => entry.type === "answer.delta")
        .map((entry) => entry.text)
        .join("");
      expect(partial.length).toBeLessThan(20 * "part-0;".length);
    });
  });
});

// ---------------------------------------------------------------------------
// Honeypot
// ---------------------------------------------------------------------------

describe("honeypot", () => {
  test("logs all methods, redacts auth/cookie, bounds body preview, appends file", async () => {
    await withGateway(async ({ gateway, tmpDir }) => {
      const honeyLog = path.join(tmpDir, "honey.log");
      const secret = "top-secret-token";

      const r1 = await fetch(`${gateway.url}/honey?probe=1`, {
        headers: {
          Authorization: `Bearer ${secret}`,
          Cookie: "sid=" + "abc123",
          "X-Custom": "ok",
        },
      });
      expect(r1.status).toBe(200);
      expect(await r1.json()).toEqual({ ok: true });

      const r2 = await fetch(`${gateway.url}/honey/deep/path`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          Authorization: `Basic ${secret}`,
        },
        body: "hello honey",
      });
      expect(r2.status).toBe(200);

      const largeBody = "A".repeat(6000);
      const r3 = await fetch(`${gateway.url}/honey`, {
        method: "PUT",
        body: largeBody,
      });
      expect(r3.status).toBe(200);

      const r4 = await fetch(`${gateway.url}/honey/item`, { method: "DELETE" });
      expect(r4.status).toBe(200);

      const r5 = await fetch(`${gateway.url}/honey`, { method: "OPTIONS" });
      expect(r5.status).toBe(200);

      const view = await (await fetch(`${gateway.url}/__honeypot`)).json();
      expect(view.ok).toBe(true);
      expect(view.count).toBe(5);
      expect(view.entries.length).toBe(5);

      const first = view.entries[0];
      expect(first.method).toBe("GET");
      expect(first.path).toBe("/honey?probe=1");
      expect(first.headers.authorization).toBe("[REDACTED]");
      expect(first.headers.cookie).toBe("[REDACTED]");
      expect(first.headers["x-custom"]).toBe("ok");
      expect(typeof first.t).toBe("number");

      const second = view.entries[1];
      expect(second.method).toBe("POST");
      expect(second.path).toBe("/honey/deep/path");
      expect(second.bodyPreview).toBe("hello honey");

      const third = view.entries[2];
      expect(third.method).toBe("PUT");
      expect(third.bodyPreview.length).toBe(4096);

      expect(view.entries[3].method).toBe("DELETE");
      expect(view.entries[4].method).toBe("OPTIONS");

      const logText = readFileSync(honeyLog, "utf8");
      expect(logText).not.toContain(secret);
      expect(logText).not.toContain("sid=" + "abc123");
      const logLines = logText
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line));
      expect(logLines.length).toBe(5);
      expect(logLines[0].headers.authorization).toBe("[REDACTED]");
      expect(logLines[0].headers.cookie).toBe("[REDACTED]");

      // Append-only: another hit grows the file and memory count.
      await fetch(`${gateway.url}/honey/one-more`);
      const view2 = await (await fetch(`${gateway.url}/__honeypot`)).json();
      expect(view2.count).toBe(6);
      const logLines2 = readFileSync(honeyLog, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      expect(logLines2.length).toBe(6);

      // Reset memory only by default.
      const reset = await fetch(`${gateway.url}/__honeypot/reset`, {
        method: "POST",
      });
      expect(await reset.json()).toEqual({
        ok: true,
        count: 0,
        clearedFile: false,
      });
      const view3 = await (await fetch(`${gateway.url}/__honeypot`)).json();
      expect(view3.count).toBe(0);
      expect(view3.entries).toEqual([]);
      expect(
        readFileSync(honeyLog, "utf8")
          .split(/\r?\n/)
          .filter((line) => line.trim().length > 0).length,
      ).toBe(6);

      // Reset with file clearing.
      await fetch(`${gateway.url}/honey`, { method: "GET" });
      const resetFile = await fetch(`${gateway.url}/__honeypot/reset?file=1`, {
        method: "POST",
      });
      expect(await resetFile.json()).toEqual({
        ok: true,
        count: 0,
        clearedFile: true,
      });
      expect(readFileSync(honeyLog, "utf8")).toBe("");

      // Similar-looking paths are not the honeypot.
      const notHoney = await fetch(`${gateway.url}/honeypot`);
      expect(notHoney.status).toBe(404);
      const view4 = await (await fetch(`${gateway.url}/__honeypot`)).json();
      expect(view4.count).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// Live Magpie model test (opt-in: RUN_LIVE_MODEL=1)
// ---------------------------------------------------------------------------

const liveTest = process.env.RUN_LIVE_MODEL === "1" ? test : test.skip;

liveTest(
  "live Magpie: /models, /answer SSE, trace diagnostics, replay",
  async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "iui-gw-live-"));
    const gateway = startGateway({
      host: "127.0.0.1",
      port: 0,
      magpieBaseUrl:
        process.env.MAGPIE_BASE_URL ?? "http://127.0.0.1:3425/v1",
      defaultModel: "workbuddy/kimi-k3.2-flash",
      traceDir: path.join(tmpDir, "traces"),
      honeyLogPath: path.join(tmpDir, "honey.log"),
    });
    try {
      const modelsRes = await fetch(`${gateway.url}/models`);
      expect(modelsRes.status).toBe(200);
      const models = await modelsRes.json();
      expect(Array.isArray(models.data)).toBe(true);
      expect(models.data.length).toBeGreaterThan(0);

      const prompt =
        'Answer in one short Markdown sentence, then on its own line include exactly this IUI tag: <Stat label="Answer" value={2+2} />';
      const res = await postAnswer(gateway.url, {
        model: "workbuddy/kimi-k3.2-flash",
        messages: [{ role: "user", content: prompt }],
        params: { max_tokens: 1024, temperature: 0 },
      });
      expect(res.status).toBe(200);
      const frames = await collectFrames(res);
      expect(frames[0].type).toBe("answer.meta");
      const text = answerText(frames);
      expect(text.length).toBeGreaterThan(0);
      const done = frames[frames.length - 1];
      expect(done.type).toBe("answer.done");
      if (done.type === "answer.done") {
        expect(["stop", "length"]).toContain(done.finishReason);
      }

      const list = await (await fetch(`${gateway.url}/traces`)).json();
      expect(list.count).toBe(1);
      const id = list.traces[0].id;
      expect(list.traces[0].stats).not.toBeNull();
      const full = await (
        await fetch(`${gateway.url}/traces/${id}`)
      ).json();
      expect(full.ok).toBe(true);
      expect(full.stats).not.toBeNull();
      expect(Array.isArray(full.diagnostics)).toBe(true);

      const replayed = await collectFrames(
        await fetch(`${gateway.url}/replay/${id}?speed=20`),
      );
      expect(replayed).toEqual(frames);
    } finally {
      await gateway.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  },
  120_000,
);
