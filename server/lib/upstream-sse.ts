/**
 * Incremental parser for upstream OpenAI-compatible SSE streams
 * (`data: {json}\n\n`, `data: [DONE]`).
 *
 * This is intentionally separate from the client `iui/1` Frame SSE decoder
 * (`src/protocol/sse.ts`): upstream events carry OpenAI chat completion
 * chunks, not Frames. It tolerates arbitrary byte/character chunk splits
 * (streaming UTF-8 TextDecoder), LF/CRLF/CR line endings, comment/keep-alive
 * lines, multi-line `data:` fields joined with `\n`, and oversized events.
 */

export const DEFAULT_MAX_UPSTREAM_EVENT_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_UPSTREAM_LINE_CHARS = 2 * 1024 * 1024;

export interface UpstreamSseParserOptions {
  maxEventBytes?: number;
  maxLineChars?: number;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Pure incremental upstream SSE event parser. Feed bytes/strings with
 * `push()` and call `flush()` once at end of stream; both return the complete
 * event data payloads (joined multi-line data) finished by that call.
 */
export class UpstreamSseParser {
  private readonly decoder = new TextDecoder("utf-8");
  private readonly maxEventBytes: number;
  private readonly maxLineChars: number;
  private buffer = "";
  private lineOverflow = false;
  private skipLF = false;
  private dataLines: string[] = [];
  private dataBytes = 0;
  private eventOverflow = false;

  constructor(options: UpstreamSseParserOptions = {}) {
    const maxEvent = options.maxEventBytes;
    this.maxEventBytes =
      typeof maxEvent === "number" && Number.isFinite(maxEvent) && maxEvent > 0
        ? Math.floor(maxEvent)
        : DEFAULT_MAX_UPSTREAM_EVENT_BYTES;
    const maxLine = options.maxLineChars;
    this.maxLineChars =
      typeof maxLine === "number" && Number.isFinite(maxLine) && maxLine > 0
        ? Math.floor(maxLine)
        : DEFAULT_MAX_UPSTREAM_LINE_CHARS;
  }

  push(chunk: Uint8Array | string): string[] {
    const text =
      typeof chunk === "string"
        ? chunk
        : this.decoder.decode(chunk, { stream: true });
    return this.consume(text, false);
  }

  flush(): string[] {
    const tail = this.decoder.decode();
    const events = this.consume(tail, true);
    if (this.buffer.length > 0 || this.lineOverflow) {
      this.endLine(events);
    }
    this.dispatch(events);
    return events;
  }

  private consume(text: string, flush: boolean): string[] {
    const events: string[] = [];
    let i = 0;
    const length = text.length;
    while (i < length) {
      const ch = text.charAt(i);
      if (this.skipLF) {
        this.skipLF = false;
        if (ch === "\n") {
          i += 1;
          continue;
        }
      }
      if (ch === "\n") {
        this.endLine(events);
        i += 1;
        continue;
      }
      if (ch === "\r") {
        this.endLine(events);
        if (i + 1 < length) {
          i += text.charAt(i + 1) === "\n" ? 2 : 1;
        } else {
          if (!flush) this.skipLF = true;
          i += 1;
        }
        continue;
      }
      let j = i + 1;
      while (j < length) {
        const c = text.charAt(j);
        if (c === "\n" || c === "\r") break;
        j += 1;
      }
      this.appendToLine(text.slice(i, j));
      i = j;
    }
    return events;
  }

  private appendToLine(text: string): void {
    if (this.lineOverflow) return;
    if (this.buffer.length + text.length > this.maxLineChars) {
      this.lineOverflow = true;
      this.buffer = "";
      return;
    }
    this.buffer += text;
  }

  private endLine(events: string[]): void {
    const line = this.lineOverflow ? "" : this.buffer;
    const overflowed = this.lineOverflow;
    this.buffer = "";
    this.lineOverflow = false;
    if (overflowed) {
      // Dropping an over-long line is treated as an ignored/comment line;
      // it must not flush a partial event.
      return;
    }
    this.processLine(line, events);
  }

  private processLine(line: string, events: string[]): void {
    if (line.length === 0) {
      this.dispatch(events);
      return;
    }
    if (line.charAt(0) === ":") return; // SSE comment / keep-alive
    const colon = line.indexOf(":");
    let field: string;
    let value: string;
    if (colon < 0) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colon);
      value = line.slice(colon + 1);
      if (value.charAt(0) === " ") value = value.slice(1);
    }
    if (field !== "data") return; // event/id/retry/unknown fields ignored
    if (this.eventOverflow) return;
    const bytes =
      utf8ByteLength(value) + (this.dataLines.length > 0 ? 1 : 0);
    if (
      this.dataBytes + bytes > this.maxEventBytes ||
      this.dataLines.length >= 1024
    ) {
      this.eventOverflow = true;
      this.dataLines = [];
      this.dataBytes = 0;
      return;
    }
    this.dataLines.push(value);
    this.dataBytes += bytes;
  }

  private dispatch(events: string[]): void {
    if (this.eventOverflow) {
      this.eventOverflow = false;
      this.dataLines = [];
      this.dataBytes = 0;
      return;
    }
    if (this.dataLines.length === 0) return;
    const payload = this.dataLines.join("\n");
    this.dataLines = [];
    this.dataBytes = 0;
    events.push(payload);
  }
}
