import { describe, expect, test } from "bun:test";
import { parseExpression } from "../src/expr/parser.ts";
import { parseFrame, type Frame } from "../src/protocol/frames.ts";
import { measureJsonBytes } from "../src/store/measure.ts";
import type { SourceTagEvent } from "./lib/compiler-pass.ts";
import {
  buildPromptTools,
  canonicalizeArgs,
  DEFAULT_MAX_ARGS_BYTES,
  DEFAULT_MAX_RESULT_BYTES,
  ServerSourceScheduler,
  type SourceSchedulerSummary,
} from "./scheduler.ts";
import type { ToolDef, ToolEntry } from "./tools/types.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class ManualClock {
  t = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now = (): number => this.t;

  setTimer = (fn: () => void, ms: number): number => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  };

  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  advance(ms: number): void {
    this.t += ms;
    this.runDue();
  }

  pending(): number {
    return this.timers.size;
  }

  private runDue(): void {
    while (true) {
      let bestId: number | undefined;
      let bestAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.at <= this.t && timer.at < bestAt) {
          bestAt = timer.at;
          bestId = id;
        }
      }
      if (bestId === undefined) return;
      const due = this.timers.get(bestId);
      this.timers.delete(bestId);
      due?.fn();
    }
  }
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function deferred<T = unknown>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEvent(
  id: string,
  source: string,
  argsSource?: string,
  serverSafe = true,
): SourceTagEvent {
  let argsAst: SourceTagEvent["argsAst"];
  let argsRaw: string | undefined;
  if (argsSource !== undefined) {
    const parsed = parseExpression(argsSource);
    if (!parsed.ok || parsed.ast === undefined) {
      throw new Error(`bad test args: ${argsSource}`);
    }
    argsAst = parsed.ast;
    argsRaw = argsSource;
  }
  return {
    key: id,
    id,
    component: "Stat",
    source,
    ...(argsRaw !== undefined ? { argsRaw } : {}),
    ...(argsAst !== undefined ? { argsAst } : {}),
    serverSafe,
    plan: {
      key: id,
      name: "Stat",
      kind: "leaf",
      attrs: {},
      childrenAllowed: false,
      position: "block",
      diagnostics: [],
    },
  } as SourceTagEvent;
}

function captureSink(): {
  frames: Frame[];
  emit: (frame: Frame) => boolean;
} {
  const frames: Frame[] = [];
  return {
    frames,
    emit: (frame: Frame): boolean => {
      frames.push(frame);
      return true;
    },
  };
}

function expectAllFramesParse(frames: Frame[]): void {
  for (const frame of frames) {
    const parsed = parseFrame(frame);
    expect(parsed.ok).toBe(true);
  }
}

// ---------------------------------------------------------------------------
// Scheduler semantics
// ---------------------------------------------------------------------------

describe("ServerSourceScheduler dedupe and args", () => {
  test("dedupes by (id, source, canonical args) regardless of key order", async () => {
    const calls: unknown[] = [];
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        echo: (args) => {
          calls.push(args);
          return { ok: true };
        },
      },
      emitFrame: emit,
    });
    scheduler.trigger(
      makeEvent("a", "echo", '{ city: "Seattle", unit: "C" }'),
    );
    scheduler.trigger(
      makeEvent("a", "echo", '{ unit: "C", city: "Seattle" }'),
    );
    await flush();
    expect(calls).toEqual([{ city: "Seattle", unit: "C" }]);
    expect(scheduler.getCounters()).toMatchObject({
      triggered: 1,
      deduped: 1,
      completed: 1,
      failed: 0,
    });
    expect(frames.length).toBe(1);

    scheduler.trigger(
      makeEvent("a", "echo", '{ city: "Portland", unit: "C" }'),
    );
    await flush();
    expect(calls.length).toBe(2);
    expect(scheduler.getCounters().triggered).toBe(2);

    // Same args but a different source node id is a distinct trigger.
    scheduler.trigger(
      makeEvent("b", "echo", '{ city: "Seattle", unit: "C" }'),
    );
    await flush();
    expect(calls.length).toBe(3);
    expect(frames.length).toBe(3);
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("evaluates pure args (object/array/pure call) into JSON", async () => {
    const calls: unknown[] = [];
    const scheduler = new ServerSourceScheduler({
      tools: {
        echo: (args) => {
          calls.push(args);
          return args;
        },
      },
    });
    scheduler.trigger(
      makeEvent("p", "echo", '{ names: ["a", "b"], n: round(2.5) }'),
    );
    await flush();
    expect(calls).toEqual([{ names: ["a", "b"], n: 3 }]);
    expect(scheduler.getCounters().completed).toBe(1);
    scheduler.finish();
  });

  test("skips serverSafe=false args without calling the tool", async () => {
    let calls = 0;
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        echo: () => {
          calls += 1;
          return 1;
        },
      },
      emitFrame: emit,
    });
    scheduler.trigger(
      makeEvent("s", "echo", "{ city: state.city }", false),
    );
    scheduler.trigger(makeEvent("d", "echo", "{ city: data.city }", false));
    await flush();
    expect(calls).toBe(0);
    expect(frames).toEqual([]);
    expect(scheduler.getCounters()).toMatchObject({
      skippedUnsafeArgs: 2,
      triggered: 0,
    });
    scheduler.finish();
  });

  test("rejects partially evaluated undefined and oversized args", async () => {
    let calls = 0;
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        echo: () => {
          calls += 1;
          return 1;
        },
      },
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("bad", "echo", "{ n: round() }"));
    const huge = {
      key: "huge",
      id: "huge",
      component: "Stat",
      source: "echo",
      serverSafe: true,
      argsAst: { kind: "literal", value: "x".repeat(70_000) },
      plan: {
        key: "huge",
        name: "Stat",
        kind: "leaf",
        attrs: {},
        childrenAllowed: false,
        position: "block",
        diagnostics: [],
      },
    } as unknown as SourceTagEvent;
    scheduler.trigger(huge);
    await flush();
    expect(calls).toBe(0);
    expect(scheduler.getCounters().skippedUnsafeArgs).toBe(2);
    expect(frames.length).toBe(2);
    for (const frame of frames) {
      expect(frame).toMatchObject({
        type: "answer.patch",
        error: "Invalid source arguments",
      });
    }
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("canonicalizeArgs sorts keys and enforces UTF-8 byte cap", () => {
    const sorted = canonicalizeArgs({ b: 1, a: 2 });
    expect(sorted.ok).toBe(true);
    expect(sorted.json).toBe('{"a":2,"b":1}');
    expect(sorted.value).toEqual({ a: 2, b: 1 });
    expect(canonicalizeArgs(undefined).json).toBe("undefined");
    expect(canonicalizeArgs({ x: Number.NaN }).ok).toBe(false);
    expect(canonicalizeArgs({ fn: () => 1 }).ok).toBe(false);
    expect(canonicalizeArgs({ s: "x".repeat(100) }, 32).ok).toBe(false);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(canonicalizeArgs(cyclic).ok).toBe(false);

    // UTF-16 length undercounts CJK/emoji; byte budgets use real UTF-8 bytes.
    const cjk = "汉".repeat(400_000); // 400,000 UTF-16 units, 1.2 MB UTF-8
    expect(cjk.length).toBeLessThan(1024 * 1024);
    expect(new TextEncoder().encode(cjk).byteLength).toBeGreaterThan(
      1024 * 1024,
    );
    expect(measureJsonBytes(cjk, 1024 * 1024).ok).toBe(false);
    expect(measureJsonBytes(cjk, DEFAULT_MAX_RESULT_BYTES).ok).toBe(false);
    expect(canonicalizeArgs(cjk, DEFAULT_MAX_RESULT_BYTES).ok).toBe(false);

    const exact = "a".repeat(DEFAULT_MAX_RESULT_BYTES - 2);
    expect(canonicalizeArgs(exact, DEFAULT_MAX_RESULT_BYTES).ok).toBe(true);
    expect(
      canonicalizeArgs(exact + "a", DEFAULT_MAX_RESULT_BYTES).ok,
    ).toBe(false);
  });
});

describe("ServerSourceScheduler UTF-8 result and args budgets", () => {
  test("oversized CJK result becomes a small safe error patch (not giant data)", async () => {
    const huge = "汉".repeat(400_000);
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: { big: () => ({ value: huge }) },
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("big", "big"));
    await flush();
    expect(frames).toEqual([
      { type: "answer.patch", key: "big", error: "Source request failed" },
    ]);
    expect(JSON.stringify(frames).length).toBeLessThan(512);
    expect(JSON.stringify(frames)).not.toContain("汉");
    expect(scheduler.getCounters()).toMatchObject({
      failed: 1,
      completed: 0,
    });
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("oversized CJK args are rejected by the UTF-8 byte budget", async () => {
    let calls = 0;
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        echo: () => {
          calls += 1;
          return { ok: true };
        },
      },
      emitFrame: emit,
    });
    const event = makeEvent("cjk", "echo");
    event.argsAst = {
      kind: "object",
      properties: [
        {
          key: "text",
          value: { kind: "literal", value: "汉".repeat(30_000) },
        },
      ],
    } as SourceTagEvent["argsAst"];
    const argsValue = { text: "汉".repeat(30_000) };
    expect(JSON.stringify(argsValue).length).toBeLessThan(
      DEFAULT_MAX_ARGS_BYTES,
    );
    expect(measureJsonBytes(argsValue, DEFAULT_MAX_ARGS_BYTES).ok).toBe(false);
    scheduler.trigger(event);
    await flush();
    expect(calls).toBe(0);
    expect(scheduler.getCounters()).toMatchObject({
      skippedUnsafeArgs: 1,
      triggered: 0,
    });
    expect(frames).toEqual([
      {
        type: "answer.patch",
        key: "cjk",
        error: "Invalid source arguments",
      },
    ]);
    expectAllFramesParse(frames);
    scheduler.finish();
  });
});

describe("ServerSourceScheduler patch order and concurrency", () => {
  test("emits patches in tool completion order", async () => {
    const slow = deferred<{ id: string }>();
    const fast = deferred<{ id: string }>();
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        fetch: (args) => {
          const name = (args as { name: string }).name;
          return name === "A" ? slow.promise : fast.promise;
        },
      },
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("a", "fetch", '{ name: "A" }'));
    scheduler.trigger(makeEvent("b", "fetch", '{ name: "B" }'));
    await flush();
    fast.resolve({ id: "b" });
    await flush();
    expect(frames.length).toBe(1);
    expect(frames[0]).toMatchObject({ type: "answer.patch", key: "b" });
    slow.resolve({ id: "a" });
    await flush();
    expect(frames.map((frame) => (frame as any).key)).toEqual(["b", "a"]);
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("never exceeds maxConcurrency and drains FIFO queue", async () => {
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const waiters: Array<() => void> = [];
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        work: (args) => {
          calls += 1;
          active += 1;
          maxActive = Math.max(maxActive, active);
          return new Promise((resolve) => {
            waiters.push(() => {
              active -= 1;
              resolve({ i: (args as { i: number }).i });
            });
          });
        },
      },
      maxConcurrency: 2,
      emitFrame: emit,
    });
    for (let i = 0; i < 6; i++) {
      scheduler.trigger(makeEvent(`n${i}`, "work", `{ i: ${i} }`));
    }
    await flush();
    expect(calls).toBe(2);
    expect(scheduler.getCounters()).toMatchObject({ active: 2, queued: 4 });
    expect(maxActive).toBe(2);

    while (waiters.length > 0) {
      const next = waiters.shift();
      next?.();
      await flush();
      expect(active).toBeLessThanOrEqual(2);
      expect(scheduler.getCounters().active).toBeLessThanOrEqual(2);
    }
    await flush();
    expect(calls).toBe(6);
    expect(maxActive).toBe(2);
    expect(frames.length).toBe(6);
    expect(frames.map((frame) => (frame as any).key)).toEqual([
      "n0",
      "n1",
      "n2",
      "n3",
      "n4",
      "n5",
    ]);
    expect(scheduler.getCounters()).toMatchObject({
      completed: 6,
      active: 0,
      queued: 0,
    });
    expectAllFramesParse(frames);
    scheduler.finish();
  });
});

describe("ServerSourceScheduler timeout and cancellation", () => {
  test("manual clock timeout aborts signal, emits one error patch, ignores late result", async () => {
    const clock = new ManualClock();
    let signalAborted = false;
    let lateResolve: ((value: unknown) => void) | undefined;
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        slow: (_args, ctx) => {
          ctx.signal.addEventListener("abort", () => {
            signalAborted = true;
          });
          return new Promise((resolve) => {
            lateResolve = resolve;
          });
        },
      },
      timeoutMs: 100,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("slow1", "slow"));
    await flush();
    clock.advance(99);
    await flush();
    expect(frames.length).toBe(0);
    expect(signalAborted).toBe(false);

    clock.advance(1);
    await flush();
    expect(signalAborted).toBe(true);
    expect(frames).toEqual([
      {
        type: "answer.patch",
        key: "slow1",
        error: "Source request timed out",
      },
    ]);
    const record = scheduler.getRecords().find((r) => r.id === "slow1");
    expect(record).toMatchObject({
      id: "slow1",
      source: "slow",
      startT: 0,
      patchT: 100,
      active: false,
      status: "timedOut",
    });
    expect(scheduler.getCounters()).toMatchObject({
      timedOut: 1,
      failed: 1,
      completed: 0,
      active: 0,
    });
    expect(clock.pending()).toBe(0);

    lateResolve?.({ late: true });
    await flush();
    expect(frames.length).toBe(1);
    expect(scheduler.getCounters().completed).toBe(0);
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("tool timeoutMs overrides scheduler default", async () => {
    const clock = new ManualClock();
    const { frames, emit } = captureSink();
    const tool: ToolDef = {
      timeoutMs: 25,
      run: () => new Promise(() => {}),
    };
    const scheduler = new ServerSourceScheduler({
      tools: { fastTimeout: tool },
      timeoutMs: 5000,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("t", "fastTimeout"));
    await flush();
    clock.advance(25);
    await flush();
    expect(frames).toEqual([
      {
        type: "answer.patch",
        key: "t",
        error: "Source request timed out",
      },
    ]);
    expect(scheduler.getCounters().timedOut).toBe(1);
    scheduler.finish();
  });

  test("finish() is idempotent, cancels in-flight work, suppresses late results", async () => {
    let signalAborted = false;
    let lateResolve: ((value: unknown) => void) | undefined;
    const summaries: SourceSchedulerSummary[] = [];
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        slow: (_args, ctx) => {
          ctx.signal.addEventListener("abort", () => {
            signalAborted = true;
          });
          return new Promise((resolve) => {
            lateResolve = resolve;
          });
        },
      },
      emitFrame: emit,
      onSummary: (summary) => summaries.push(summary),
    });
    scheduler.trigger(makeEvent("late", "slow"));
    await flush();
    scheduler.finish();
    scheduler.finish();
    expect(signalAborted).toBe(true);
    expect(scheduler.state).toBe("finished");
    expect(summaries.length).toBe(1);
    expect(summaries[0].state).toBe("finished");
    expect(summaries[0].counters.cancelled).toBe(1);

    lateResolve?.({ ignored: true });
    await flush();
    expect(frames).toEqual([]);
    expect(scheduler.getCounters()).toMatchObject({
      completed: 0,
      failed: 0,
      cancelled: 1,
      active: 0,
    });
    // Triggers after finish are ignored.
    scheduler.trigger(makeEvent("after", "slow"));
    await flush();
    expect(scheduler.getCounters().triggered).toBe(1);
  });

  test("abort()/dispose() and external AbortSignal cancel without error patches", async () => {
    let abortedA = false;
    let lateA: ((value: unknown) => void) | undefined;
    const summaries: SourceSchedulerSummary[] = [];
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        slow: (_args, ctx) => {
          ctx.signal.addEventListener("abort", () => {
            abortedA = true;
          });
          return new Promise((resolve) => {
            lateA = resolve;
          });
        },
      },
      emitFrame: emit,
      onSummary: (summary) => summaries.push(summary),
    });
    scheduler.trigger(makeEvent("x", "slow"));
    await flush();
    scheduler.dispose();
    scheduler.abort("again");
    expect(abortedA).toBe(true);
    expect(scheduler.state).toBe("aborted");
    expect(summaries.length).toBe(1);
    expect(summaries[0]).toMatchObject({
      state: "aborted",
      reason: "dispose",
    });
    lateA?.({ ignored: true });
    await flush();
    expect(frames).toEqual([]);
    expect(scheduler.getCounters().cancelled).toBe(1);

    // External disconnect signal.
    let abortedB = false;
    let lateB: ((value: unknown) => void) | undefined;
    const disconnect = new AbortController();
    const framesB: Frame[] = [];
    const schedulerB = new ServerSourceScheduler({
      tools: {
        slow: (_args, ctx) => {
          ctx.signal.addEventListener("abort", () => {
            abortedB = true;
          });
          return new Promise((resolve) => {
            lateB = resolve;
          });
        },
      },
      emitFrame: (frame) => {
        framesB.push(frame);
        return true;
      },
    });
    schedulerB.trigger(makeEvent("y", "slow"), {
      signal: disconnect.signal,
    });
    await flush();
    disconnect.abort();
    await flush();
    expect(abortedB).toBe(true);
    expect(schedulerB.state).toBe("aborted");
    lateB?.({ ignored: true });
    await flush();
    expect(framesB).toEqual([]);
    expect(schedulerB.getCounters().cancelled).toBe(1);
  });
});

describe("ServerSourceScheduler sanitized errors and unknown tools", () => {
  test("tool errors are sanitized to fixed allowlisted messages", async () => {
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        leaky: () => {
          throw new Error(
            "boom sk-secret-123 https://api.example.com/v1?key=abc at stack",
          );
        },
        known: () => {
          throw new Error("City not found");
        },
      },
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("leak", "leaky"));
    scheduler.trigger(makeEvent("known", "known"));
    await flush();
    expect(frames).toEqual([
      {
        type: "answer.patch",
        key: "leak",
        error: "Source request failed",
      },
      {
        type: "answer.patch",
        key: "known",
        error: "City not found",
      },
    ]);
    const serialized = JSON.stringify(frames);
    expect(serialized).not.toContain("sk-secret-123");
    expect(serialized).not.toContain("boom");
    expect(serialized).not.toContain("api.example.com");
    expect(serialized).not.toContain("stack");
    expect(scheduler.getCounters()).toMatchObject({
      failed: 2,
      completed: 0,
    });
    for (const record of scheduler.getRecords()) {
      expect(record.active).toBe(false);
      expect(typeof record.startT).toBe("number");
      expect(typeof record.patchT).toBe("number");
    }
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("unregistered source tool is skipped silently without patching client slot", async () => {
    let calls = 0;
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: {
        registered: () => {
          calls += 1;
          return { ok: true };
        },
      },
      emitFrame: emit,
    });
    // Simulates client store data-slot cache; an error patch would mark the
    // slot server-managed and block client fallback.
    const clientSlots = new Map<string, unknown>();
    scheduler.trigger(makeEvent("u", "missing.tool"));
    await flush();
    for (const frame of frames) {
      if (frame.type === "answer.patch") {
        clientSlots.set(
          frame.key,
          frame.data !== undefined ? frame.data : { error: frame.error },
        );
      }
    }
    expect(calls).toBe(0);
    expect(frames).toEqual([]);
    expect(clientSlots.get("u")).toBeUndefined();
    expect(scheduler.getRecords()).toEqual([]);
    expect(scheduler.getCounters()).toMatchObject({
      triggered: 0,
      skippedUnknownTool: 1,
      failed: 0,
      completed: 0,
    });
    // Registered tools still work and patch.
    scheduler.trigger(makeEvent("r", "registered"));
    await flush();
    expect(calls).toBe(1);
    expect(frames).toEqual([
      { type: "answer.patch", key: "r", data: { ok: true } },
    ]);
    expect(scheduler.getCounters()).toMatchObject({
      triggered: 1,
      completed: 1,
    });
    expectAllFramesParse(frames);
    scheduler.finish();
  });

  test("late resolution after timeout does not emit a second patch", async () => {
    const clock = new ManualClock();
    const pending = deferred<{ value: number }>();
    const { frames, emit } = captureSink();
    const scheduler = new ServerSourceScheduler({
      tools: { slow: () => pending.promise },
      timeoutMs: 10,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      emitFrame: emit,
    });
    scheduler.trigger(makeEvent("p", "slow"));
    await flush();
    clock.advance(10);
    await flush();
    expect(frames.length).toBe(1);
    pending.resolve({ value: 1 });
    await flush();
    expect(frames.length).toBe(1);
    scheduler.finish();
  });

  test("buildPromptTools returns sorted prompt specs", () => {
    const tools: Record<string, ToolEntry> = {
      "z.tool": () => 1,
      "a.tool": {
        description: "  Alpha\n tool  ",
        args: { city: "string" },
        run: () => 1,
      },
    };
    expect(buildPromptTools(tools)).toEqual([
      {
        name: "a.tool",
        description: "Alpha tool",
        args: { city: "string" },
      },
      { name: "z.tool" },
    ]);
  });
});
