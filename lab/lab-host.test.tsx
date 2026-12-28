import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App } from "nsh/test";
import {
  checkAnswer,
  createAnswerStore,
  type ActionTool,
  type Frame,
} from "nsh-intelligent-ui";
import { LAB_SCENARIOS, scenarioById } from "./app/scenarios";
import { labComponentSpecs } from "./app/specs";
import { weatherCardSpec } from "./app/domain-spec";
import { MAX_LIVE_STORES, SessionManager } from "./app/session-manager";
import { ClientSourceScheduler } from "./app/client-sources";
import {
  fetchModels,
  fetchTrace,
  streamAnswerFromGateway,
  type FetchLike,
} from "./app/transport";
import { streamDirectScenario } from "./app/direct";
import { collectLogicSummary, configuredBudgetText } from "./app/debug";
import { buildGatewayMessages, labSystemPrompt } from "./app/prompt";
import { createLabClientTools } from "./app/client-tools";
import { wmoLabel } from "./app/weather";

async function tick(ms = 5): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function findNode(
  node: AccessibilityNode | null,
  predicate: (entry: AccessibilityNode) => boolean,
): AccessibilityNode | undefined {
  if (node === null) return undefined;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findNode(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

function accByRole(
  app: App,
  role: string,
  name: string,
): AccessibilityNode | undefined {
  return findNode(
    app.accessibility(),
    (node) =>
      node.role === role && (node.name === name || node.label === name),
  );
}

function styleOf(app: App, selector: string) {
  const style = app.viewStyle(selector);
  if (style === null) throw new Error(`missing viewStyle for ${selector}`);
  return style;
}

function layoutOf(app: App, selector: string) {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
}

function focusRingVisible(app: App, selector: string): boolean {
  return (app.viewStyle(selector)?.boxShadow ?? []).length > 0;
}

async function focusSelector(app: App, selector: string): Promise<void> {
  for (let index = 0; index < 80; index += 1) {
    if (focusRingVisible(app, selector)) return;
    await app.keyboard.press("Tab");
  }
  throw new Error(`could not move keyboard focus to ${selector}`);
}

async function saveShot(app: App, path: string): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("real platform")) return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// L1: pure logic
// ---------------------------------------------------------------------------

test("L1 scenario catalog: core scenarios, golden demos, logic and failure fixtures", () => {
  const ids = LAB_SCENARIOS.map((scenario) => scenario.id);
  for (const required of [
    "weather-compare",
    "bagel-scaling",
    "pace-5k",
    "draft-diff",
    "quiz-form",
    "chit-chat",
    "image-search",
    "custom-primitive",
  ]) {
    expect(ids).toContain(required);
  }
  expect(ids).toContain("domain-weather-card");
  expect(ids.filter((id) => id.startsWith("failure-")).length).toBeGreaterThanOrEqual(3);

  const specs = labComponentSpecs();
  expect(specs.some((spec) => spec.name === "WeatherCard")).toBe(true);
  expect(weatherCardSpec.name).toBe("WeatherCard");
  const tools = ["weather.forecast", "image.search", "weather.sample", "image.sample"];

  for (const scenario of LAB_SCENARIOS) {
    expect(scenario.prompt.length).toBeGreaterThan(10);
    expect(scenario.demoResponse.length).toBeGreaterThan(10);
    const result = checkAnswer(scenario.demoResponse, { specs, tools });
    if (scenario.id === "failure-degradation") {
      expect(result.stats.valid).toBe(false);
      const codes = result.diagnostics.map((diagnostic) => diagnostic.code);
      expect(codes).toContain("W_UNKNOWN_COMPONENT");
      expect(codes).toContain("W_UNKNOWN_PROP");
      expect(codes).toContain("E_EXPR_PARSE");
      continue;
    }
    expect(result.stats.valid).toBe(true);
    expect(
      result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    ).toHaveLength(0);
    if (scenario.id === "chit-chat") {
      expect(result.stats.tags).toBe(0);
      expect(result.diagnostics).toHaveLength(0);
    }
    if (scenario.id === "custom-primitive") {
      expect(result.stats.logicFunctions).toBeGreaterThanOrEqual(2);
      expect(result.stats.logicFunctionNames).toContain("drawSunset");
      expect(result.stats.logicFunctionNames).toContain("advanceSunset");
    }
  }

  const summary = collectLogicSummary(scenarioById("custom-primitive")!.demoResponse);
  expect(summary.blocks).toBe(1);
  expect(summary.functions.map((entry) => entry.name)).toEqual([
    "drawSunset",
    "advanceSunset",
  ]);
  expect(summary.functions[0].params).toBe(2);
  expect(configuredBudgetText()).toContain("maxLogicSteps=5000");
  expect(configuredBudgetText()).toContain("maxLogicCallDepth=32");
  expect(configuredBudgetText()).toContain("maxCanvasOps=500");
});

test("L1 prompt builder includes host WeatherCard and tool metadata", () => {
  const prompt = labSystemPrompt();
  expect(prompt).toContain("### WeatherCard");
  expect(prompt).toContain("`weather.forecast`:");
  expect(prompt).toContain("`image.search`:");
  expect(prompt).toContain("Host rendering guidance:");
  expect(prompt).toContain("source-bound Stat/Card");
  expect(prompt).toContain("WeatherCard for a single city's current weather");
  expect(prompt).toContain("so tool results can arrive before the answer ends");
  const messages = buildGatewayMessages({
    history: [{ role: "user", content: "Compare two cities" }],
  });
  expect(messages).toHaveLength(2);
  expect(messages[0].role).toBe("system");
  expect(messages[0].content).toContain("Host rendering guidance:");
  expect(messages[0].content).not.toContain("Scenario guidance:");
  expect(messages[1]).toEqual({ role: "user", content: "Compare two cities" });
});

test("L1 SessionManager retention cap, compaction, state isolation, stop, retry and disposeAll", () => {
  expect(MAX_LIVE_STORES).toBe(24);
  const manager = new SessionManager({ maxLiveStores: MAX_LIVE_STORES });
  const created = new Map<string, ReturnType<SessionManager["createAssistantMessage"]>>();
  for (let index = 0; index < 50; index += 1) {
    manager.addUserMessage(`u-${index}`, `prompt ${index}`);
    const id = `a-${index}`;
    const store = manager.createAssistantMessage(id);
    created.set(id, store);
    manager.appendDelta(id, `Answer ${index} text-${index}`);
    store.set("qty", index);
    manager.finishMessage(id, "stop");
  }
  expect(manager.liveStoreCount()).toBe(MAX_LIVE_STORES);
  expect(manager.disposedIds.size).toBe(50 - MAX_LIVE_STORES);
  expect(manager.disposedOrder.slice(0, 3)).toEqual(["a-0", "a-1", "a-2"]);
  expect(manager.getStore("a-0")).toBeUndefined();
  expect(created.get("a-0")?.isDisposed).toBe(true);
  expect(manager.getCompacted("a-0")?.text).toContain("text-0");
  expect(manager.getCompacted("a-0")?.diagnostics.length).toBeGreaterThanOrEqual(0);
  const cold = manager.messageById("a-0");
  expect(cold?.compacted).toBe(true);
  expect(cold?.text).toContain("text-0");
  // Newest stores remain live with independent state (no cross-message bleed).
  expect(manager.getStore("a-49")?.get("qty")).toBe(49);
  expect(manager.getStore("a-26")?.get("qty")).toBe(26);
  manager.getStore("a-49")!.set("qty", 999);
  expect(manager.getStore("a-48")?.get("qty")).toBe(48);
  expect(manager.getStore("a-49")?.get("qty")).toBe(999);

  // Retry returns the last user prompt/scenario without reusing stores.
  const target = manager.retry("a-49");
  expect(target?.prompt).toBe("prompt 49");
  const retryStore = manager.createAssistantMessage("a-retry");
  expect(retryStore).not.toBe(created.get("a-49"));
  expect(retryStore.get("qty")).toBeUndefined();

  // Retention never disposes actively streaming stores.
  const streaming = new SessionManager({ maxLiveStores: 2 });
  const s1 = streaming.createAssistantMessage("s1");
  const s2 = streaming.createAssistantMessage("s2");
  streaming.appendDelta("s2", "finish me");
  streaming.finishMessage("s2", "stop");
  const s3 = streaming.createAssistantMessage("s3");
  expect(streaming.liveStoreCount()).toBe(2);
  expect(streaming.disposedIds.has("s2")).toBe(true);
  expect(s2.isDisposed).toBe(true);
  expect(s1.isDisposed).toBe(false);
  expect(s3.isDisposed).toBe(false);
  streaming.appendDelta("s1", "partial");
  streaming.stopStream("s1");
  expect(s1.finishReason()).toBe("abort");
  expect(streaming.messageById("s1")?.status).toBe("aborted");
  expect(streaming.liveStoreCount()).toBe(2);
  streaming.disposeAll();
  expect(streaming.liveStoreCount()).toBe(0);
  expect(s1.isDisposed).toBe(true);
  expect(s3.isDisposed).toBe(true);

  manager.disposeAll();
  expect(manager.liveStoreCount()).toBe(0);
  expect(manager.disposedIds.size).toBe(51);
  expect(manager.getStore("a-49")).toBeUndefined();
  expect(manager.messageById("a-49")?.compacted).toBe(true);
  expect(created.get("a-49")?.isDisposed).toBe(true);
});

test("L1 ClientSourceScheduler patches once, dedupes and refetches state-dependent args", async () => {
  let calls = 0;
  const seen: Array<Record<string, unknown>> = [];
  const scheduler = new ClientSourceScheduler({
    specs: labComponentSpecs(),
    tools: {
      "weather.sample": (args) => {
        calls += 1;
        seen.push(args);
        return { temperature: 42, city: args.city, call: calls };
      },
    },
  });
  const store = createAnswerStore({ sources: scheduler });
  store.pushDelta(
    '<Stat id="w1" label="Temp" source="weather.sample" args={{ city: "Seattle" }} value={data.temperature} />',
  );
  await tick();
  expect(calls).toBe(1);
  expect(seen[0]).toEqual({ city: "Seattle" });
  expect(store.getData("w1")).toEqual({ temperature: 42, city: "Seattle", call: 1 });

  // More streamed text must not re-trigger the same completed source node.
  store.pushDelta("\n\nMore streaming text arrives.");
  await tick();
  expect(calls).toBe(1);

  store.pushDelta(
    '\n<Stat id="w2" label="Temp" source="weather.sample" args={{ city: "Portland" }} value={data.temperature} />',
  );
  await tick();
  expect(calls).toBe(2);
  expect(store.getData("w2")).toEqual({ temperature: 42, city: "Portland", call: 2 });

  // State-dependent args refetch when state changes (old call aborted/discarded).
  store.set("city", "Seattle");
  store.pushDelta(
    '\n<Stat id="w3" label="Temp" source="weather.sample" args={{ city: state.city }} value={data.temperature} />',
  );
  await tick();
  expect(calls).toBe(3);
  expect(store.getData("w3")).toEqual({ temperature: 42, city: "Seattle", call: 3 });
  store.set("city", "Portland");
  await tick();
  expect(calls).toBe(4);
  expect(store.getData("w3")).toEqual({ temperature: 42, city: "Portland", call: 4 });
  store.dispose();
  expect(scheduler.inFlightCount()).toBe(0);
});

test("L1 ClientSourceScheduler aborts in-flight tools and suppresses late patches", async () => {
  let capturedSignal: AbortSignal | undefined;
  let resolveTool!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => {
    resolveTool = resolve;
  });
  const scheduler = new ClientSourceScheduler({
    tools: {
      "weather.sample": (_args, options) => {
        capturedSignal = options.signal;
        return pending;
      },
    },
  });
  const store = createAnswerStore({ sources: scheduler });
  store.pushDelta(
    '<Stat id="w1" label="Temp" source="weather.sample" args={{ city: "Seattle" }} value={data.temperature} />',
  );
  expect(capturedSignal).toBeDefined();
  expect(capturedSignal?.aborted).toBe(false);
  expect(scheduler.inFlightCount()).toBe(1);
  scheduler.dispose();
  expect(capturedSignal?.aborted).toBe(true);
  expect(store.getData("w1")).toBeUndefined();
  resolveTool({ temperature: 99 });
  await tick();
  expect(store.getData("w1")).toBeUndefined();
  expect(scheduler.inFlightCount()).toBe(0);
  store.dispose();
});

test("L1 direct client tools: weather.forecast returns real schema and samples are deterministic", async () => {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("geocoding-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          results: [{ name: "Seattle", latitude: 47.6, longitude: -122.3 }],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        current: {
          temperature_2m: 17.5,
          relative_humidity_2m: 64,
          wind_speed_10m: 12,
          weather_code: 2,
        },
      }),
      { status: 200 },
    );
  };
  const tools = createLabClientTools({ fetchImpl });
  const forecast = (await tools["weather.forecast"]({ city: "Seattle" }, {})) as Record<
    string,
    unknown
  >;
  expect(forecast.city).toBe("Seattle");
  expect(forecast.temperatureC).toBe(17.5);
  expect(forecast.value).toBe(17.5);
  expect(forecast.humidity).toBe(64);
  expect(forecast.windKmh).toBe(12);
  expect(forecast.weatherCode).toBe(2);
  expect(wmoLabel(2)).toBe("Partly cloudy");
  expect(urls).toHaveLength(2);
  expect(urls[0]).toContain("geocoding-api.open-meteo.com");
  expect(urls[1]).toContain("api.open-meteo.com");

  const sample = tools["weather.sample"]({ city: "Portland" }, {}) as Record<
    string,
    unknown
  >;
  expect(sample.temperatureC).toBe(21);
  expect(sample.value).toBe(21);
  const image = tools["image.search"]({ query: "Eiffel Tower" }, {}) as Record<
    string,
    unknown
  >;
  expect(String(image.src)).toContain("127.0.0.1");
  expect(image.alt).toBe("Eiffel Tower");
});

test("L1 ClientSourceScheduler re-attaches after store.reset and suppresses old work", async () => {
  let calls = 0;
  const scheduler = new ClientSourceScheduler({
    tools: {
      "weather.sample": () => {
        calls += 1;
        return { temperature: calls };
      },
    },
  });
  const store = createAnswerStore({ sources: scheduler });
  const text =
    '<Stat id="w1" label="Temp" source="weather.sample" args={{ city: "Seattle" }} value={data.temperature} />';
  store.pushDelta(text);
  await tick();
  expect(calls).toBe(1);
  expect(store.getData("w1")).toEqual({ temperature: 1 });
  expect(store.reset()).toBe(true);
  expect(store.getData("w1")).toBeUndefined();
  expect(store.text()).toBe("");
  store.pushDelta(text);
  await tick();
  expect(calls).toBe(2);
  expect(store.getData("w1")).toEqual({ temperature: 2 });
  store.dispose();
});

test("L1 transport parses split SSE frames and falls back when body is not streamable", async () => {
  const encoder = new TextEncoder();
  const frames: Frame[] = [
    { type: "answer.meta", protocol: "iui/1", id: "trace-sse", model: "test-model" },
    { type: "reasoning.delta", text: "Thinking °C 😀" },
    { type: "answer.delta", text: "Hello °C é 😀 world" },
    { type: "answer.patch", key: "w1", data: { temperature: 21 } },
    { type: "answer.done", finishReason: "stop", usage: { inputTokens: 3, outputTokens: 5 } },
  ];
  const sse = frames
    .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
    .join("")
    .concat(": keep-alive\n\n");
  const bytes = encoder.encode(sse);

  const streamableFetch: FetchLike = async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split inside UTF-8 multibyte sequences and JSON tokens.
        for (let offset = 0; offset < bytes.length; offset += 7) {
          controller.enqueue(bytes.slice(offset, offset + 7));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const received: Frame[] = [];
  const result = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    model: "test-model",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: streamableFetch,
    onFrame: (frame) => received.push(frame),
  });
  expect(received).toEqual(frames);
  expect(result.finishReason).toBe("stop");
  expect(result.metaId).toBe("trace-sse");
  expect(result.frames).toBe(5);
  expect(result.aborted).toBe(false);

  // Fallback Response-like with no streamable body: text + incremental decoder.
  const textOnlyFetch: FetchLike = async () =>
    ({
      ok: true,
      status: 200,
      body: null,
      text: async () => sse,
    }) as unknown as Response;
  const fallbackFrames: Frame[] = [];
  const fallback = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: textOnlyFetch,
    onFrame: (frame) => fallbackFrames.push(frame),
  });
  expect(fallbackFrames).toEqual(frames);
  expect(fallback.finishReason).toBe("stop");

  // fetchModels + fetchTrace + clean errors.
  const models = await fetchModels(
    "http://127.0.0.1:8788/",
    async () =>
      new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }, { id: "a" }] }), {
        status: 200,
      }),
  );
  expect(models).toEqual(["a", "b"]);
  let failure = "";
  try {
    await fetchModels(
      "http://127.0.0.1:8788",
      async () => new Response("bad upstream", { status: 502 }),
    );
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  expect(failure).toContain("502");

  const trace = await fetchTrace(
    "http://127.0.0.1:8788",
    "trace-1",
    async () =>
      new Response(
        JSON.stringify({
          ok: true,
          id: "trace-1",
          header: { model: "m" },
          entries: [],
          frames: [{ type: "answer.delta" }],
          diagnostics: [{ code: "W_UNKNOWN_PROP", severity: "warning", message: "x" }],
          stats: { valid: true, chars: 12, nodes: 2, plans: 1 },
        }),
        { status: 200 },
      ),
  );
  expect(trace.id).toBe("trace-1");
  expect(trace.model).toBe("m");
  expect(trace.stats?.valid).toBe(true);
  expect(trace.stats?.chars).toBe(12);
  expect(trace.diagnostics[0].code).toBe("W_UNKNOWN_PROP");
});

test("L1 transport rejects mid-stream failures and premature EOF, preserves abort and done", async () => {
  const encoder = new TextEncoder();
  const deltaSse = `data: ${JSON.stringify({ type: "answer.delta", text: "part" })}\n\n`;

  const readFailureFetch: FetchLike = async () => new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(deltaSse));
        controller.error(new Error("network dropped"));
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const seenDiagCodes: string[] = [];
  let readFailure = "";
  try {
    await streamAnswerFromGateway({
      gatewayUrl: "http://127.0.0.1:8788",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: readFailureFetch,
      onFrame: () => {},
      onDiagnostic: (d) => seenDiagCodes.push(d.code),
    });
  } catch (error) {
    readFailure = error instanceof Error ? error.message : String(error);
  }
  expect(readFailure).toContain("network dropped");
  expect(seenDiagCodes).toContain("E_FRAME_INVALID");

  // Clean EOF without answer.done / answer.error is premature on /answer.
  const prematureFetch: FetchLike = async () => new Response(deltaSse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
  let prematureFailure = "";
  try {
    await streamAnswerFromGateway({
      gatewayUrl: "http://127.0.0.1:8788",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: prematureFetch,
      onFrame: () => {},
    });
  } catch (error) {
    prematureFailure = error instanceof Error ? error.message : String(error);
  }
  expect(prematureFailure).toContain("before answer.done");

  // Non-streamable fallback text without answer.done also fails rather than "stop".
  const fallbackPremature: FetchLike = async () => ({
    ok: true,
    status: 200,
    body: null,
    text: async () => deltaSse,
  }) as unknown as Response;
  let fallbackFailure = "";
  try {
    await streamAnswerFromGateway({
      gatewayUrl: "http://127.0.0.1:8788",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: fallbackPremature,
      onFrame: () => {},
    });
  } catch (error) {
    fallbackFailure = error instanceof Error ? error.message : String(error);
  }
  expect(fallbackFailure).toContain("before answer.done");

  // User abort mid-stream resolves with aborted:true, not a thrown error.
  const ac = new AbortController();
  const abortFetch: FetchLike = async () => new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(deltaSse));
        setTimeout(() => {
          try {
            ac.abort();
            controller.close();
          } catch {
            // Stream may already be cancelled by abort handling.
          }
        }, 10);
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const abortResult = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    messages: [{ role: "user", content: "hi" }],
    signal: ac.signal,
    fetchImpl: abortFetch,
    onFrame: () => {},
  });
  expect(abortResult.aborted).toBe(true);
  expect(abortResult.finishReason).toBe("abort");

  // answer.error terminal frame resolves with hadError:true (no premature-EOF throw).
  const errorFrame = { type: "answer.error", code: "E_UPSTREAM", message: "upstream failed" };
  const errorDone = { type: "answer.done", finishReason: "error" };
  const errorFetch: FetchLike = async () => new Response(
    `data: ${JSON.stringify(errorFrame)}\n\ndata: ${JSON.stringify(errorDone)}\n\n`,
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const errRes = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: errorFetch,
    onFrame: () => {},
  });
  expect(errRes.hadError).toBe(true);
  expect(errRes.finishReason).toBe("error");

  // answer.error WITHOUT a following answer.done must not trip premature-EOF throw.
  const errorOnlyFetch: FetchLike = async () => new Response(
    `data: ${JSON.stringify(errorFrame)}\n\n`,
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const errOnlyRes = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: errorOnlyFetch,
    onFrame: () => {},
  });
  expect(errOnlyRes.hadError).toBe(true);
  expect(errOnlyRes.aborted).toBe(false);

  // answer.done with finishReason "length" is a clean terminal completion.
  const lengthDoneFetch: FetchLike = async () => new Response(
    `data: ${JSON.stringify({ type: "answer.done", finishReason: "length" })}\n\n`,
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const lenRes = await streamAnswerFromGateway({
    gatewayUrl: "http://127.0.0.1:8788",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: lengthDoneFetch,
    onFrame: () => {},
  });
  expect(lenRes.finishReason).toBe("length");
  expect(lenRes.hadError).toBe(false);
});

test("L2 gateway stream socket reset marks message error and re-enables Send", async () => {
  const app = await open("./lab-host-stream-reset.tsx", { width: 1280, height: 840 });
  await app.waitFor("text:Intelligent UI Lab");
  await app.type("label:Prompt", "Break mid-stream");
  await app.press("label:Send");
  await waitTextContains(app, "socket reset mid-stream");
  await app.waitFor("text:Error");
  expect(app.enabled("label:Prompt")).toBe(true);
  await app.type("label:Prompt", "Follow-up after failure");
  await app.waitUntil(() => app.enabled("label:Send"));
  expect(app.texts().filter((t) => t === "Done")).toHaveLength(0);
});

test("L1 direct stream separates reasoning, stops at abortAt and feeds the store", async () => {
  const store = createAnswerStore();
  const result = await streamDirectScenario({
    text: "Hello direct world",
    reasoning: "Reasoning only",
    chunkDelayMs: 0,
    chunkChars: 4,
    onFrame: (frame) => store.ingest(frame),
  });
  expect(result.finishReason).toBe("stop");
  expect(store.getText()).toBe("Hello direct world");
  expect(store.getReasoning()).toBe("Reasoning only");
  expect(store.getText()).not.toContain("Reasoning only");
  expect(store.finishReason()).toBe("stop");
  store.dispose();

  const truncatedStore = createAnswerStore();
  const truncated = await streamDirectScenario({
    text: "abcdefghij",
    abortAt: 4,
    chunkDelayMs: 0,
    chunkChars: 2,
    onFrame: (frame) => truncatedStore.ingest(frame),
  });
  expect(truncated.finishReason).toBe("abort");
  expect(truncatedStore.getText()).toBe("abcd");
  expect(truncatedStore.finishReason()).toBe("abort");
  truncatedStore.dispose();
});

// ---------------------------------------------------------------------------
// L2: headless UI
// ---------------------------------------------------------------------------

test("L2 gateway: models, model selection, streaming, reasoning separation, state and debug drawer", async () => {
  const app = await open("./lab-host-gateway.tsx", { width: 1280, height: 840 });
  await app.waitFor("text:Intelligent UI Lab");
  await app.waitFor("text:Protocol iui/1");
  await waitTextContains(app, "Models: 3");
  await waitTextContains(app, "Gateway models");

  // Named accessible controls.
  expect(accByRole(app, "button", "Toggle scenarios")).toBeDefined();
  expect(accByRole(app, "button", "Gateway mode")).toBeDefined();
  expect(accByRole(app, "button", "Direct mode")).toBeDefined();
  expect(accByRole(app, "button", "Toggle theme")).toBeDefined();
  expect(accByRole(app, "button", "Debug drawer")).toBeDefined();
  expect(accByRole(app, "combobox", "Model")).toBeDefined();
  expect(accByRole(app, "textbox", "Prompt")).toBeDefined();
  expect(accByRole(app, "textbox", "Gateway URL")).toBeDefined();

  // Layout fits 1280x840 without horizontal overflow.
  const root = layoutOf(app, "id:lab-root");
  expect(root.width).toBeLessThanOrEqual(1280);
  expect(root.x + root.width).toBeLessThanOrEqual(1281);
  const sidebar = layoutOf(app, "id:lab-sidebar");
  expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(1281);
  const center = layoutOf(app, "id:lab-center");
  expect(center.width).toBeGreaterThan(200);
  expect(center.x + center.width).toBeLessThanOrEqual(1281);

  // Model selection.
  await app.press("label:Model");
  await app.waitFor("role:listbox");
  await app.press("text:model-c");
  await app.waitUntil(() => !app.shows("role:listbox"));

  await app.type("label:Prompt", "Stream the weather");
  await app.press("label:Send");
  await waitTextContains(app, "POSTs: 1 Model: model-c");
  await waitTextContains(app, "Unique streamed marker: ALPHA-ONCE");
  await app.waitFor("text:21°C");
  await app.waitFor("text:Done");

  // Reasoning is collapsed and never part of the answer.
  expect(app.texts().join("\n")).not.toContain("SECRET-REASONING-TOKEN");
  // Streamed text appears exactly once (no double ingest).
  const joined = app.texts().join("\n");
  expect(joined.split("ALPHA-ONCE").length - 1).toBe(1);

  // External AnswerStore state works (action + expression).
  await app.press("label:Tap me");
  await app.waitFor("text:Tapped now");

  // Expand / collapse reasoning.
  await app.press("label:Reasoning");
  await waitTextContains(app, "SECRET-REASONING-TOKEN");
  const afterExpand = app.texts().join("\n");
  expect(afterExpand).not.toContain("Tapped now Tapped now");
  await app.press("label:Reasoning");
  await app.waitUntil(() => !app.texts().join("\n").includes("SECRET-REASONING-TOKEN"));

  // Debug drawer shows real data and gateway trace.
  await app.press("label:Debug drawer");
  await app.waitFor("text:Raw text");
  await app.waitFor("text:Normalized markdown");
  await waitTextContains(app, "Plans:");
  await waitTextContains(app, "Diagnostics:");
  await waitTextContains(app, "State keys: 1");
  await waitTextContains(app, "Configured budgets (limits):");
  await waitTextContains(app, "maxLogicSteps=5000");
  await waitTextContains(app, "maxLogicCallDepth=32");
  await waitTextContains(app, "maxCanvasOps=500");
  await waitTextContains(app, "Server validation: valid=true chars=123 nodes=2");
  await waitTextContains(app, "W_UNKNOWN_PROP — server demo diagnostic");
  const rawEntries = app.texts().filter((text) => text.includes("Here is the weather card."));
  expect(rawEntries.some((text) => text.includes("SECRET-REASONING-TOKEN"))).toBe(false);

  // Debug drawer stays inside the viewport at 1280.
  const debug = layoutOf(app, "id:lab-debug");
  expect(debug.x + debug.width).toBeLessThanOrEqual(1281);
});

test("L2 stop: aborting a slow stream finishes cleanly and keeps the app responsive", async () => {
  const app = await open("./lab-host-slow.tsx", { width: 1100, height: 800 });
  await app.waitFor("label:Prompt");
  await app.type("label:Prompt", "Start a slow answer");
  await app.press("label:Send");
  await waitTextContains(app, "Partial answer partial-marker before stop");
  expect(app.enabled("label:Stop")).toBe(true);

  const beforeTheme = styleOf(app, "id:lab-root").backgroundColor;
  await app.press("label:Stop");
  await app.waitFor("text:Aborted");
  await app.waitUntil(() => !app.enabled("label:Stop"));

  // App still responds to controls after the abort.
  await app.press("label:Toggle theme");
  await app.waitUntil(
    () => styleOf(app, "id:lab-root").backgroundColor !== beforeTheme,
  );
  expect(app.texts().join("\n")).not.toContain("LATE-FRAME");
});

test("L2 retry: re-sends the last user prompt with a fresh assistant message and store", async () => {
  const app = await open("./lab-host-retry.tsx", { width: 1100, height: 800 });
  await app.waitFor("label:Prompt");
  await app.type("label:Prompt", "Hello retry");
  await app.press("label:Send");
  await waitTextContains(app, "attempt-marker-1");
  await waitTextContains(app, "POSTs: 1 Messages: 2");
  await app.waitUntil(() => app.enabled("label:Retry"));
  await app.press("label:Retry");
  await waitTextContains(app, "attempt-marker-2");
  await waitTextContains(app, "POSTs: 2 Messages: 4");
  await waitTextContains(app, "Answer attempt 2");
  expect(app.texts().join("\n")).toContain("attempt-marker-1");
});

test("L2 Direct mode: scenario streams, slider state survives later tokens and theme toggles", async () => {
  const app = await open("./lab-host-direct.tsx", {
    clock: {},
    width: 1280,
    height: 840,
    platform: "macos",
  });
  await app.waitFor("text:Intelligent UI Lab");
  await app.press("label:Scenario: Bagel recipe scaling");
  await app.waitUntil(() =>
    (app.value("label:Prompt") ?? "").includes("bagel recipe"),
  );
  await app.press("label:Send");
  await app.waitFor("label:Bagels");
  expect(app.texts().join("\n")).not.toContain("single bound slider");

  // Drag the slider mid-stream and verify the derived expression follows the
  // new state value and survives the rest of the stream.
  await app.drag("label:Bagels", { x: 80 }, { hold: 0 });
  await app.waitUntil(() => {
    const slider = accByRole(app, "adjustable", "Bagels");
    return slider?.value !== undefined && slider.value !== "3";
  });
  const draggedValue = Number(accByRole(app, "adjustable", "Bagels")?.value);
  expect(draggedValue).toBeGreaterThan(3);
  await app.waitFor(`text:Flour needed: ${draggedValue * 60} g`);
  await app.waitFor("text:Done");
  expect(app.texts().join("\n")).not.toContain("Flour needed: 180 g");

  // Reasoning panel defaults collapsed, expands and collapses on press.
  await app.press("label:Reasoning");
  await waitTextContains(app, "single bound slider");
  await app.press("label:Reasoning");
  await app.waitUntil(() => !app.texts().join("\n").includes("single bound slider"));

  // Theme toggle changes the rendered token background color.
  const lightBg = styleOf(app, "id:lab-root").backgroundColor;
  await app.press("label:Toggle theme");
  await app.waitUntil(() => styleOf(app, "id:lab-root").backgroundColor !== lightBg);
});

test("L2 Direct mode + client source tool: fake weather tool patches WeatherCard", async () => {
  const app = await open("./lab-host-source.tsx", {
    clock: {},
    width: 1200,
    height: 800,
  });
  await app.press("label:Scenario: Host WeatherCard component");
  await app.press("label:Send");
  await app.waitFor("text:99°C");
  await app.waitFor("text:Seattle");
  expect(app.texts().join("\n")).not.toContain("W_UNKNOWN_COMPONENT");
});

test("L2 failure presets: logic budget rollback, degradation diagnostics and mid-stream abort", async () => {
  const app = await open("./lab-host-failure.tsx", {
    clock: {},
    width: 1220,
    height: 850,
  });
  await app.press("label:Scenario: Failure: logic budget rollback");
  await app.press("label:Send");
  await app.waitFor("label:Run loop");
  await waitTextContains(app, "No state write committed yet.");
  await app.press("label:Run loop");
  await waitTextContains(app, "No state write committed yet.");
  expect(app.texts().join("\n")).not.toContain("State write escaped");
  await app.press("label:Debug drawer");
  await waitTextContains(app, "E_LOGIC_BUDGET");

  await app.press("label:Scenario: Failure: unknown/bad components");
  await app.press("label:Send");
  await waitTextContains(app, "After the degradation, valid content still renders.");
  await waitTextContains(app, "W_UNKNOWN_COMPONENT");
  await waitTextContains(app, "W_UNKNOWN_PROP");
  await waitTextContains(app, "E_EXPR_PARSE");

  await app.press("label:Scenario: Failure: mid-stream abort");
  await app.press("label:Send");
  await app.waitFor("text:Aborted");
  await waitTextContains(app, "Here is a careful comparison");
});

test("L2 List recycling: 50 messages keep 24 live stores, compact 26 cold answers and scroll cleanly", async () => {
  const app = await open("./lab-host-recycling.tsx", { width: 1280, height: 840, clock: {} });
  await app.waitFor("text:Stats live=24 disposed=26 messages=100");
  await waitTextContains(app, "marker-49");

  await app.scroll("id:conversation", -20000);
  await waitTextContains(app, "marker-0");
  await waitTextContains(app, "Answer 0 marker-0");

  await app.scroll("id:conversation", 20000);
  await waitTextContains(app, "marker-49");
  await app.waitFor("text:Stats live=24 disposed=26 messages=100");
  expect(app.texts().join("\n")).not.toContain("Your interactive content is unavailable");
});

test("L2 keyboard and theme: Tab focus rings, Enter activates scenario, Space toggles theme", async () => {
  const app = await open("./lab-host-direct.tsx", {
    platform: "macos",
    width: 1200,
    height: 840,
  });
  await app.waitFor("text:Intelligent UI Lab");
  await focusSelector(app, "label:Scenario: Bagel recipe scaling");
  await app.keyboard.press("Enter");
  await app.waitUntil(() =>
    (app.value("label:Prompt") ?? "").includes("bagel recipe"),
  );
  expect(accByRole(app, "button", "Scenario: Bagel recipe scaling")).toBeDefined();

  const before = styleOf(app, "id:lab-root").backgroundColor;
  await focusSelector(app, "label:Toggle theme");
  await app.keyboard.press("Space");
  await app.waitUntil(() => styleOf(app, "id:lab-root").backgroundColor !== before);
});

test("L2 layout: lab fits 1280x840 and captures light/dark screenshots", async () => {
  const app = await open("./lab-host-gateway.tsx", { width: 1280, height: 840 });
  await app.waitFor("text:Intelligent UI Lab");
  await waitTextContains(app, "Models: 3");
  await app.type("label:Prompt", "Stream the weather");
  await app.press("label:Send");
  await app.waitFor("text:21°C");
  await app.waitFor("text:Done");

  const root = layoutOf(app, "id:lab-root");
  expect(root.width).toBeLessThanOrEqual(1280);
  const center = layoutOf(app, "id:lab-center");
  expect(center.x + center.width).toBeLessThanOrEqual(1281);

  await app.setColorScheme("light");
  const light = styleOf(app, "id:lab-root").backgroundColor;
  await saveShot(app, "/tmp/iui-screenshots/lab-light.png");
  await app.setColorScheme("dark");
  const dark = styleOf(app, "id:lab-root").backgroundColor;
  expect(light).not.toBe(dark);
  await saveShot(app, "/tmp/iui-screenshots/lab-dark.png");
});
