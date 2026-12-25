import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDefaultGatewayOptions,
  startDefaultGateway,
  startGateway,
  type GatewayHandle,
  type GatewayOptions,
} from "./gateway.ts";
import { readAnswerFrames } from "../src/protocol/sse.ts";
import type { Frame } from "../src/protocol/frames.ts";
import type { SourceSchedulerSummary } from "./scheduler.ts";
import { serverTools } from "./tools/index.ts";
import type { ToolEntry } from "./tools/types.ts";

// ---------------------------------------------------------------------------
// Minimal fake Magpie + SSE helpers
// ---------------------------------------------------------------------------

type FakeHandler = (req: Request, url: URL) => Response | Promise<Response>;

class FakeMagpie {
  server: any;
  url: string;
  handler: FakeHandler = () =>
    new Response(JSON.stringify({ error: { message: "no handler" } }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });

  constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 255,
      fetch: (req: Request) => {
        const url = new URL(req.url);
        return Promise.resolve(this.handler(req, url));
      },
    });
    this.url = `http://127.0.0.1:${this.server.port}/v1`;
  }

  async close(): Promise<void> {
    try {
      await this.server.stop(true);
    } catch {
      // Already closed.
    }
  }
}

async function withGateway(
  fn: (ctx: {
    fake: FakeMagpie;
    tmpDir: string;
    gateway: GatewayHandle;
  }) => Promise<void>,
  overrides: Partial<GatewayOptions> = {},
): Promise<void> {
  const fake = new FakeMagpie();
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "iui-gw-src-"));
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
  messages: [{ role: "user", content: "weather and image" }],
};

function openAiChunk(content: string, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "cmpl-test",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  })}\n\n`;
}

function sseStream(
  parts: Array<{ content: string; finish?: string | null; delayAfterMs?: number }>,
): Response {
  const encoder = new TextEncoder();
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      void (async () => {
        try {
          for (const part of parts) {
            if (cancelled) return;
            controller.enqueue(
              encoder.encode(openAiChunk(part.content, part.finish ?? null)),
            );
            if (part.delayAfterMs !== undefined && part.delayAfterMs > 0) {
              await new Promise<void>((resolve) => {
                timer = setTimeout(resolve, part.delayAfterMs);
              });
            }
          }
          if (cancelled) return;
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          // Stream may be cancelled after client disconnect.
        }
      })();
    },
    cancel() {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function collectFrames(response: Response): Promise<Frame[]> {
  const frames: Frame[] = [];
  for await (const frame of readAnswerFrames(response)) frames.push(frame);
  return frames;
}

function postAnswer(
  gatewayUrl: string,
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(`${gatewayUrl}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(BASIC_BODY),
    ...(signal !== undefined ? { signal } : {}),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readTraceLines(dir: string): any[] {
  const traceDir = path.join(dir, "traces");
  const files = readdirSync(traceDir).filter((name) => name.endsWith(".jsonl"));
  expect(files.length).toBe(1);
  return readFileSync(path.join(traceDir, files[0]), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

describe("gateway default standalone options", () => {
  test("createDefaultGatewayOptions registers weather.forecast, image.search and pace.history", () => {
    const options = createDefaultGatewayOptions({ port: 2788 });
    expect(options.port).toBe(2788);
    expect(Object.keys(options.sourceTools ?? {}).sort()).toEqual([
      "image.search",
      "pace.history",
      "weather.forecast",
    ]);
    expect(options.sourceTools?.["weather.forecast"]).toBe(
      serverTools["weather.forecast"],
    );
    expect(options.sourceTools?.["image.search"]).toBe(
      serverTools["image.search"],
    );
    expect(options.sourceTools?.["pace.history"]).toBe(
      serverTools["pace.history"],
    );
    expect(typeof startDefaultGateway).toBe("function");

    const fakeWeather: ToolEntry = () => ({ value: 1 });
    const merged = createDefaultGatewayOptions({
      sourceTools: { "weather.forecast": fakeWeather },
      tools: ["extra.known"],
    });
    expect(merged.sourceTools?.["weather.forecast"]).toBe(fakeWeather);
    expect(merged.sourceTools?.["image.search"]).toBe(
      serverTools["image.search"],
    );
    expect(merged.tools).toEqual(["extra.known"]);
  });
});

// ---------------------------------------------------------------------------
// Early trigger + trace lead time
// ---------------------------------------------------------------------------

describe("gateway sourceTools early trigger", () => {
  test(
    "emits answer.patch before answer.done, validates tools, and records trace lead time",
    async () => {
      let summary: SourceSchedulerSummary | undefined;
      let summaryResolve: ((s: SourceSchedulerSummary) => void) | undefined;
      const summaryPromise = new Promise<SourceSchedulerSummary>((resolve) => {
        summaryResolve = resolve;
      });
      const userHookEvents: Array<{ id: string; source: string }> = [];
      const toolCalls: unknown[] = [];
      const sourceTools: Record<string, ToolEntry> = {
        "weather.forecast": {
          timeoutMs: 2000,
          run: async (args) => {
            toolCalls.push(args);
            await sleep(20);
            return { value: 21, temperatureC: 21 };
          },
        },
      };
      await withGateway(
        async ({ fake, gateway, tmpDir }) => {
          fake.handler = () =>
            sseStream([
              {
                content:
                  'Early: <Stat id="w" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} value={data.value} />',
                delayAfterMs: 200,
              },
              { content: " trailing answer text.", finish: "stop" },
            ]);
          const frames = await collectFrames(await postAnswer(gateway.url));
          summary = await Promise.race([
            summaryPromise,
            sleep(1000).then(() => undefined),
          ]);
          expect(toolCalls).toEqual([{ city: "Seattle" }]);
          expect(userHookEvents).toEqual([
            { id: "w", source: "weather.forecast" },
          ]);

          const doneIndex = frames.findIndex((f) => f.type === "answer.done");
          const patchIndex = frames.findIndex((f) => f.type === "answer.patch");
          expect(doneIndex).toBeGreaterThan(0);
          expect(patchIndex).toBeGreaterThan(0);
          expect(patchIndex).toBeLessThan(doneIndex);
          const patch = frames[patchIndex];
          expect(patch).toMatchObject({
            type: "answer.patch",
            key: "w",
            data: { value: 21, temperatureC: 21 },
          });

          const lines = readTraceLines(tmpDir);
          const patchEntry = lines.find(
            (entry) => entry.type === "answer.patch" && entry.key === "w",
          );
          const doneEntry = lines.find((entry) => entry.type === "answer.done");
          expect(patchEntry).toBeDefined();
          expect(doneEntry).toBeDefined();
          expect(typeof patchEntry.t).toBe("number");
          expect(typeof doneEntry.t).toBe("number");
          expect(patchEntry.t).toBeLessThan(doneEntry.t);
          const leadMs = doneEntry.t - patchEntry.t;
          console.log(
            `measured early-trigger lead time: patch t=${patchEntry.t}ms, done t=${doneEntry.t}ms, lead=${leadMs}ms`,
          );
          expect(leadMs).toBeGreaterThan(50);

          const diagnosticsLine = lines.find(
            (entry) => entry.type === "trace.diagnostics",
          );
          expect(diagnosticsLine).toBeDefined();
          const codes = (diagnosticsLine.diagnostics as Array<{ code: string }>).map(
            (d) => d.code,
          );
          expect(codes.filter((code) => code === "W_UNKNOWN_TOOL").length).toBe(0);
          expect(diagnosticsLine.scheduler?.counters?.completed).toBeGreaterThanOrEqual(1);
          expect(diagnosticsLine.scheduler?.state).toBe("finished");

          expect(summary).toBeDefined();
          expect(summary?.state).toBe("finished");
          expect(summary?.counters.completed).toBeGreaterThanOrEqual(1);
          expect(summary?.counters.triggered).toBeGreaterThanOrEqual(1);
          expect(summary?.counters.failed).toBe(0);
        },
        {
          sourceTools,
          schedulerOptions: {
            onSummary: (s) => {
              summary = s;
              summaryResolve?.(s);
            },
          },
          onSourceTag: (event) => {
            userHookEvents.push({ id: event.id, source: event.source });
          },
        },
      );
    },
    15_000,
  );

  test(
    "slow tool finishing after stream end emits no answer.patch after answer.done",
    async () => {
      let toolStartedResolve: (() => void) | undefined;
      const toolStarted = new Promise<void>((resolve) => {
        toolStartedResolve = resolve;
      });
      let toolAborted = false;
      let toolAbortedResolve: (() => void) | undefined;
      const abortedPromise = new Promise<void>((resolve) => {
        toolAbortedResolve = resolve;
      });
      let lateResolve: ((value: unknown) => void) | undefined;
      let summary: SourceSchedulerSummary | undefined;
      const sourceTools: Record<string, ToolEntry> = {
        "weather.forecast": {
          run: (_args, ctx) => {
            toolStartedResolve?.();
            ctx.signal.addEventListener("abort", () => {
              toolAborted = true;
              toolAbortedResolve?.();
            });
            return new Promise((resolve) => {
              lateResolve = resolve;
            });
          },
        },
      };
      await withGateway(
        async ({ fake, gateway }) => {
          fake.handler = () =>
            sseStream([
              {
                content:
                  '<Stat id="slow" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} />',
                delayAfterMs: 30,
              },
              { content: " end.", finish: "stop" },
            ]);
          const frames = await collectFrames(await postAnswer(gateway.url));
          await toolStarted;
          await Promise.race([
            abortedPromise,
            sleep(1000).then(() => {
              throw new Error("tool was not aborted on answer end");
            }),
          ]);
          expect(toolAborted).toBe(true);

          lateResolve?.({ value: 999, temperatureC: 999 });
          await sleep(60);

          const doneIndex = frames.findIndex((f) => f.type === "answer.done");
          expect(doneIndex).toBeGreaterThan(0);
          expect(frames.some((f) => f.type === "answer.patch")).toBe(false);
          const patchFrame = frames.find((f) => f.type === "answer.patch");
          expect(patchFrame).toBeUndefined();
          expect(summary?.state).toBe("finished");
          expect(summary?.counters.completed).toBe(0);
          expect(summary?.counters.cancelled).toBeGreaterThanOrEqual(1);
        },
        {
          sourceTools,
          schedulerOptions: {
            onSummary: (s) => {
              summary = s;
            },
          },
        },
      );
    },
    15_000,
  );

  test(
    "client disconnect mid-tool aborts the tool AbortSignal",
    async () => {
      let toolStartedResolve: (() => void) | undefined;
      const toolStarted = new Promise<void>((resolve) => {
        toolStartedResolve = resolve;
      });
      let toolAbortedResolve: (() => void) | undefined;
      const toolAbortedPromise = new Promise<void>((resolve) => {
        toolAbortedResolve = resolve;
      });
      let toolSignalAborted = false;
      let summary: SourceSchedulerSummary | undefined;
      const sourceTools: Record<string, ToolEntry> = {
        "weather.forecast": {
          run: (_args, ctx) => {
            toolStartedResolve?.();
            ctx.signal.addEventListener("abort", () => {
              toolSignalAborted = true;
              toolAbortedResolve?.();
            });
            return new Promise(() => {});
          },
        },
      };
      await withGateway(
        async ({ fake, gateway }) => {
          fake.handler = () =>
            sseStream([
              {
                content:
                  '<Stat id="d" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} />',
                delayAfterMs: 2000,
              },
              { content: " never.", finish: "stop" },
            ]);
          const controller = new AbortController();
          const res = await postAnswer(gateway.url, controller.signal);
          expect(res.status).toBe(200);
          const reader = res.body!.getReader();
          const decoder = new TextDecoder();
          let text = "";
          while (!text.includes("answer.delta")) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) text += decoder.decode(value, { stream: true });
          }
          await toolStarted;
          expect(text).toContain("answer.delta");
          controller.abort();
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel failures.
          }
          await Promise.race([
            toolAbortedPromise,
            sleep(2000).then(() => {
              throw new Error("tool was not aborted on client disconnect");
            }),
          ]);
          expect(toolSignalAborted).toBe(true);
          await sleep(50);
          expect(summary?.state).toBe("aborted");
          expect(summary?.counters.cancelled).toBeGreaterThanOrEqual(1);
          expect(summary?.counters.completed).toBe(0);
        },
        {
          sourceTools,
          schedulerOptions: {
            onSummary: (s) => {
              summary = s;
            },
          },
        },
      );
    },
    15_000,
  );
});

describe("gateway unregistered source tool", () => {
  test(
    "skips unregistered source silently without answer.patch or trace patch",
    async () => {
      let summary: SourceSchedulerSummary | undefined;
      let summaryResolve: ((s: SourceSchedulerSummary) => void) | undefined;
      const summaryPromise = new Promise<SourceSchedulerSummary>((resolve) => {
        summaryResolve = resolve;
      });
      const sourceTools: Record<string, ToolEntry> = {
        "weather.forecast": () => ({ value: 21 }),
      };
      await withGateway(
        async ({ fake, gateway, tmpDir }) => {
          fake.handler = () =>
            sseStream([
              {
                content:
                  '<Stat id="u" label="Unregistered" source="client.only" value={data.value} />',
                finish: "stop",
              },
            ]);
          const frames = await collectFrames(await postAnswer(gateway.url));
          summary = await Promise.race([
            summaryPromise,
            sleep(1000).then(() => undefined),
          ]);
          const patchFrames = frames.filter((f) => f.type === "answer.patch");
          expect(patchFrames).toEqual([]);
          // Simulate client store ingest: only patches would mark/populate slots.
          const clientSlots = new Map<string, unknown>();
          for (const frame of patchFrames) {
            if (frame.type === "answer.patch") {
              clientSlots.set(frame.key, frame.data ?? { error: frame.error });
            }
          }
          expect(clientSlots.get("u")).toBeUndefined();
          const doneIndex = frames.findIndex((f) => f.type === "answer.done");
          expect(doneIndex).toBeGreaterThan(0);

          const lines = readTraceLines(tmpDir);
          expect(lines.some((entry) => entry.type === "answer.patch")).toBe(
            false,
          );
          expect(summary?.state).toBe("finished");
          expect(summary?.counters.skippedUnknownTool).toBeGreaterThanOrEqual(1);
          expect(summary?.counters.triggered).toBe(0);
          expect(summary?.counters.completed).toBe(0);
        },
        {
          sourceTools,
          schedulerOptions: {
            onSummary: (s) => {
              summary = s;
              summaryResolve?.(s);
            },
          },
        },
      );
    },
    15_000,
  );
});
