import { describe, expect, test } from "bun:test";
import {
  FaultDeltaEmitter,
  normalizeFault,
  parseFaultPartial,
  parseFaultQuery,
  sleep,
} from "./fault.ts";

describe("fault parsing and clamping", () => {
  test("clamps chunk, jitter, burst, abortAt, maxTokens and parses abortMode", () => {
    const partial = parseFaultPartial({
      chunk: 0,
      jitter: -100,
      burst: 999999,
      abortAt: -5,
      maxTokens: 0,
      abortMode: "HARD",
    });
    expect(partial).toEqual({
      chunk: 1,
      jitter: 0,
      burst: 1000,
      abortAt: 0,
      maxTokens: 1,
      abortMode: "hard",
    });

    const high = parseFaultPartial({
      chunk: 999999,
      jitter: 999999,
      burst: -3,
      abortAt: 999999999,
      maxTokens: 999999999,
    });
    expect(high.chunk).toBe(10_000);
    expect(high.jitter).toBe(2_000);
    expect(high.burst).toBe(1);
    expect(high.abortAt).toBe(10_000_000);
    expect(high.maxTokens).toBe(200_000);

    expect(parseFaultPartial({ chunk: "abc", jitter: "25" })).toEqual({
      jitter: 25,
    });
    expect(parseFaultPartial(null)).toEqual({});
    expect(parseFaultPartial([1, 2])).toEqual({});
  });

  test("query fault params merge over body fault", () => {
    const body = parseFaultPartial({ chunk: 10, burst: 2, abortMode: "clean" });
    const query = parseFaultQuery(
      new URLSearchParams("chunk=3&abortMode=hard&maxTokens=512&unknown=1"),
    );
    const merged = normalizeFault(body, query);
    expect(merged).toEqual({
      chunk: 3,
      jitter: 0,
      burst: 2,
      abortMode: "hard",
      maxTokens: 512,
    });
  });

  test("defaults: jitter 0, burst 1, abortMode clean", () => {
    expect(normalizeFault()).toEqual({
      jitter: 0,
      burst: 1,
      abortMode: "clean",
    });
  });
});

describe("FaultDeltaEmitter", () => {
  test("chunk + burst preserve exact concatenation", async () => {
    const emitted: string[] = [];
    const emitter = new FaultDeltaEmitter({
      fault: { jitter: 0, burst: 2, chunk: 2, abortMode: "clean" },
      emit: (text) => {
        emitted.push(text);
      },
    });
    await emitter.push("abcde");
    await emitter.push("fgh");
    await emitter.finish();
    // chunk=2: ab,cd,e + fg,h; burst=2 groups two slices per emission.
    expect(emitted).toEqual(["abcd", "efg", "h"]);
    expect(emitted.join("")).toBe("abcdefgh");
    expect(emitter.aborted).toBe(false);
  });

  test("abortAt truncates at exactly M code points and sets abort flags", async () => {
    const emitted: string[] = [];
    const emitter = new FaultDeltaEmitter({
      fault: { jitter: 0, burst: 1, abortAt: 3, abortMode: "hard" },
      emit: (text) => {
        emitted.push(text);
      },
    });
    await emitter.push("😀😀😀😀");
    expect(emitted).toEqual(["😀😀😀"]);
    expect(emitter.aborted).toBe(true);
    expect(emitter.hardAbort).toBe(true);
    expect(emitter.emittedChars).toBe(3);
    await emitter.finish();
    expect(emitted).toEqual(["😀😀😀"]);
  });

  test("sleep resolves promptly and clears its timer on abort", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10);
    const started = performance.now();
    await sleep(500, controller.signal);
    const elapsed = performance.now() - started;
    clearTimeout(timer);
    expect(elapsed).toBeLessThan(200);
  });
});
