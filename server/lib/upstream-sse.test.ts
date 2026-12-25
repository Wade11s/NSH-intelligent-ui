import { describe, expect, test } from "bun:test";
import { UpstreamSseParser } from "./upstream-sse.ts";

describe("UpstreamSseParser", () => {
  test("parses arbitrary 1-byte UTF-8 splits, CRLF, comments, multi-line data", () => {
    const parser = new UpstreamSseParser();
    const text =
      ": keep-alive\r\n\r\n" +
      "data: {\"msg\":\"你好 😀\"}\r\n\r\n" +
      "event: ignored\r\nid: 7\r\ndata: line1\r\ndata: line2\r\n\r\n" +
      "data: [DONE]\r\n\r\n";
    const bytes = new TextEncoder().encode(text);
    const events: string[] = [];
    for (const byte of bytes) {
      events.push(...parser.push(new Uint8Array([byte])));
    }
    events.push(...parser.flush());
    expect(events).toEqual(['{"msg":"你好 😀"}', "line1\nline2", "[DONE]"]);
  });

  test("handles lone CR line endings and flushes a trailing event", () => {
    const parser = new UpstreamSseParser();
    const events: string[] = [];
    events.push(...parser.push("data: one\r\rdata: two\r\rdata: tail"));
    expect(events).toEqual(["one", "two"]);
    events.push(...parser.flush());
    expect(events).toEqual(["one", "two", "tail"]);
  });

  test("drops oversized events and recovers on the next event", () => {
    const parser = new UpstreamSseParser({ maxEventBytes: 8 });
    const events: string[] = [];
    events.push(...parser.push("data: 123456789\n\n"));
    events.push(...parser.push("data: ok\n\n"));
    expect(events).toEqual(["ok"]);
  });

  test("tolerates a CRLF pair split across chunk boundaries", () => {
    const parser = new UpstreamSseParser();
    const events: string[] = [];
    events.push(...parser.push("data: a\r"));
    events.push(...parser.push("\ndata: b\r"));
    events.push(...parser.push("\n\r\n"));
    events.push(...parser.flush());
    expect(events).toEqual(["a\nb"]);
  });
});
