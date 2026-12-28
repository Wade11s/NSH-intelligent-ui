import { computed } from "nsh";
import { expect, test } from "nsh/test";
import {
  createAnswerStore,
  E_ANSWER_TOO_LARGE,
  E_FRAME_INVALID,
  encodeFrame,
  parseFrame,
  readAnswerFrames,
  SseDecoder,
  W_DIAGNOSTIC_LIMIT,
  type Diagnostic,
  type Frame,
  type SseChunk,
} from "nsh-intelligent-ui";

const encoder = new TextEncoder();

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

function sseEvent(frame: Frame, eol = "\n"): string {
  return `data: ${encodeFrame(frame)}${eol}${eol}`;
}

function decodeChunks(chunks: Array<SseChunk>): {
  frames: Frame[];
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const decoder = new SseDecoder({
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  const frames: Frame[] = [];
  for (const chunk of chunks) {
    frames.push(...decoder.push(chunk));
  }
  frames.push(...decoder.flush());
  return { frames, diagnostics };
}

test("encodeFrame/parseFrame round-trip all protocol frame types", () => {
  const frames: Frame[] = [
    {
      type: "answer.meta",
      protocol: "iui/1",
      id: "answer-1",
      model: "local-model",
      tools: ["weather", "image.search"],
    },
    { type: "answer.delta", text: "Hello 你好 🌍" },
    { type: "reasoning.delta", text: "thinking step 1\nstep 2" },
    { type: "answer.patch", key: "weather", data: { temp: 20, city: "北京" } },
    { type: "answer.patch", key: "weather", error: "tool failed" },
    {
      type: "answer.done",
      finishReason: "length",
      usage: { inputTokens: 12, outputTokens: 7 },
    },
    { type: "answer.error", code: "E_NET", message: "network down" },
  ];

  for (const frame of frames) {
    const encoded = encodeFrame(frame);
    expect(typeof encoded).toBe("string");
    const parsed = parseFrame(encoded);
    expect(parsed.ok).toBe(true);
    expect(parsed.frame).toEqual(frame);
    expect(parsed.diagnostics).toHaveLength(0);

    const fromObject = parseFrame(frame);
    expect(fromObject.ok).toBe(true);
    expect(fromObject.frame).toEqual(frame);
    expect(fromObject.diagnostics).toHaveLength(0);
  }

  // Optional fields are omitted when absent.
  const minimalDone = parseFrame({ type: "answer.done", finishReason: "stop" });
  expect(minimalDone.ok).toBe(true);
  expect(minimalDone.frame).toEqual({ type: "answer.done", finishReason: "stop" });
  const minimalMeta = parseFrame({ type: "answer.meta", protocol: "iui/1" });
  expect(minimalMeta.ok).toBe(true);
  expect(minimalMeta.frame).toEqual({ type: "answer.meta", protocol: "iui/1" });
});

test("parseFrame rejects malformed frames with E_FRAME_INVALID errors without throwing", () => {
  const invalidInputs: unknown[] = [
    "",
    "{",
    "not json",
    "null",
    "[]",
    null,
    undefined,
    42,
    [],
    {},
    { type: 123 },
    { type: "answer.meta" },
    { type: "answer.meta", protocol: 5 },
    { type: "answer.meta", protocol: "iui/1", id: 5 },
    { type: "answer.meta", protocol: "iui/1", model: 5 },
    { type: "answer.delta", text: 1 },
    { type: "answer.delta" },
    { type: "reasoning.delta", text: null },
    { type: "reasoning.delta" },
    { type: "answer.patch", key: "bad key", data: 1 },
    { type: "answer.patch", key: "ok" },
    { type: "answer.patch", key: "ok", error: 5 },
    { type: "answer.patch", key: 7, data: 1 },
    { type: "answer.done", finishReason: "weird" },
    { type: "answer.done", finishReason: "stop", usage: { inputTokens: "x" } },
    { type: "answer.done", finishReason: "stop", usage: { outputTokens: -1 } },
    { type: "answer.done", finishReason: "stop", usage: [] },
    { type: "answer.error", code: "E_NET", message: 5 },
    { type: "answer.error", code: 1, message: "x" },
    { type: "answer.error" },
  ];

  for (const input of invalidInputs) {
    const result = parseFrame(input);
    expect(result.ok).toBe(false);
    expect(result.frame).toBeUndefined();
    expect(result.diagnostic?.code).toBe(E_FRAME_INVALID);
    expect(result.diagnostic?.severity).toBe("error");
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics.every((d) => d.code === E_FRAME_INVALID)).toBe(true);
  }
});

test("parseFrame ignores unknown fields/types with info diagnostics and checks protocol major", () => {
  const unknownType = parseFrame({ type: "future.frame", text: "x" });
  expect(unknownType.ok).toBe(false);
  expect(unknownType.frame).toBeUndefined();
  expect(unknownType.diagnostic?.code).toBe(E_FRAME_INVALID);
  expect(unknownType.diagnostic?.severity).toBe("info");
  expect(unknownType.diagnostics).toHaveLength(1);

  const unknownFields = parseFrame({
    type: "answer.delta",
    text: "ok",
    extra: { nested: true },
    another: 1,
  });
  expect(unknownFields.ok).toBe(true);
  expect(unknownFields.frame).toEqual({ type: "answer.delta", text: "ok" });
  expect(unknownFields.diagnostic?.code).toBe(E_FRAME_INVALID);
  expect(unknownFields.diagnostic?.severity).toBe("info");
  expect(unknownFields.diagnostics).toHaveLength(1);
  expect((unknownFields.frame as unknown as Record<string, unknown>).extra).toBeUndefined();

  // Major version match (including minor versions) produces no diagnostic.
  expect(parseFrame({ type: "answer.meta", protocol: "iui/1" }).diagnostics).toHaveLength(0);
  expect(parseFrame({ type: "answer.meta", protocol: "iui/1.4" }).diagnostics).toHaveLength(0);

  // Major mismatch is best-effort accepted with an info diagnostic.
  const mismatch = parseFrame({
    type: "answer.meta",
    protocol: "iui/2",
    id: "a1",
  });
  expect(mismatch.ok).toBe(true);
  expect(mismatch.frame).toEqual({
    type: "answer.meta",
    protocol: "iui/2",
    id: "a1",
  });
  expect(mismatch.diagnostic?.code).toBe(E_FRAME_INVALID);
  expect(mismatch.diagnostic?.severity).toBe("info");

  const nonIui = parseFrame({ type: "answer.meta", protocol: "other/1" });
  expect(nonIui.ok).toBe(true);
  expect(nonIui.diagnostic?.severity).toBe("info");

  // Untrusted long strings are bounded in diagnostics.
  const huge = "x".repeat(50_000);
  const hugeType = parseFrame({ type: huge });
  expect(hugeType.ok).toBe(false);
  expect(hugeType.diagnostic?.severity).toBe("info");
  expect(hugeType.diagnostic?.message.length).toBeLessThanOrEqual(100);
  expect(JSON.stringify(hugeType.diagnostic?.detail ?? "").length).toBeLessThanOrEqual(200);
});

test("SseDecoder decodes arbitrary byte splits (UTF-8 CJK/emoji), CRLF, comments and coalesced events", () => {
  const meta: Frame = {
    type: "answer.meta",
    protocol: "iui/1",
    id: "a1",
    model: "model-你好",
  };
  const delta1: Frame = { type: "answer.delta", text: "你好，世界 🌍🚀" };
  const reasoning: Frame = { type: "reasoning.delta", text: "思考中 🤔" };
  const patch: Frame = {
    type: "answer.patch",
    key: "weather",
    data: { temp: 20, city: "北京" },
  };
  const delta2: Frame = { type: "answer.delta", text: "multi\nline" };
  const done: Frame = {
    type: "answer.done",
    finishReason: "stop",
    usage: { inputTokens: 5, outputTokens: 9 },
  };

  const lines: string[] = [];
  // Comment keep-alive plus tolerated event/id/retry fields.
  lines.push(": keep-alive");
  lines.push("");
  lines.push("event: answer");
  lines.push("id: 1");
  lines.push("retry: 250");
  lines.push(`data: ${encodeFrame(meta)}`);
  lines.push("");
  lines.push(`data: ${encodeFrame(delta1)}`);
  lines.push("");
  // Coalesced events: reasoning and a patch whose JSON spans two data lines.
  lines.push(`data: ${encodeFrame(reasoning)}`);
  lines.push("");
  lines.push('data: {"type":"answer.patch","key":"weather",');
  lines.push('data: "data":{"temp":20,"city":"北京"}}');
  lines.push("");
  lines.push(": ping");
  lines.push(`data: ${encodeFrame(delta2)}`);
  lines.push("");
  lines.push(`data: ${encodeFrame(done)}`);
  lines.push("");

  const sse = lines.join("\r\n") + "\r\n\r\n";
  const bytes = bytesOf(sse);
  const expected: Frame[] = [meta, delta1, reasoning, patch, delta2, done];

  // Every possible two-chunk byte split, including inside multibyte UTF-8
  // sequences and between CR and LF.
  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new SseDecoder();
    const frames: Frame[] = [];
    frames.push(...decoder.push(bytes.slice(0, split)));
    frames.push(...decoder.push(bytes.slice(split)));
    frames.push(...decoder.flush());
    expect(frames).toEqual(expected);
    expect(decoder.diagnostics()).toHaveLength(0);
  }

  // One-byte chunks exercise every decoder boundary in sequence.
  {
    const decoder = new SseDecoder();
    const frames: Frame[] = [];
    for (let i = 0; i < bytes.length; i++) {
      frames.push(...decoder.push(bytes.slice(i, i + 1)));
    }
    frames.push(...decoder.flush());
    expect(frames).toEqual(expected);
    expect(decoder.diagnostics()).toHaveLength(0);
  }

  // String chunks split across a CRLF and with empty/comment-only chunks.
  {
    const decoder = new SseDecoder();
    const frames: Frame[] = [];
    frames.push(...decoder.push(""));
    frames.push(...decoder.push(": comment-only\r"));
    frames.push(...decoder.push("\n\r\n"));
    frames.push(...decoder.push(sse.slice(0, 1)));
    frames.push(...decoder.push(sse.slice(1)));
    frames.push(...decoder.flush());
    expect(frames).toEqual(expected);
    expect(decoder.diagnostics()).toHaveLength(0);
  }
});

test("parseFrame and store.ingest never throw on accessor or Proxy frames", () => {
  const throwingType: Record<string, unknown> = {};
  Object.defineProperty(throwingType, "type", {
    enumerable: true,
    get() {
      throw new Error("type boom");
    },
  });
  const throwingText: Record<string, unknown> = { type: "answer.delta" };
  Object.defineProperty(throwingText, "text", {
    enumerable: true,
    get() {
      throw new Error("text boom");
    },
  });
  const throwingUsage: Record<string, unknown> = {
    type: "answer.done",
    finishReason: "stop",
  };
  Object.defineProperty(throwingUsage, "usage", {
    enumerable: true,
    get() {
      throw new Error("usage boom");
    },
  });
  const throwingKeys = new Proxy<Record<string, unknown>>(
    { type: "answer.delta", text: "ok" },
    {
      ownKeys() {
        throw new Error("keys boom");
      },
    },
  );

  for (const input of [throwingType, throwingText, throwingUsage, throwingKeys]) {
    const result = parseFrame(input);
    expect(result.ok).toBe(false);
    expect(result.frame).toBeUndefined();
    expect(result.diagnostic?.code).toBe(E_FRAME_INVALID);
    expect(result.diagnostic?.severity).toBe("error");
    expect(result.diagnostics).toHaveLength(1);
  }

  const store = createAnswerStore();
  for (const input of [throwingType, throwingText, throwingUsage, throwingKeys]) {
    expect(store.ingest(input)).toBe(false);
  }
  expect(store.text()).toBe("");
  expect(store.finished()).toBe(false);
  expect(store.hasDiagnostic(E_FRAME_INVALID)).toBe(true);
});

test("SseDecoder handles lone CR separators including split CR boundaries", () => {
  const frames: Frame[] = [
    { type: "answer.delta", text: "one" },
    { type: "answer.delta", text: "two" },
    { type: "answer.delta", text: "three" },
  ];
  const sse = frames.map((frame) => `data: ${encodeFrame(frame)}\r\r`).join("");
  const bytes = bytesOf(sse);

  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new SseDecoder();
    const out: Frame[] = [];
    out.push(...decoder.push(bytes.slice(0, split)));
    out.push(...decoder.push(bytes.slice(split)));
    out.push(...decoder.flush());
    expect(out).toEqual(frames);
    expect(decoder.diagnostics()).toHaveLength(0);
  }

  const mixed = `data: ${encodeFrame(frames[0])}\r\n\rdata: ${encodeFrame(frames[1])}\r\r`;
  const decoder = new SseDecoder();
  const out: Frame[] = [];
  out.push(...decoder.push(mixed));
  out.push(...decoder.flush());
  expect(out).toEqual([frames[0], frames[1]]);
  expect(decoder.diagnostics()).toHaveLength(0);
});

test("SseDecoder flushes a trailing event without a final blank line", () => {
  const delta: Frame = { type: "answer.delta", text: "tail" };

  const decoder = new SseDecoder();
  expect(decoder.push(`data: ${encodeFrame(delta)}`)).toHaveLength(0);
  expect(decoder.flush()).toEqual([delta]);
  // Flushing again is a no-op.
  expect(decoder.flush()).toHaveLength(0);

  const crlf = decodeChunks([`data: ${encodeFrame(delta)}\r\n`]);
  expect(crlf.frames).toEqual([delta]);
});

test("SseDecoder reports invalid JSON/frames and continues with later valid frames", () => {
  const ok1: Frame = { type: "answer.delta", text: "ok" };
  const ok2: Frame = { type: "answer.delta", text: "!" };
  const meta: Frame = { type: "answer.meta", protocol: "iui/2" };

  const sse = [
    "data: {broken json",
    "",
    "data: {\"type\":\"future.frame\"}",
    "",
    `data: ${encodeFrame(ok1).slice(0, -1)},"extra":1}`,
    "",
    `data: ${encodeFrame(meta)}`,
    "",
    `data: ${encodeFrame(ok2)}`,
    "",
    "",
  ].join("\n");

  const { frames, diagnostics } = decodeChunks([sse]);
  expect(frames).toEqual([ok1, meta, ok2]);
  expect(diagnostics).toHaveLength(4);
  expect(diagnostics.every((d) => d.code === E_FRAME_INVALID)).toBe(true);
  const errors = diagnostics.filter((d) => d.severity === "error");
  const infos = diagnostics.filter((d) => d.severity === "info");
  expect(errors).toHaveLength(1);
  expect(infos).toHaveLength(3);

  // Invalid event followed by a valid one in separate chunks.
  const split = decodeChunks([
    "data: {bad}\n\n",
    `data: ${encodeFrame(ok2)}\n\n`,
  ]);
  expect(split.frames).toEqual([ok2]);
  expect(split.diagnostics).toHaveLength(1);
  expect(split.diagnostics[0].severity).toBe("error");
});

test("SseDecoder bounds line/event buffers and recovers at the next blank line", () => {
  const valid: Frame = { type: "answer.delta", text: "ok" };

  // Oversized line dropped; next event after the blank line decodes normally.
  const lineDecoder = new SseDecoder({ maxLineChars: 80 });
  const lineFrames: Frame[] = [];
  lineFrames.push(...lineDecoder.push(`data: ${"x".repeat(200)}\n\n`));
  lineFrames.push(...lineDecoder.push(`data: ${encodeFrame(valid)}\n\n`));
  lineFrames.push(...lineDecoder.flush());
  expect(lineFrames).toEqual([valid]);
  expect(lineDecoder.diagnostics()).toHaveLength(1);
  expect(lineDecoder.diagnostics()[0].code).toBe(E_FRAME_INVALID);
  expect(lineDecoder.diagnostics()[0].severity).toBe("error");
  expect((lineDecoder.diagnostics()[0].detail as Record<string, unknown>).kind).toBe("line");

  // Oversized line fed in many tiny chunks still recovers.
  const chunkedDecoder = new SseDecoder({ maxLineChars: 80 });
  const chunkedFrames: Frame[] = [];
  const oversized = `data: ${"y".repeat(120)}`;
  for (let i = 0; i < oversized.length; i += 3) {
    chunkedFrames.push(...chunkedDecoder.push(oversized.slice(i, i + 3)));
  }
  chunkedFrames.push(...chunkedDecoder.push("\n\n"));
  chunkedFrames.push(...chunkedDecoder.push(`data: ${encodeFrame(valid)}\n\n`));
  chunkedFrames.push(...chunkedDecoder.flush());
  expect(chunkedFrames).toEqual([valid]);
  expect(chunkedDecoder.diagnostics()).toHaveLength(1);
  expect((chunkedDecoder.diagnostics()[0].detail as Record<string, unknown>).kind).toBe("line");

  // Event bytes overflow drops the whole event and recovers at the blank line.
  const eventDecoder = new SseDecoder({ maxEventBytes: 80 });
  const eventFrames: Frame[] = [];
  eventFrames.push(
    ...eventDecoder.push(`data: ${"a".repeat(50)}\ndata: ${"b".repeat(50)}\n\n`),
  );
  eventFrames.push(...eventDecoder.push(`data: ${encodeFrame(valid)}\n\n`));
  eventFrames.push(...eventDecoder.flush());
  expect(eventFrames).toEqual([valid]);
  expect(eventDecoder.diagnostics()).toHaveLength(1);
  expect((eventDecoder.diagnostics()[0].detail as Record<string, unknown>).kind).toBe("event-bytes");

  // data-line count overflow also drops the event and recovers.
  const countDecoder = new SseDecoder({ maxDataLines: 2 });
  const countFrames: Frame[] = [];
  countFrames.push(...countDecoder.push("data: 1\ndata: 2\ndata: 3\n\n"));
  countFrames.push(...countDecoder.push(`data: ${encodeFrame(valid)}\n\n`));
  countFrames.push(...countDecoder.flush());
  expect(countFrames).toEqual([valid]);
  expect(countDecoder.diagnostics()).toHaveLength(1);
  expect((countDecoder.diagnostics()[0].detail as Record<string, unknown>).kind).toBe("data-lines");
});

test("SseDecoder bounds onDiagnostic callbacks and mirrors collector dedupe/cap", () => {
  const seen: Diagnostic[] = [];
  const decoder = new SseDecoder({
    maxDiagnostics: 5,
    onDiagnostic: (diagnostic) => seen.push(diagnostic),
  });

  // Duplicate diagnostics are emitted once.
  decoder.push("data: {same}\n\n");
  decoder.push("data: {same}\n\n");
  expect(seen).toHaveLength(1);

  // 120 unique invalid events are bounded and end with W_DIAGNOSTIC_LIMIT.
  for (let i = 0; i < 120; i++) {
    decoder.push(`data: {bad-${i}}\n\n`);
  }
  const stored = decoder.diagnostics();
  expect(stored).toHaveLength(5);
  expect(stored[4].code).toBe(W_DIAGNOSTIC_LIMIT);
  expect(seen.length).toBeLessThanOrEqual(6);
  expect(seen[seen.length - 1].code).toBe(W_DIAGNOSTIC_LIMIT);

  const countAtLimit = seen.length;
  for (let i = 120; i < 140; i++) {
    decoder.push(`data: {bad-${i}}\n\n`);
  }
  expect(seen.length).toBe(countAtLimit);
  expect(decoder.diagnostics()).toHaveLength(5);
});

test("readAnswerFrames pre-aborted signal does not pull chunks or report diagnostics", async () => {
  let pulls = 0;
  const body: AsyncIterable<SseChunk> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<SseChunk>> {
          pulls += 1;
          return Promise.resolve({
            done: false,
            value: `data: ${encodeFrame({ type: "answer.delta", text: "x" })}\n\n`,
          });
        },
        return(): Promise<IteratorResult<SseChunk>> {
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
  const controller = new AbortController();
  controller.abort();
  const diagnostics: Diagnostic[] = [];
  const frames: Frame[] = [];
  for await (const frame of readAnswerFrames(
    { body },
    {
      signal: controller.signal,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    },
  )) {
    frames.push(frame);
  }
  expect(pulls).toBe(0);
  expect(frames).toHaveLength(0);
  expect(diagnostics).toHaveLength(0);
});

test("readAnswerFrames abort terminates a stalled stream promptly and cancels the reader", async () => {
  let readCalls = 0;
  let cancelCalls = 0;
  let releaseCalls = 0;
  const stalled = {
    getReader() {
      return {
        read(): Promise<{ done: boolean; value?: SseChunk }> {
          readCalls += 1;
          return new Promise<{ done: boolean; value?: SseChunk }>(() => {});
        },
        cancel(): Promise<void> {
          cancelCalls += 1;
          return Promise.resolve();
        },
        releaseLock(): void {
          releaseCalls += 1;
        },
      };
    },
  };
  const controller = new AbortController();
  const diagnostics: Diagnostic[] = [];
  const iterator = readAnswerFrames(
    { body: stalled },
    {
      signal: controller.signal,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    },
  );
  const pending = iterator.next();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const result = await pending;
  expect(result.done).toBe(true);
  expect(readCalls).toBeGreaterThan(0);
  expect(cancelCalls).toBe(1);
  expect(releaseCalls).toBeGreaterThanOrEqual(1);
  expect(diagnostics).toHaveLength(0);
});

test("readAnswerFrames abort mid-stream ends without E_FRAME_INVALID and closes iterator", async () => {
  const delta: Frame = { type: "answer.delta", text: "first" };
  let pulls = 0;
  let returns = 0;
  const body: AsyncIterable<SseChunk> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<SseChunk>> {
          pulls += 1;
          if (pulls === 1) {
            return Promise.resolve({
              done: false,
              value: `data: ${encodeFrame(delta)}\n\n`,
            });
          }
          return new Promise<IteratorResult<SseChunk>>(() => {});
        },
        return(): Promise<IteratorResult<SseChunk>> {
          returns += 1;
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
  const controller = new AbortController();
  const diagnostics: Diagnostic[] = [];
  const iterator = readAnswerFrames(
    { body },
    {
      signal: controller.signal,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    },
  );
  const first = await iterator.next();
  expect(first.done).toBe(false);
  expect(first.value).toEqual(delta);
  const pending = iterator.next();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const second = await pending;
  expect(second.done).toBe(true);
  expect(diagnostics).toHaveLength(0);
  expect(returns).toBeGreaterThanOrEqual(1);
});

test("readAnswerFrames early break cancels the stream reader", async () => {
  const delta: Frame = { type: "answer.delta", text: "one" };
  let cancelCalls = 0;
  let releaseCalls = 0;
  const stream = {
    getReader() {
      return {
        read(): Promise<{ done: boolean; value?: SseChunk }> {
          return Promise.resolve({
            done: false,
            value: `data: ${encodeFrame(delta)}\n\n`,
          });
        },
        cancel(): Promise<void> {
          cancelCalls += 1;
          return Promise.resolve();
        },
        releaseLock(): void {
          releaseCalls += 1;
        },
      };
    },
  };
  const frames: Frame[] = [];
  for await (const frame of readAnswerFrames({ body: stream })) {
    frames.push(frame);
    break;
  }
  expect(frames).toEqual([delta]);
  expect(cancelCalls).toBe(1);
  expect(releaseCalls).toBe(1);
});

test("readAnswerFrames reads Response-like bodies and async iterables with arbitrary byte chunks", async () => {
  const frames: Frame[] = [
    { type: "answer.meta", protocol: "iui/1", id: "r1" },
    { type: "answer.delta", text: "你好" },
    { type: "answer.delta", text: " 🌍" },
    { type: "answer.patch", key: "weather", data: { temp: 12 } },
    { type: "reasoning.delta", text: "思考" },
    { type: "answer.done", finishReason: "stop" },
  ];

  const sse = [
    ": keep-alive",
    ...frames.flatMap((frame) => [`data: ${encodeFrame(frame)}`, ""]),
    "",
  ].join("\r\n");
  const bytes = bytesOf(sse);

  async function* byteChunks(): AsyncGenerator<Uint8Array> {
    for (let i = 0; i < bytes.length; i += 3) {
      yield bytes.slice(i, i + 3);
    }
  }

  const diagnostics: Diagnostic[] = [];
  const seen: Frame[] = [];
  for await (const frame of readAnswerFrames(
    { body: byteChunks() },
    { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
  )) {
    seen.push(frame);
  }
  expect(seen).toEqual(frames);
  expect(diagnostics).toHaveLength(0);

  // Direct async iterable of string chunks.
  async function* stringChunks(): AsyncGenerator<string> {
    yield sse.slice(0, 17);
    yield sse.slice(17, 53);
    yield sse.slice(53);
  }
  const direct: Frame[] = [];
  for await (const frame of readAnswerFrames(stringChunks())) direct.push(frame);
  expect(direct).toEqual(frames);

  // ReadableStream body.
  const stream = new ReadableStream<SseChunk>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 5) {
        controller.enqueue(bytes.slice(i, i + 5));
      }
      controller.close();
    },
  });
  const streamed: Frame[] = [];
  for await (const frame of readAnswerFrames({ body: stream })) {
    streamed.push(frame);
  }
  expect(streamed).toEqual(frames);
});

test("readAnswerFrames throwOnStreamError rethrows transport failures but still diagnoses them", async () => {
  const delta: Frame = { type: "answer.delta", text: "partial" };
  const makeSource = () => {
    let sent = false;
    return {
      body: new ReadableStream<SseChunk>({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(`data: ${encodeFrame(delta)}\n\n`);
          } else {
            controller.error(new Error("socket reset probe"));
          }
        },
      }),
    };
  };

  // Default non-throwing contract: partial frames yielded, diagnostic reported.
  const defaultDiags: Diagnostic[] = [];
  const defaultFrames: Frame[] = [];
  for await (const frame of readAnswerFrames(makeSource(), { onDiagnostic: (d) => defaultDiags.push(d) })) {
    defaultFrames.push(frame);
  }
  expect(defaultFrames).toEqual([delta]);
  expect(defaultDiags.some((d) => d.code === E_FRAME_INVALID)).toBe(true);

  // Opt-in strict transport contract: throws after reporting diagnostic.
  const strictDiags: Diagnostic[] = [];
  let failure = "";
  try {
    for await (const _frame of readAnswerFrames(makeSource(), {
      throwOnStreamError: true,
      onDiagnostic: (d) => strictDiags.push(d),
    })) {
      // drain
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  expect(failure).toContain("socket reset probe");
  expect(strictDiags.some((d) => d.code === E_FRAME_INVALID)).toBe(true);
});

test("readAnswerFrames reports invalid SSE data and yields subsequent valid frames", async () => {
  const delta: Frame = { type: "answer.delta", text: "valid" };
  const sse = `data: {bad json}\n\ndata: ${encodeFrame(delta)}\n\n`;
  const diagnostics: Diagnostic[] = [];
  const frames: Frame[] = [];
  for await (const frame of readAnswerFrames(sse, {
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  })) {
    frames.push(frame);
  }
  expect(frames).toEqual([delta]);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0].code).toBe(E_FRAME_INVALID);
  expect(diagnostics[0].severity).toBe("error");
});

test("store.ingest applies ordered delta/patch/done frames and caches early patches", () => {
  const store = createAnswerStore();
  const sequence: Frame[] = [
    { type: "answer.meta", protocol: "iui/1", id: "a1", model: "m1" },
    { type: "answer.delta", text: "Hello " },
    { type: "answer.patch", key: "weather", data: { temp: 1 } },
    { type: "reasoning.delta", text: "thinking " },
    { type: "answer.delta", text: "world" },
    { type: "answer.patch", key: "weather", data: { temp: 2 } },
    { type: "answer.delta", text: "!" },
    {
      type: "answer.done",
      finishReason: "stop",
      usage: { inputTokens: 11, outputTokens: 5 },
    },
  ];

  // Patch arrives before any node reads the slot; latest patch wins.
  expect(store.getData("weather")).toBeUndefined();
  for (const frame of sequence) {
    expect(store.ingest(frame)).toBe(true);
  }

  expect(store.text()).toBe("Hello world!");
  expect(store.reasoning()).toBe("thinking ");
  expect(store.getData("weather")).toEqual({ temp: 2 });
  expect(store.meta()).toEqual({
    protocol: "iui/1",
    id: "a1",
    model: "m1",
  });
  expect(store.finished()).toBe(true);
  expect(store.streaming()).toBe(false);
  expect(store.finishReason()).toBe("stop");
  expect(store.usage()).toEqual({ inputTokens: 11, outputTokens: 5 });
  expect(store.diagnostics()).toHaveLength(0);

  // Frames that arrive after done are ignored.
  expect(store.ingest({ type: "answer.delta", text: " late" })).toBe(false);
  expect(store.ingest({ type: "reasoning.delta", text: " late" })).toBe(false);
  expect(store.ingest({ type: "answer.patch", key: "late", data: 1 })).toBe(false);
  expect(store.ingest({ type: "answer.done", finishReason: "abort" })).toBe(false);
  expect(store.text()).toBe("Hello world!");
  expect(store.reasoning()).toBe("thinking ");
  expect(store.hasData("late")).toBe(false);
  expect(store.finishReason()).toBe("stop");
});

test("store.ingest handles stop/length/abort/error done reasons and answer.error", () => {
  for (const reason of ["stop", "length", "abort", "error"] as const) {
    const store = createAnswerStore();
    expect(store.ingest({ type: "answer.delta", text: "body" })).toBe(true);
    expect(store.ingest({ type: "answer.done", finishReason: reason })).toBe(true);
    expect(store.finished()).toBe(true);
    expect(store.done()).toBe(true);
    expect(store.streaming()).toBe(false);
    expect(store.finishReason()).toBe(reason);
    expect(store.ingest({ type: "answer.delta", text: "late" })).toBe(false);
    expect(store.text()).toBe("body");
  }

  const failed = createAnswerStore();
  expect(failed.ingest({ type: "answer.delta", text: "partial" })).toBe(true);
  expect(
    failed.ingest({ type: "answer.error", code: "E_STREAM", message: "upstream failed" }),
  ).toBe(true);
  expect(failed.finished()).toBe(true);
  expect(failed.streaming()).toBe(false);
  expect(failed.finishReason()).toBe("error");
  expect(failed.error()).toBe("upstream failed");
  expect(failed.errorCode()).toBe("E_STREAM");
  expect(failed.answer.error).toBe("upstream failed");
  expect(failed.ingest({ type: "answer.delta", text: " late" })).toBe(false);
  expect(failed.text()).toBe("partial");

  // Dispose ignores all later frames.
  const disposed = createAnswerStore();
  disposed.ingest({ type: "answer.delta", text: "before" });
  const beforeDiag = disposed.diagnostics().length;
  disposed.dispose();
  expect(disposed.ingest({ type: "answer.delta", text: "after" })).toBe(false);
  expect(disposed.ingest({ type: "answer.error", code: "E", message: "late" })).toBe(false);
  expect(disposed.text()).toBe("before");
  expect(disposed.finished()).toBe(false);
  expect(disposed.diagnostics()).toHaveLength(beforeDiag);
});

test("store reasoning stays separate from content and never exceeds its cap", () => {
  const store = createAnswerStore({ maxReasoningChars: 10 });
  expect(store.ingest({ type: "reasoning.delta", text: "think " })).toBe(true);
  expect(store.ingest({ type: "answer.delta", text: "answer" })).toBe(true);
  expect(store.ingest({ type: "reasoning.delta", text: "more" })).toBe(true);
  expect(store.text()).toBe("answer");
  expect(store.raw()).toBe("answer");
  expect(store.reasoning()).toBe("think more");
  expect(store.text().indexOf("think")).toBe(-1);

  // Overflow is rejected at the cap with E_ANSWER_TOO_LARGE; content unaffected.
  expect(store.ingest({ type: "reasoning.delta", text: "extra" })).toBe(false);
  expect(store.reasoning()).toBe("think more");
  expect(store.reasoning().length).toBeLessThanOrEqual(10);
  expect(store.text()).toBe("answer");
  expect(store.hasDiagnostic(E_ANSWER_TOO_LARGE)).toBe(true);
  expect(store.ingest({ type: "answer.delta", text: "!" })).toBe(true);
  expect(store.text()).toBe("answer!");

  let runs = 0;
  const seen = computed(() => {
    runs += 1;
    return store.reasoning();
  });
  expect(seen()).toBe("think more");
  expect(runs).toBe(1);
  store.ingest({ type: "reasoning.delta", text: "x" });
  expect(runs).toBe(1);
});

test("store.ingest reports invalid frames/unknown types/fields and keeps applying valid frames", () => {
  const store = createAnswerStore();

  // Invalid frame records an error diagnostic and does not crash.
  expect(store.ingest({ type: "answer.delta", text: 5 })).toBe(false);
  expect(store.ingest("{broken json")).toBe(false);
  const errorDiag = store
    .diagnostics()
    .find((d) => d.code === E_FRAME_INVALID && d.severity === "error");
  expect(errorDiag).toBeDefined();

  // Subsequent valid frame still applies.
  expect(store.ingest({ type: "answer.delta", text: "valid" })).toBe(true);
  expect(store.text()).toBe("valid");

  // Unknown frame type is ignored with an info diagnostic.
  expect(store.ingest({ type: "future.frame", text: "ignored" })).toBe(false);
  expect(store.text()).toBe("valid");
  const unknownTypeDiag = store
    .diagnostics()
    .find(
      (d) =>
        d.code === E_FRAME_INVALID &&
        d.severity === "info" &&
        typeof d.detail === "object" &&
        d.detail !== null &&
        (d.detail as Record<string, unknown>).type === "future.frame",
    );
  expect(unknownTypeDiag).toBeDefined();

  // Unknown fields are ignored with an info diagnostic; known fields apply.
  expect(
    store.ingest({ type: "answer.delta", text: "!", extraField: "ignored" }),
  ).toBe(true);
  expect(store.text()).toBe("valid!");
  const unknownFieldDiag = store
    .diagnostics()
    .find(
      (d) =>
        d.code === E_FRAME_INVALID &&
        d.severity === "info" &&
        typeof d.detail === "object" &&
        d.detail !== null &&
        (d.detail as Record<string, unknown>).type === "answer.delta",
    );
  expect(unknownFieldDiag).toBeDefined();

  // Protocol major mismatch records an info diagnostic but still applies meta.
  expect(
    store.ingest({ type: "answer.meta", protocol: "iui/9", id: "m9" }),
  ).toBe(true);
  expect(store.meta()?.protocol).toBe("iui/9");
  expect(store.meta()?.id).toBe("m9");
  const mismatch = store
    .diagnostics()
    .find(
      (d) =>
        d.code === E_FRAME_INVALID &&
        d.severity === "info" &&
        typeof d.detail === "object" &&
        d.detail !== null &&
        (d.detail as Record<string, unknown>).protocol === "iui/9",
    );
  expect(mismatch).toBeDefined();

  // Patch error writes an error slot; later data patch replaces it.
  expect(
    store.ingest({ type: "answer.patch", key: "chart", error: "bad args" }),
  ).toBe(true);
  expect(store.getData("chart")).toEqual({ error: "bad args" });
  expect(store.getDataError("chart")).toBe("bad args");
  expect(
    store.ingest({ type: "answer.patch", key: "chart", data: { points: [1] } }),
  ).toBe(true);
  expect(store.getData("chart")).toEqual({ points: [1] });
  expect(store.getDataError("chart")).toBeUndefined();
});

test("store.ingest can replay decoded SSE frames end to end", async () => {
  const store = createAnswerStore();
  const sourceFrames: Frame[] = [
    { type: "answer.meta", protocol: "iui/1", id: "sse-1" },
    { type: "reasoning.delta", text: "plan " },
    { type: "answer.delta", text: "# Title\n" },
    { type: "answer.patch", key: "card", data: { title: "Title" } },
    { type: "answer.delta", text: "Body" },
    { type: "answer.done", finishReason: "length", usage: { outputTokens: 3 } },
  ];
  const sse = sourceFrames.map((frame) => sseEvent(frame, "\r\n")).join("");
  for await (const frame of readAnswerFrames(sse)) {
    expect(store.ingest(frame)).toBe(true);
  }
  expect(store.meta()?.id).toBe("sse-1");
  expect(store.reasoning()).toBe("plan ");
  expect(store.text()).toBe("# Title\nBody");
  expect(store.getData("card")).toEqual({ title: "Title" });
  expect(store.finishReason()).toBe("length");
  expect(store.usage()).toEqual({ outputTokens: 3 });
  expect(store.finished()).toBe(true);
});
