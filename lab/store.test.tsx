import { computed } from "nsh";
import { expect, test } from "nsh/test";
import {
  buildBindPlan,
  combineAbortSignals,
  createAnswerStore,
  DEFAULT_MAX_ANSWER_CHARS,
  DEFAULT_MAX_DATA_SLOT_BYTES,
  DEFAULT_MAX_DATA_SLOTS,
  DEFAULT_MAX_DIAGNOSTICS,
  DEFAULT_MAX_REASONING_CHARS,
  DEFAULT_MAX_STATE_KEYS,
  E_ANSWER_TOO_LARGE,
  E_FRAME_INVALID,
  evaluateSource,
  W_ACTION_FAILED,
  W_DIAGNOSTIC_LIMIT,
  W_UNKNOWN_PROP,
  W_UNKNOWN_TOOL,
  type Diagnostic,
  type SourceScheduler,
} from "nsh-intelligent-ui";

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeAbortSignal(): {
  signal: AbortSignal;
  addCount: number;
  removeCount: number;
  abort(reason?: unknown): void;
} {
  const listeners = new Set<() => void>();
  let addCount = 0;
  let removeCount = 0;
  let aborted = false;
  let reason: unknown;
  const signal = {
    get aborted() {
      return aborted;
    },
    get reason() {
      return reason;
    },
    addEventListener(_type: string, listener: (...args: unknown[]) => void) {
      addCount += 1;
      listeners.add(listener as () => void);
    },
    removeEventListener(_type: string, listener: (...args: unknown[]) => void) {
      removeCount += 1;
      listeners.delete(listener as () => void);
    },
  };
  return {
    signal: signal as unknown as AbortSignal,
    get addCount() {
      return addCount;
    },
    get removeCount() {
      return removeCount;
    },
    abort(nextReason?: unknown) {
      aborted = true;
      reason = nextReason;
      for (const listener of Array.from(listeners)) {
        listeners.delete(listener);
        listener();
      }
    },
  };
}

test("state cells support get/set/update and first-initial bind semantics", () => {
  const store = createAnswerStore();
  expect(store.maxAnswerChars).toBe(DEFAULT_MAX_ANSWER_CHARS);
  expect(store.maxReasoningChars).toBe(DEFAULT_MAX_REASONING_CHARS);
  expect(store.maxStateKeys).toBe(DEFAULT_MAX_STATE_KEYS);
  expect(store.maxDataSlotBytes).toBe(DEFAULT_MAX_DATA_SLOT_BYTES);
  expect(store.maxDiagnostics).toBe(DEFAULT_MAX_DIAGNOSTICS);

  expect(store.get("count")).toBeUndefined();
  expect(store.set("count", 1)).toBe(true);
  expect(store.get("count")).toBe(1);
  expect(store.state.count).toBe(1);
  expect(store.peek("count")).toBe(1);

  expect(store.update("count", (previous) => (previous as number) + 2)).toBe(true);
  expect(store.get("count")).toBe(3);
  expect(store.has("count")).toBe(true);
  expect(store.getInitial("count")).toBe(1);

  // First initial initializes; later initialize calls never overwrite.
  expect(store.initializeCell("day", 172)).toBe(true);
  expect(store.get("day")).toBe(172);
  expect(store.getInitial("day")).toBe(172);
  expect(store.set("day", 200)).toBe(true);
  expect(store.initializeCell("day", 999)).toBe(false);
  expect(store.get("day")).toBe(200);
  expect(store.getInitial("day")).toBe(172);
  expect(store.resetCell("day")).toBe(true);
  expect(store.get("day")).toBe(172);

  expect(store.initializeBoundCell("open", true)).toBe(true);
  expect(store.initializeBoundCell("open", false)).toBe(false);
  expect(store.get("open")).toBe(true);
  expect(store.initializeCell("skipped", undefined)).toBe(false);
  expect(store.has("skipped")).toBe(false);

  expect(store.set("bad key", 1)).toBe(false);
  expect(store.hasDiagnostic(W_ACTION_FAILED)).toBe(true);
  expect(store.diagnostics()[0].code).toBe(W_ACTION_FAILED);
  expect(store.set("x-y", 7)).toBe(true);
  expect(store.state["x-y"]).toBe(7);
});

test("set/update record the first value as initial and bind initial never overwrites", () => {
  const store = createAnswerStore();
  expect(store.set("day", 10)).toBe(true);
  expect(store.getInitial("day")).toBe(10);
  expect(store.initializeBoundCell("day", 172)).toBe(false);
  expect(store.get("day")).toBe(10);
  expect(store.resetCell("day")).toBe(true);
  expect(store.get("day")).toBe(10);

  expect(store.update("n", () => 5)).toBe(true);
  expect(store.getInitial("n")).toBe(5);
  expect(store.set("n", 9)).toBe(true);
  expect(store.resetCell("n")).toBe(true);
  expect(store.get("n")).toBe(5);

  // Bind initial still applies when the cell is truly absent.
  expect(store.initializeBoundCell("fresh", 7)).toBe(true);
  expect(store.get("fresh")).toBe(7);
});

test("maxStateKeys rejects new keys with a diagnostic without growing", () => {
  const store = createAnswerStore({ maxStateKeys: 2 });
  expect(store.set("a", 1)).toBe(true);
  expect(store.set("b", 2)).toBe(true);
  expect(store.set("c", 3)).toBe(false);
  expect(store.has("c")).toBe(false);
  expect(store.get("c")).toBeUndefined();
  expect(store.diagnostics()[0].code).toBe(E_ANSWER_TOO_LARGE);
  expect(Object.keys(store.state)).toEqual(["a", "b"]);

  // Existing keys remain writable after the limit.
  expect(store.set("a", 10)).toBe(true);
  expect(store.get("a")).toBe(10);

  // update/initializeCell also respect the cap.
  expect(store.update("d", (previous) => previous ?? 1)).toBe(false);
  expect(store.initializeCell("e", 1)).toBe(false);
  expect(store.has("d")).toBe(false);
  expect(store.has("e")).toBe(false);
  expect(store.diagnostics().filter((d) => d.code === E_ANSWER_TOO_LARGE).length).toBeGreaterThan(1);
});

test("writes notify only readers of the written cell", () => {
  const store = createAnswerStore();
  store.set("a", 1);
  store.set("b", 10);

  let aRuns = 0;
  let bRuns = 0;
  let missingRuns = 0;
  const aValue = computed(() => {
    aRuns += 1;
    return store.state.a;
  });
  const bValue = computed(() => {
    bRuns += 1;
    return store.state.b;
  });
  const missingValue = computed(() => {
    missingRuns += 1;
    return store.state.c === undefined ? "none" : store.state.c;
  });

  expect(aValue()).toBe(1);
  expect(bValue()).toBe(10);
  expect(missingValue()).toBe("none");
  expect(aRuns).toBe(1);
  expect(bRuns).toBe(1);
  expect(missingRuns).toBe(1);

  store.set("a", 2);
  expect(aValue()).toBe(2);
  expect(aRuns).toBe(2);
  expect(bValue()).toBe(10);
  expect(bRuns).toBe(1);
  expect(missingValue()).toBe("none");
  expect(missingRuns).toBe(1);

  store.set("b", 20);
  expect(bValue()).toBe(20);
  expect(bRuns).toBe(2);
  expect(aValue()).toBe(2);
  expect(aRuns).toBe(2);

  // Creating a previously missing key wakes readers of missing keys only.
  store.set("c", "yes");
  expect(missingValue()).toBe("yes");
  expect(missingRuns).toBe(2);
  store.set("a", 3);
  expect(aValue()).toBe(3);
  expect(aRuns).toBe(3);
  expect(missingRuns).toBe(2);
});

test("data slots are reactive per key and patches before node availability are cached", () => {
  const store = createAnswerStore();
  let slotRuns = 0;
  let otherRuns = 0;
  const slot = computed(() => {
    slotRuns += 1;
    return store.getData("weather");
  });
  const other = computed(() => {
    otherRuns += 1;
    return store.getData("chart");
  });

  expect(slot()).toBeUndefined();
  expect(other()).toBeUndefined();
  expect(slotRuns).toBe(1);
  expect(otherRuns).toBe(1);

  // Patch arrives before the node renders; the slot is cached.
  expect(store.patch("weather", { temp: 20 })).toBe(true);
  expect(store.hasData("weather")).toBe(true);
  expect(store.dataKeys()).toContain("weather");
  expect(store.getData("weather")).toEqual({ temp: 20 });
  expect(store.data.weather).toEqual({ temp: 20 });
  expect(slot()).toEqual({ temp: 20 });
  expect(slotRuns).toBe(2);
  expect(other()).toBeUndefined();
  expect(otherRuns).toBe(1);

  // Later patches win and notify only that slot's readers.
  expect(store.patch("weather", { temp: 21 })).toBe(true);
  expect(store.getData("weather")).toEqual({ temp: 21 });
  expect(slot()).toEqual({ temp: 21 });
  expect(slotRuns).toBe(3);
  expect(otherRuns).toBe(1);

  expect(store.patch("chart", { type: "line" })).toBe(true);
  expect(other()).toEqual({ type: "line" });
  expect(otherRuns).toBe(2);
  expect(slotRuns).toBe(3);

  // Explicit patchError writes the error variant.
  expect(store.patchError("weather", "offline")).toBe(true);
  expect(store.getData("weather")).toEqual({ error: "offline" });
  expect(store.getDataError("weather")).toBe("offline");

  // Plain data with an `error` field is NOT coerced into an error slot.
  expect(store.patch("weather", { error: "none" })).toBe(true);
  expect(store.getData("weather")).toEqual({ error: "none" });
  expect(store.getDataError("weather")).toBeUndefined();

  // Non-JSON data is rejected without replacing the current slot.
  expect(store.patch("weather", new Error("nope"))).toBe(false);
  expect(store.getData("weather")).toEqual({ error: "none" });

  expect(store.patchError("weather", "boom")).toBe(true);
  expect(store.getData("weather")).toEqual({ error: "boom" });
  expect(store.getDataError("weather")).toBe("boom");
  expect(store.patch("weather", { temp: 22 })).toBe(true);
  expect(store.getDataError("weather")).toBeUndefined();
  expect(store.getData("weather")).toEqual({ temp: 22 });

  // Ingested patches share the same slot cache and latest-wins semantics.
  const store2 = createAnswerStore();
  expect(
    store2.ingest({
      type: "answer.patch",
      key: "chart",
      data: { points: [1, 2] },
    }),
  ).toBe(true);
  expect(store2.getData("chart")).toEqual({ points: [1, 2] });
  expect(
    store2.ingest({
      type: "answer.patch",
      key: "chart",
      data: { points: [3, 4] },
    }),
  ).toBe(true);
  expect(store2.getData("chart")).toEqual({ points: [3, 4] });
  expect(
    store2.ingest({ type: "answer.patch", key: "chart", error: "bad args" }),
  ).toBe(true);
  expect(store2.getData("chart")).toEqual({ error: "bad args" });
});

test("data slot byte limit rejects oversized patches and keeps the old value", () => {
  const store = createAnswerStore({ maxDataSlotBytes: 64 });
  expect(store.patch("big", "x".repeat(200))).toBe(false);
  expect(store.hasData("big")).toBe(false);
  expect(store.getData("big")).toBeUndefined();
  expect(store.hasDiagnostic(E_ANSWER_TOO_LARGE)).toBe(true);

  expect(store.patch("big", "ok")).toBe(true);
  expect(store.patch("big", "y".repeat(200))).toBe(false);
  expect(store.getData("big")).toBe("ok");
  expect(store.patchError("big", "e".repeat(200))).toBe(false);
  expect(store.getData("big")).toBe("ok");

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  expect(store.patch("cyclic", cyclic)).toBe(false);
  expect(store.hasData("cyclic")).toBe(false);
  expect(store.patch("bad key", 1)).toBe(false);
  expect(store.hasDiagnostic(W_ACTION_FAILED)).toBe(true);
});

test("maxDataSlots caps data slots without growing", () => {
  const store = createAnswerStore({ maxDataSlots: 2 });
  expect(store.maxDataSlots).toBe(2);
  expect(store.patch("a", 1)).toBe(true);
  expect(store.patch("b", 2)).toBe(true);
  expect(store.patch("c", 3)).toBe(false);
  expect(store.hasData("c")).toBe(false);
  expect(store.dataKeys()).toEqual(["a", "b"]);
  expect(store.diagnostics()[0].code).toBe(E_ANSWER_TOO_LARGE);

  // Existing slots remain writable after the cap.
  expect(store.patch("a", 10)).toBe(true);
  expect(store.getData("a")).toBe(10);

  expect(store.patchError("d", "err")).toBe(false);
  expect(store.hasData("d")).toBe(false);
  expect(store.ingest({ type: "answer.patch", key: "e", data: 1 })).toBe(false);
  expect(store.hasData("e")).toBe(false);

  const defaults = createAnswerStore();
  expect(defaults.maxDataSlots).toBe(DEFAULT_MAX_DATA_SLOTS);
});

test("raw text and reasoning enforce caps and finish ignores late input", () => {
  const store = createAnswerStore({ maxAnswerChars: 5, maxReasoningChars: 4 });
  expect(store.pushDelta("abc")).toBe(true);
  expect(store.pushDelta("def")).toBe(false);
  expect(store.text()).toBe("abc");
  expect(store.raw()).toBe("abc");
  expect(store.getText()).toBe("abc");
  expect(store.hasDiagnostic(E_ANSWER_TOO_LARGE)).toBe(true);

  expect(store.pushDelta("de")).toBe(true);
  expect(store.text()).toBe("abcde");
  expect(store.pushDelta("f")).toBe(false);
  expect(store.pushDelta("x".repeat(200_000))).toBe(false);
  expect(store.text()).toBe("abcde");

  expect(store.pushReasoning("1234")).toBe(true);
  expect(store.pushReasoning("5")).toBe(false);
  expect(store.reasoning()).toBe("1234");
  expect(store.getReasoning()).toBe("1234");
  expect(store.pushReasoning("z".repeat(100_000))).toBe(false);
  expect(store.reasoning()).toBe("1234");

  expect(store.finish("stop")).toBe(true);
  expect(store.finished()).toBe(true);
  expect(store.done()).toBe(true);
  expect(store.streaming()).toBe(false);
  expect(store.finishReason()).toBe("stop");
  expect(store.answer.done).toBe(true);
  expect(store.finish("length")).toBe(false);
  expect(store.finishReason()).toBe("stop");
  expect(store.pushDelta("late")).toBe(false);
  expect(store.pushReasoning("late")).toBe(false);
  expect(store.ingest({ type: "answer.delta", text: "late" })).toBe(false);
  expect(store.text()).toBe("abcde");
});

test("ingest handles all protocol frames and rejects invalid frames without throwing", () => {
  const seen: Diagnostic[] = [];
  const store = createAnswerStore({ onDiagnostic: (diagnostic) => seen.push(diagnostic) });
  expect(
    store.ingest({
      type: "answer.meta",
      protocol: "iui/1",
      id: "a1",
      model: "local",
      tools: ["weather"],
    }),
  ).toBe(true);
  expect(store.meta()?.protocol).toBe("iui/1");
  expect(store.meta()?.id).toBe("a1");
  expect(store.meta()?.model).toBe("local");
  expect(store.meta()?.tools).toEqual(["weather"]);

  // Major mismatch is best-effort with an info diagnostic.
  expect(store.ingest({ type: "answer.meta", protocol: "iui/2" })).toBe(true);
  const info = store
    .diagnostics()
    .filter((d) => d.code === E_FRAME_INVALID && d.severity === "info");
  expect(info).toHaveLength(1);
  expect(store.meta()?.id).toBe("a1");

  expect(store.ingest({ type: "answer.delta", text: "Hi " })).toBe(true);
  expect(store.ingest({ type: "answer.delta", text: "there" })).toBe(true);
  expect(store.ingest({ type: "reasoning.delta", text: "thinking" })).toBe(true);
  expect(store.text()).toBe("Hi there");
  expect(store.reasoning()).toBe("thinking");

  expect(
    store.ingest({ type: "answer.patch", key: "weather", data: { temp: 18 } }),
  ).toBe(true);
  expect(store.getData("weather")).toEqual({ temp: 18 });

  expect(
    store.ingest({
      type: "answer.done",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 4 },
    }),
  ).toBe(true);
  expect(store.finished()).toBe(true);
  expect(store.streaming()).toBe(false);
  expect(store.finishReason()).toBe("stop");
  expect(store.usage()).toEqual({ inputTokens: 10, outputTokens: 4 });
  expect(store.diagnostics().some((d) => d.code === E_FRAME_INVALID && d.severity === "warning")).toBe(false);

  // Late frames are ignored after finish.
  expect(store.ingest({ type: "answer.delta", text: " late" })).toBe(false);
  expect(store.ingest({ type: "answer.patch", key: "late", data: 1 })).toBe(false);
  expect(store.text()).toBe("Hi there");
  expect(store.hasData("late")).toBe(false);

  // answer.error marks the answer finished and exposes error/code.
  const errored = createAnswerStore();
  expect(
    errored.ingest({ type: "answer.error", code: "E_NET", message: "network down" }),
  ).toBe(true);
  expect(errored.error()).toBe("network down");
  expect(errored.errorCode()).toBe("E_NET");
  expect(errored.finished()).toBe(true);
  expect(errored.streaming()).toBe(false);
  expect(errored.finishReason()).toBe("error");
  expect(errored.answer.done).toBe(true);
  expect(errored.answer.error).toBe("network down");

  // Invalid frames never throw and record E_FRAME_INVALID.
  const bad = createAnswerStore();
  const invalidFrames: unknown[] = [
    null,
    undefined,
    42,
    [],
    {},
    { type: 123 },
    { type: "unknown.frame" },
    { type: "answer.meta" },
    { type: "answer.meta", protocol: 5 },
    { type: "answer.meta", protocol: "iui/1", id: 5 },
    { type: "answer.delta", text: 123 },
    { type: "reasoning.delta", text: null },
    { type: "answer.patch", key: "ok" },
    { type: "answer.patch", key: "bad key", data: 1 },
    { type: "answer.patch", key: "ok", error: 7 },
    { type: "answer.done", finishReason: "weird" },
    { type: "answer.done", finishReason: "stop", usage: { inputTokens: "x" } },
    { type: "answer.error", code: 1, message: "x" },
  ];
  for (const frame of invalidFrames) {
    expect(bad.ingest(frame)).toBe(false);
  }
  expect(bad.diagnostics().length).toBeGreaterThan(0);
  expect(bad.diagnostics().every((d) => d.code === E_FRAME_INVALID)).toBe(true);
  expect(bad.text()).toBe("");
  expect(bad.finished()).toBe(false);
});

test("ingest truncates untrusted diagnostic strings and caps unique diagnostics", () => {
  const huge = "x".repeat(50_000);
  const store = createAnswerStore({ maxDiagnostics: 5 });
  expect(store.ingest({ type: huge })).toBe(false);
  const unknown = store.diagnostics()[0];
  expect(unknown.code).toBe(E_FRAME_INVALID);
  expect(unknown.severity).toBe("info");
  expect(unknown.message.length).toBeLessThanOrEqual(100);
  expect(JSON.stringify(unknown.detail ?? "").length).toBeLessThanOrEqual(200);

  expect(store.ingest({ type: "answer.meta", protocol: huge })).toBe(true);
  const protocolInfo = store
    .diagnostics()
    .find(
      (d) =>
        d.code === E_FRAME_INVALID &&
        d.severity === "info" &&
        d.message !== unknown.message,
    );
  expect(protocolInfo).toBeDefined();
  expect(protocolInfo?.message.length).toBeLessThanOrEqual(100);
  expect(JSON.stringify(protocolInfo?.detail ?? "").length).toBeLessThanOrEqual(200);

  // Many unique invalid frames stay within maxDiagnostics.
  for (let i = 0; i < 200; i++) {
    store.ingest({ type: `unknown-${i}` });
  }
  expect(store.diagnostics()).toHaveLength(5);
  expect(store.diagnostics()[4].code).toBe(W_DIAGNOSTIC_LIMIT);
});

test("executeAction covers set/toggle/inc/reset/seq/call/emit and bind sugar", async () => {
  const calls: Array<{ args: Record<string, unknown>; hasSignal: boolean }> = [];
  const events: Array<{ name: string; payload?: unknown; key?: string }> = [];
  const store = createAnswerStore({
    tools: {
      double: async (args, options) => {
        calls.push({ args, hasSignal: "signal" in options });
        return (args.n as number) * 2;
      },
      fail: async () => {
        throw new Error("tool down");
      },
    },
    onEvent: (event) => {
      events.push(event);
    },
  });
  store.initializeCell("count", 1);
  store.initializeCell("label", "init");

  const seq = await store.executeAction(
    "seq(set('label', 'start'), inc('count', 2), toggle('flag'), set('day', state.count + 5))",
  );
  expect(seq.status).toBe("ok");
  expect(store.get("count")).toBe(3);
  expect(store.get("label")).toBe("start");
  expect(store.get("flag")).toBe(true);
  expect(store.get("day")).toBe(8);

  await store.executeAction("reset('label')");
  expect(store.get("label")).toBe("init");

  const called = await store.executeAction("call('double', { n: 21 }, 'result')");
  expect(called.status).toBe("ok");
  expect(store.get("result")).toBe(42);
  expect(calls).toHaveLength(1);
  expect(calls[0].args).toEqual({ n: 21 });
  expect(calls[0].hasSignal).toBe(true);

  const missingTool = await store.executeAction("call('missing', {}, 'out')");
  expect(missingTool.status).toBe("failed");
  expect(store.hasDiagnostic(W_UNKNOWN_TOOL)).toBe(true);
  expect(store.has("out")).toBe(false);

  const failedTool = await store.executeAction("call('fail', {}, 'out')");
  expect(failedTool.status).toBe("failed");
  expect(store.hasDiagnostic(W_ACTION_FAILED)).toBe(true);
  expect(store.has("out")).toBe(false);

  await store.executeAction("emit('saved', { id: state.count })", { key: "n1" });
  expect(events).toHaveLength(1);
  expect(events[0]).toEqual({ name: "saved", payload: { id: 3 }, key: "n1" });

  // Bind sugar initializes on first use and never overwrites an existing cell.
  const bound = createAnswerStore();
  await bound.executeBind("day", 200, { initial: 172 });
  expect(bound.get("day")).toBe(200);
  expect(bound.getInitial("day")).toBe(172);
  await bound.executeBind("day", 300, { initial: 999 });
  expect(bound.get("day")).toBe(300);
  expect(bound.getInitial("day")).toBe(172);

  const planResult = buildBindPlan("slider", 10);
  expect(planResult.ok).toBe(true);
  if (planResult.plan !== undefined) {
    expect(bound.initializeBind(planResult.plan)).toBe(true);
    expect(bound.get("slider")).toBe(10);
    const changed = await bound.executeBind(planResult.plan, 20);
    expect(changed.status).toBe("ok");
    expect(bound.get("slider")).toBe(20);
    expect(bound.initializeBind(planResult.plan)).toBe(false);
    expect(bound.get("slider")).toBe(20);
  }

  // onEvent callback failures are caught and reported as W_ACTION_FAILED.
  const throwingEvents = createAnswerStore({
    onEvent: () => {
      throw new Error("host exploded");
    },
  });
  const emitted = await throwingEvents.executeAction("emit('x')");
  expect(emitted.status).toBe("failed");
  expect(throwingEvents.hasDiagnostic(W_ACTION_FAILED)).toBe(true);
});

test("scope exposes reactive state, data and answer for IU-Expr", () => {
  const store = createAnswerStore();
  store.set("count", 2);
  store.patch("chart", { points: [1, 2] });

  const stateEval = evaluateSource("state.count * 10", store.scope());
  expect(stateEval.value).toBe(20);
  const dataEval = evaluateSource("data.points.length", store.scope({ data: { points: [1, 2, 3] } }));
  expect(dataEval.value).toBe(3);
  expect(evaluateSource("answer.done", store.scope()).value).toBe(false);

  let runs = 0;
  const derived = computed(() => {
    runs += 1;
    return evaluateSource("state.count * 10", store.scope()).value;
  });
  expect(derived()).toBe(20);
  expect(runs).toBe(1);
  store.set("count", 3);
  expect(derived()).toBe(30);
  expect(runs).toBe(2);
  store.set("other", 1);
  expect(derived()).toBe(30);
  expect(runs).toBe(2);

  store.finish("stop");
  expect(evaluateSource("answer.done", store.scope()).value).toBe(true);
});

test("dispose aborts pending tool calls and ignores late results", async () => {
  const gate = deferred<number>();
  let capturedSignal: AbortSignal | undefined;
  const store = createAnswerStore({
    tools: {
      slow: (_args, options) => {
        capturedSignal = options.signal;
        return gate.promise;
      },
    },
  });

  const pending = store.executeAction("call('slow', {}, 'late')");
  expect(capturedSignal).toBeDefined();
  expect(capturedSignal?.aborted).toBe(false);
  store.dispose();
  expect(capturedSignal?.aborted).toBe(true);
  gate.resolve(99);
  await pending;
  expect(store.get("late")).toBeUndefined();
  expect(store.has("late")).toBe(false);
  expect(store.getData("late")).toBeUndefined();

  let called = false;
  const disposed = createAnswerStore({
    tools: {
      ping: () => {
        called = true;
        return 1;
      },
    },
  });
  disposed.dispose();
  const result = await disposed.executeAction("call('ping')");
  expect(result.status).toBe("failed");
  expect(called).toBe(false);
  expect(disposed.set("x", 1)).toBe(false);
});

test("action abort combines caller signal and dispose with listener cleanup", async () => {
  const gate = deferred<number>();
  let captured: AbortSignal | undefined;
  const store = createAnswerStore({
    tools: {
      slow: (_args, options) => {
        captured = options.signal;
        return gate.promise;
      },
    },
  });
  const caller = new AbortController();
  const pending = store.executeAction("call('slow')", { signal: caller.signal });
  expect(captured).toBeDefined();
  expect(captured?.aborted).toBe(false);
  caller.abort();
  expect(captured?.aborted).toBe(true);
  gate.resolve(1);
  await pending;

  const gate2 = deferred<number>();
  let captured2: AbortSignal | undefined;
  const store2 = createAnswerStore({
    tools: {
      slow: (_args, options) => {
        captured2 = options.signal;
        return gate2.promise;
      },
    },
  });
  const caller2 = new AbortController();
  const pending2 = store2.executeAction("call('slow')", { signal: caller2.signal });
  expect(captured2?.aborted).toBe(false);
  store2.dispose();
  expect(captured2?.aborted).toBe(true);
  gate2.resolve(2);
  await pending2;

  // Manual bridge helper forwards both signals and removes listeners.
  const first = makeFakeAbortSignal();
  const second = makeFakeAbortSignal();
  const combined = combineAbortSignals(first.signal, second.signal);
  expect(first.addCount).toBe(1);
  expect(second.addCount).toBe(1);
  second.abort("caller");
  expect(combined.signal.aborted).toBe(true);
  expect(combined.signal.reason).toBe("caller");
  expect(first.removeCount).toBe(1);
  expect(second.removeCount).toBe(1);
  combined.cleanup();
  expect(first.removeCount).toBe(1);
});

test("streaming state is reactive through dispose", () => {
  const store = createAnswerStore();
  let streamRuns = 0;
  let answerRuns = 0;
  const stream = computed(() => {
    streamRuns += 1;
    return store.streaming();
  });
  const answerStream = computed(() => {
    answerRuns += 1;
    return store.answer.streaming;
  });
  expect(stream()).toBe(true);
  expect(answerStream()).toBe(true);
  expect(streamRuns).toBe(1);
  expect(answerRuns).toBe(1);

  store.dispose();
  expect(stream()).toBe(false);
  expect(answerStream()).toBe(false);
  expect(streamRuns).toBe(2);
  expect(answerRuns).toBe(2);
  store.dispose();
  expect(streamRuns).toBe(2);
});

test("reset starts a fresh answer and ignores writes from the previous generation", async () => {
  const gate = deferred<string>();
  const store = createAnswerStore({
    tools: {
      slow: () => gate.promise,
    },
  });
  const pending = store.executeAction("call('slow', {}, 'late')");
  store.set("x", 1);
  store.patch("slot", { a: 1 });
  store.pushDelta("hello");
  store.pushReasoning("why");
  store.report(W_UNKNOWN_PROP, "prop");
  store.finish("stop");

  let runs = 0;
  const oldReader = computed(() => {
    runs += 1;
    return store.state.x;
  });
  expect(oldReader()).toBe(1);
  expect(runs).toBe(1);

  expect(store.reset()).toBe(true);
  expect(store.get("x")).toBeUndefined();
  expect(store.hasData("slot")).toBe(false);
  expect(store.getData("slot")).toBeUndefined();
  expect(store.getText()).toBe("");
  expect(store.getReasoning()).toBe("");
  expect(store.finished()).toBe(false);
  expect(store.streaming()).toBe(true);
  expect(store.error()).toBeUndefined();
  expect(store.finishReason()).toBeUndefined();
  expect(store.diagnostics()).toHaveLength(0);

  store.set("x", 2);
  expect(store.get("x")).toBe(2);
  // Old readers hold the old cell signals; new answer writes do not reach them.
  expect(oldReader()).toBe(1);
  expect(runs).toBe(1);
  const newReader = computed(() => store.state.x);
  expect(newReader()).toBe(2);

  gate.resolve("old");
  await pending;
  expect(store.get("x")).toBe(2);
  expect(store.has("late")).toBe(false);
});

test("reset reuses top-level signal identities and notifies existing computed/effect subscribers", () => {
  const store = createAnswerStore();
  store.pushDelta("initial text");
  store.pushReasoning("thinking");
  const textComp = computed(() => store.text());
  const finishedComp = computed(() => store.finished());
  const streamingComp = computed(() => store.streaming());
  const errorComp = computed(() => store.error());
  const finishReasonComp = computed(() => store.finishReason());
  const reasonComp = computed(() => store.reasoning());

  expect(textComp()).toBe("initial text");
  expect(finishedComp()).toBe(false);
  expect(streamingComp()).toBe(true);
  expect(errorComp()).toBeUndefined();
  expect(finishReasonComp()).toBeUndefined();
  expect(reasonComp()).toBe("thinking");

  expect(store.reset()).toBe(true);
  // Re-read cached computeds without re-creating them: signal identity preserved.
  expect(textComp()).toBe("");
  expect(finishedComp()).toBe(false);
  expect(streamingComp()).toBe(true);
  expect(reasonComp()).toBe("");

  store.pushDelta("next answer");
  expect(textComp()).toBe("next answer");
  store.fail("E_TEST", "boom");
  expect(errorComp()).toBe("boom");
  expect(finishedComp()).toBe(true);
  expect(finishReasonComp()).toBe("error");

  expect(store.reset()).toBe(true);
  expect(errorComp()).toBeUndefined();
  expect(finishReasonComp()).toBeUndefined();
  expect(finishedComp()).toBe(false);
  store.dispose();
  expect(store.reset()).toBe(false);
});

test("dispose runs cleanups once, clears timers, and tears down schedulers", async () => {
  let attaches = 0;
  let schedulerDisposes = 0;
  let attachedStore: unknown;
  const scheduler: SourceScheduler = {
    attach(store) {
      attaches += 1;
      attachedStore = store;
    },
    dispose() {
      schedulerDisposes += 1;
    },
  };
  const store = createAnswerStore({ sources: scheduler });
  expect(attaches).toBe(1);
  expect(attachedStore).toBe(store);

  let cleaned = 0;
  let throwing = 0;
  let removed = 0;
  store.registerCleanup(() => {
    cleaned += 1;
  });
  store.onDispose(() => {
    throwing += 1;
    throw new Error("cleanup boom");
  });
  const unregister = store.registerCleanup(() => {
    removed += 1;
  });
  unregister();

  let timerFired = false;
  let cancelledFired = false;
  store.scheduleTimeout(() => {
    timerFired = true;
  }, 5);
  const cancel = store.scheduleTimeout(() => {
    cancelledFired = true;
  }, 5);
  cancel();

  store.dispose();
  expect(cleaned).toBe(1);
  expect(throwing).toBe(1);
  expect(removed).toBe(0);
  expect(schedulerDisposes).toBe(1);
  expect(store.isDisposed).toBe(true);

  // Idempotent dispose does not rerun cleanups or schedulers.
  store.dispose();
  expect(cleaned).toBe(1);
  expect(throwing).toBe(1);
  expect(schedulerDisposes).toBe(1);

  // All mutating methods are no-ops after dispose.
  expect(store.set("x", 1)).toBe(false);
  expect(store.get("x")).toBeUndefined();
  expect(store.update("x", () => 1)).toBe(false);
  expect(store.initializeCell("x", 1)).toBe(false);
  expect(store.patch("slot", { a: 1 })).toBe(false);
  expect(store.getData("slot")).toBeUndefined();
  expect(store.pushDelta("late")).toBe(false);
  expect(store.pushReasoning("late")).toBe(false);
  expect(store.ingest({ type: "answer.delta", text: "late" })).toBe(false);
  expect(store.finish("stop")).toBe(false);
  expect(store.reset()).toBe(false);
  const diagnosticCount = store.diagnostics().length;
  expect(store.report(W_UNKNOWN_PROP, "after dispose")).toBe(false);
  expect(store.diagnostics()).toHaveLength(diagnosticCount);
  store.registerCleanup(() => {
    cleaned += 1;
  });
  expect(cleaned).toBe(1);
  store.scheduleTimeout(() => {
    timerFired = true;
  }, 5);

  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  expect(timerFired).toBe(false);
  expect(cancelledFired).toBe(false);
});

test("reset disposes and re-attaches schedulers and runs cleanups", () => {
  let attaches = 0;
  let disposes = 0;
  const scheduler: SourceScheduler = {
    attach() {
      attaches += 1;
    },
    dispose() {
      disposes += 1;
    },
  };
  const store = createAnswerStore({ sources: scheduler });
  expect(attaches).toBe(1);
  let cleanups = 0;
  store.registerCleanup(() => {
    cleanups += 1;
  });
  expect(store.reset()).toBe(true);
  expect(disposes).toBe(1);
  expect(attaches).toBe(2);
  expect(cleanups).toBe(1);
  store.dispose();
  expect(disposes).toBe(2);
});

test("diagnostics cap at maxDiagnostics and merge overflow into W_DIAGNOSTIC_LIMIT", () => {
  const seen: Diagnostic[] = [];
  const store = createAnswerStore({
    maxDiagnostics: 3,
    onDiagnostic: (diagnostic) => seen.push(diagnostic),
  });
  for (let i = 0; i < 6; i++) {
    store.report(W_UNKNOWN_PROP, `prop ${i}`, { attr: `p${i}` });
  }
  const list = store.diagnostics();
  expect(list).toHaveLength(3);
  expect(list[0].message).toBe("prop 0");
  expect(list[1].message).toBe("prop 1");
  expect(list[2].code).toBe(W_DIAGNOSTIC_LIMIT);
  expect(seen.map((d) => d.code)).toContain(W_DIAGNOSTIC_LIMIT);

  // Default cap is 100; repeated distinct diagnostics do not grow memory.
  const big = createAnswerStore();
  for (let i = 0; i < 120; i++) {
    big.report(W_UNKNOWN_PROP, `prop ${i}`, { attr: `p${i}` });
  }
  const bigList = big.diagnostics();
  expect(bigList).toHaveLength(100);
  expect(bigList[99].code).toBe(W_DIAGNOSTIC_LIMIT);

  // A throwing onDiagnostic callback never breaks the store.
  const throwing = createAnswerStore({
    onDiagnostic: () => {
      throw new Error("callback boom");
    },
  });
  expect(throwing.report(W_UNKNOWN_PROP, "still recorded")).toBe(true);
  expect(throwing.diagnostics()).toHaveLength(1);
});
