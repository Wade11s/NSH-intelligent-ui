import { expect, open, test } from "nsh/test";
import {
  ClientSourceScheduler,
  createAnswerStore,
} from "nsh-intelligent-ui";

async function tick(ms = 25): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("L2 standalone IntelligentAnswer with tools fetches client source once and patches slot", async () => {
  const app = await open("./source-client-basic.tsx");
  await app.waitFor("text:21");
  await app.waitFor("text:CALLS:1");
  await tick(80);
  expect(app.texts()).toContain("CALLS:1");
});

test("L2 standalone IntelligentAnswer reports W_UNKNOWN_TOOL and error slot for unregistered source tool", async () => {
  const app = await open("./source-client-missing.tsx");
  await app.waitUntil(() =>
    app.texts().some((t) => t.startsWith("SLOT:{") && t.includes('"error"'))
  );
  await app.waitFor("text:UNKNOWN_DIAGS:1");
  await tick(80);
  expect(app.texts()).toContain("UNKNOWN_DIAGS:1");
});

test("L2 state-dependent source args abort previous request, discard stale/late results and reset cleanly", async () => {
  const app = await open("./source-client-abort.tsx");
  await app.waitFor("text:CALLS:1");
  await app.waitFor("text:ABORT_EVENTS:0");

  await app.press("label:SetCityB");
  await app.waitFor("text:CALLS:2");
  await app.waitFor("text:ABORT_EVENTS:1");

  await app.press("label:Resolve0");
  await tick(40);
  expect(app.texts().join("|")).not.toContain("STALE_FROM_0");

  await app.press("label:Resolve1");
  await app.waitFor("text:FRESH_FROM_1");

  // New pending call on state change C (previous call already resolved -> not aborted).
  await app.press("label:SetCityC");
  await app.waitFor("text:CALLS:3");
  expect(app.texts()).toContain("ABORT_EVENTS:1");
  // store.reset() aborts the pending pre-reset call (abort events becomes 2).
  await app.press("label:ResetStore");
  await app.waitFor("text:ABORT_EVENTS:2");
  // Resolve only the pre-reset resolver late -> must never write into reset store.
  await app.press("label:ResolvePreReset");
  await tick(40);
  expect(app.texts().join("|")).not.toContain("STALE_AFTER_RESET");
  expect(app.texts()).toContain("SLOT_CITY:none");
});

test("L1 client source reset aborts pending fetches and discards late resolutions", async () => {
  let calls = 0;
  const signals: AbortSignal[] = [];
  let resolveLast: (v: unknown) => void = () => {};
  const scheduler = new ClientSourceScheduler({
    tools: {
      slowTool: (_args, opts) => {
        calls += 1;
        if (opts.signal) signals.push(opts.signal);
        return new Promise((resolve) => {
          resolveLast = resolve;
        });
      },
    },
  });
  const store = createAnswerStore({ sources: scheduler });
  store.pushDelta('<Stat id="s1" source="slowTool" />');
  expect(calls).toBe(1);
  expect(scheduler.inFlightCount()).toBe(1);
  expect(signals[0].aborted).toBe(false);

  expect(store.reset()).toBe(true);
  expect(signals[0].aborted).toBe(true);
  expect(scheduler.inFlightCount()).toBe(0);
  expect(scheduler.liveEffectCount()).toBe(1); // re-attached effect for new generation

  resolveLast({ late: true });
  await tick(20);
  expect(store.getData("s1")).toBeUndefined();

  store.pushDelta('<Stat id="s1" source="slowTool" />');
  expect(calls).toBe(2);
  expect(scheduler.inFlightCount()).toBe(1);
  store.dispose();
  expect(scheduler.liveEffectCount()).toBe(0);
  expect(signals[1].aborted).toBe(true);
});

test("L1 server patch coordination: never duplicates server-patched ids or overwrites server data with late client result", async () => {
  let calls = 0;
  let resolveClient: (v: unknown) => void = () => {};
  let signalsAborted = false;
  const scheduler = new ClientSourceScheduler({
    tools: {
      weather: (_args, opts) => {
        calls += 1;
        opts.signal?.addEventListener("abort", () => {
          signalsAborted = true;
        });
        return new Promise((resolve) => {
          resolveClient = resolve;
        });
      },
    },
  });
  const store = createAnswerStore({ sources: scheduler });

  // Case 1: server patch arrives before client sees source tag.
  store.ingest({ type: "answer.patch", key: "w1", data: { city: "SERVER_PRE" } });
  expect(store.isServerPatched("w1")).toBe(true);
  store.pushDelta('<Stat id="w1" source="weather" />\n<Stat id="w2" source="weather" />');
  expect(store.getData("w1")).toEqual({ city: "SERVER_PRE" });
  expect(calls).toBe(1); // only w2 (unpatched id) fetched

  // Case 2: server patch arrives for w2 while client fetch is in flight -> late client result discarded.
  expect(scheduler.inFlightCount()).toBe(1);
  store.ingest({ type: "answer.patch", key: "w2", data: { city: "SERVER_WINS" } });
  resolveClient({ city: "LATE_CLIENT" });
  await tick(20);
  expect(store.getData("w2")).toEqual({ city: "SERVER_WINS" });
  expect(scheduler.inFlightCount()).toBe(0);
  expect(signalsAborted).toBe(true);

  // reset clears serverPatched tracking so a new answer can fetch cleanly.
  expect(store.reset()).toBe(true);
  expect(store.isServerPatched("w1")).toBe(false);
  store.dispose();
});

test("L1 scheduler lifecycle dedupes instances and node removal aborts in-flight tools", async () => {
  let attaches = 0;
  let disposes = 0;
  let captured: AbortSignal | undefined;
  const sched = {
    attach() { attaches += 1; },
    dispose() { disposes += 1; },
  };
  const store = createAnswerStore({ sources: [sched], sourceScheduler: sched });
  expect(attaches).toBe(1);
  store.dispose();
  expect(disposes).toBe(1);

  const runtime = new ClientSourceScheduler({
    tools: {
      t: (_a, o) => {
        captured = o.signal;
        return new Promise(() => {});
      },
    },
  });
  const s2 = createAnswerStore({ sources: runtime });
  // Plan-driven node removal aborts in-flight requests immediately.
  const { lexStream } = await import("nsh-intelligent-ui");
  const snap1 = lexStream('<Stat id="rem" source="t" />', { streaming: false });
  runtime.syncPlans(snap1.plans);
  expect(captured?.aborted).toBe(false);
  expect(runtime.inFlightCount()).toBe(1);
  runtime.syncPlans(lexStream("plain text without source tag", { streaming: false }).plans);
  expect(captured?.aborted).toBe(true);
  expect(runtime.inFlightCount()).toBe(0);
  s2.dispose();
});

test("L1 null schedulers ignored, prototype tool names never invoked, rejected patch not server-managed", async () => {
  const storeNull = createAnswerStore({
    sources: [null, undefined] as never,
    sourceScheduler: null as never,
  });
  expect(storeNull.hasSourceSchedulers()).toBe(false);
  storeNull.dispose();

  const sched = new ClientSourceScheduler({ tools: {} });
  const s = createAnswerStore({ sources: sched });
  s.pushDelta('<Stat id="p1" source="toString" />\n<Stat id="p2" source="constructor" />');
  const slot1 = s.getData("p1") as { error?: unknown } | undefined;
  const slot2 = s.getData("p2") as { error?: unknown } | undefined;
  expect(typeof slot1?.error).toBe("string");
  expect(typeof slot2?.error).toBe("string");
  expect(s.diagnostics().filter((d) => d.code === "W_UNKNOWN_TOOL")).toHaveLength(2);
  s.dispose();

  // Rejected server answer.patch (oversize data slot) must NOT mark id server-managed.
  let weatherCalls = 0;
  const sched2 = new ClientSourceScheduler({
    tools: {
      weather: () => {
        weatherCalls += 1;
        return { ok: true };
      },
    },
  });
  const s2 = createAnswerStore({ maxDataSlotBytes: 64, sources: sched2 });
  s2.ingest({ type: "answer.patch", key: "x", data: "a".repeat(500) });
  expect(s2.hasData("x")).toBe(false);
  expect(s2.isServerPatched("x")).toBe(false);
  s2.pushDelta('<Stat id="x" source="weather" />');
  expect(weatherCalls).toBe(1);
  await tick(20);
  expect(s2.getData("x")).toEqual({ ok: true });
  expect(s2.isServerPatched("x")).toBe(false);
  s2.dispose();
});

test("L2 lab gateway mode fetches state-dependent source args on client without duplicating server-safe static args", async () => {
  const app = await open("./source-gateway-state-args.tsx", { width: 1280, height: 840 });
  await app.waitFor("text:Intelligent UI Lab");
  await app.type("label:Prompt", "Test gateway hybrid source");
  await app.press("label:Send");
  await app.waitFor("text:18"); // Seattle sample temperature fetched by client weather.sample
  await tick(150);
  const texts = app.texts();
  expect(texts).not.toContain("-999");
  expect(texts).not.toContain("21"); // Portland static server-safe source left to server (no server patch sent)
  expect(texts).toContain("-888");
  expect(texts).not.toContain("W_UNKNOWN_TOOL");
});
