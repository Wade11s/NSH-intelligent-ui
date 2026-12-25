import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clampReplaySpeed,
  createTraceId,
  isValidTraceId,
  listTraceSummaries,
  readTrace,
  safeTraceJson,
  TraceWriter,
} from "./trace.ts";

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "iui-trace-test-"));
}

describe("safeTraceJson", () => {
  test("serializes hostile values cleanly without throwing", () => {
    const circular: Record<string, unknown> = { type: "trace.diagnostics" };
    circular.self = circular;
    const throwingGetter = {};
    Object.defineProperty(throwingGetter, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });
    const value = {
      type: "trace.diagnostics",
      circular,
      big: BigInt("12345678901234567890"),
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      missing: undefined,
      fn: () => 1,
      sym: Symbol("s"),
      date: new Date(0),
      map: new Map([[1, 2]]),
      arr: [1, undefined, Number.NaN],
      getter: throwingGetter,
    };
    const json = safeTraceJson(value);
    const parsed = JSON.parse(json);
    expect(parsed.circular.self).toBe("[Circular]");
    expect(parsed.big).toBe("12345678901234567890");
    expect(parsed.nan).toBeNull();
    expect(parsed.inf).toBeNull();
    expect(parsed.missing).toBeUndefined();
    expect(parsed.fn).toBeUndefined();
    expect(parsed.sym).toBeUndefined();
    expect(parsed.date).toBe("1970-01-01T00:00:00.000Z");
    expect(parsed.map).toBe("[Map]");
    expect(parsed.arr).toEqual([1, null, null]);
    expect(parsed.getter.boom).toBe("[Unserializable]");
    expect(json.includes("\n")).toBe(false);
  });

  test("never throws on a hostile Proxy", () => {
    const proxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys exploded");
        },
      },
    );
    expect(() => safeTraceJson(proxy)).not.toThrow();
    expect(JSON.parse(safeTraceJson(proxy))).toBe("[Unserializable]");
  });
});

describe("trace ids and replay speed", () => {
  test("trace ids are safe and unique", () => {
    const a = createTraceId();
    const b = createTraceId();
    expect(a).not.toBe(b);
    expect(isValidTraceId(a)).toBe(true);
    expect(isValidTraceId("abc_DEF-123")).toBe(true);
    for (const bad of ["", "a.b", "../x", "a/b", "a b", "a%2Fb"]) {
      expect(isValidTraceId(bad)).toBe(false);
    }
  });

  test("clampReplaySpeed defaults to 1 and clamps 0.1..20", () => {
    expect(clampReplaySpeed(undefined)).toBe(1);
    expect(clampReplaySpeed(null)).toBe(1);
    expect(clampReplaySpeed("")).toBe(1);
    expect(clampReplaySpeed("abc")).toBe(1);
    expect(clampReplaySpeed("2")).toBe(2);
    expect(clampReplaySpeed(0)).toBe(0.1);
    expect(clampReplaySpeed(-5)).toBe(0.1);
    expect(clampReplaySpeed(1000)).toBe(20);
  });
});

describe("TraceWriter and readTrace", () => {
  test("writes header + records, reads back diagnostics/stats, ignores malformed lines", () => {
    const dir = tempDir();
    try {
      const id = "trace_abc-1";
      const writer = new TraceWriter(dir, id, {
        type: "trace.header",
        version: 1,
        prompt: "Hello\nworld",
        model: "test-model",
        mode: "live",
        id,
      });
      writer.start();
      writer.append({ t: 0, type: "answer.meta", protocol: "iui/1", model: "test-model", id });
      writer.append({ t: 12, type: "answer.delta", text: "Hi" });
      writer.append({ t: 20, type: "answer.done", finishReason: "stop" });
      writer.append({
        t: 21,
        type: "trace.diagnostics",
        diagnostics: [
          { code: "W_UNKNOWN_COMPONENT", severity: "warning", message: "x" },
        ],
        stats: { valid: true, chars: 2 },
      });
      // Append hostile + malformed lines directly.
      const file = path.join(dir, `${id}.jsonl`);
      const existing = readFileSync(file, "utf8");
      const circular: any = { type: "trace.diagnostics" };
      circular.self = circular;
      writeFileSync(
        file,
        `${existing}not-json\n${safeTraceJson(circular)}\n`,
      );

      const result = readTrace(dir, id);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.header?.prompt).toBe("Hello\nworld");
      expect(result.frames.map((f) => f.type)).toEqual([
        "answer.meta",
        "answer.delta",
        "answer.done",
      ]);
      expect(result.stats).toEqual({ valid: true, chars: 2 });
      expect(result.diagnostics.length).toBe(1);

      const summaries = listTraceSummaries(dir);
      expect(summaries.length).toBe(1);
      expect(summaries[0].id).toBe(id);
      expect(summaries[0].model).toBe("test-model");
      expect(summaries[0].promptPreview).toBe("Hello\nworld");
      expect(summaries[0].diagnosticCounts).toEqual({
        error: 0,
        warning: 1,
        info: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("invalid/missing ids return 400/404 and traversal is rejected", () => {
    const dir = tempDir();
    try {
      mkdirSync(path.join(dir, "traces"), { recursive: true });
      const outside = path.join(dir, "secret.jsonl");
      writeFileSync(outside, "{}");
      const invalid = readTrace(dir, "../secret");
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) expect(invalid.status).toBe(400);
      const dot = readTrace(dir, "bad.id");
      expect(dot.ok).toBe(false);
      if (!dot.ok) expect(dot.status).toBe(400);
      const missing = readTrace(dir, "missing_id");
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.status).toBe(404);
      expect(listTraceSummaries(path.join(dir, "no-such-dir"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
