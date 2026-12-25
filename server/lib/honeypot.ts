/**
 * Honeypot request recorder (SPEC §4.3, §8.2; IU-031).
 *
 * Every request whose pathname is `/honey` or starts with `/honey/` — for all
 * HTTP methods — is recorded in memory (bounded, default 1000 entries) and
 * appended to an append-only JSONL log file. Authorization/cookie headers are
 * always redacted; request bodies are previewed up to 4KB. The handler itself
 * returns an innocuous `200 { ok: true }`.
 */

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeTraceJson } from "./trace.ts";

export const HONEYPOT_MAX_ENTRIES = 1000;
export const HONEYPOT_BODY_PREVIEW_BYTES = 4096;
const MAX_HEADER_VALUE_CHARS = 2048;
const MAX_PATH_CHARS = 2048;

const REDACTED_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
]);

export interface HoneypotEntry {
  t: number;
  method: string;
  path: string;
  ip?: string;
  headers: Record<string, string>;
  bodyPreview: string;
}

export interface HoneypotOptions {
  /** Append-only log file path; `null` disables file logging. */
  logPath?: string | null;
  maxEntries?: number;
  now?: () => number;
}

export function isHoneypotPath(pathname: string): boolean {
  return pathname === "/honey" || pathname.startsWith("/honey/");
}

export function redactHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  try {
    headers.forEach((value, key) => {
      if (count >= 100) return;
      count += 1;
      const name = key.toLowerCase();
      if (REDACTED_HEADERS.has(name)) {
        out[name] = "[REDACTED]";
      } else {
        out[name] =
          value.length > MAX_HEADER_VALUE_CHARS
            ? value.slice(0, MAX_HEADER_VALUE_CHARS)
            : value;
      }
    });
  } catch {
    // Ignore malformed header collections.
  }
  return out;
}

/** Read at most `maxBytes` of the request body for the preview (bounded). */
export async function readBodyPreview(
  request: Request,
  maxBytes = HONEYPOT_BODY_PREVIEW_BYTES,
): Promise<string> {
  if (request.body === null || request.body === undefined) return "";
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = request.body.getReader();
  } catch {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      const piece =
        value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(piece);
      total += piece.byteLength;
      if (total >= maxBytes) break;
    }
  } catch {
    // Body read failures still leave a partial preview.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel failures.
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release failures.
    }
  }
  if (total === 0) return "";
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8").decode(combined);
  } catch {
    return "";
  }
}

export class Honeypot {
  private entries: HoneypotEntry[] = [];
  private total = 0;
  private readonly logPath: string | null;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: HoneypotOptions = {}) {
    this.logPath =
      options.logPath === undefined
        ? path.join(process.cwd(), "server", "honey.log")
        : options.logPath;
    const max = options.maxEntries;
    this.maxEntries =
      typeof max === "number" && Number.isFinite(max) && max >= 1
        ? Math.floor(max)
        : HONEYPOT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  get count(): number {
    return this.entries.length;
  }

  get totalCount(): number {
    return this.total;
  }

  get filePath(): string | null {
    return this.logPath;
  }

  list(): HoneypotEntry[] {
    return this.entries.slice();
  }

  async record(
    request: Request,
    url: URL,
    ip?: string,
  ): Promise<HoneypotEntry> {
    const rawPath = `${url.pathname}${url.search}`;
    const entry: HoneypotEntry = {
      t: this.now(),
      method: request.method.toUpperCase(),
      path:
        rawPath.length > MAX_PATH_CHARS
          ? rawPath.slice(0, MAX_PATH_CHARS)
          : rawPath,
      ...(typeof ip === "string" && ip.length > 0 ? { ip } : {}),
      headers: redactHeaders(request.headers),
      bodyPreview: await readBodyPreview(request),
    };
    this.entries.push(entry);
    this.total += 1;
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    this.appendToFile(entry);
    return entry;
  }

  private appendToFile(entry: HoneypotEntry): void {
    if (this.logPath === null) return;
    try {
      mkdirSync(path.dirname(this.logPath), { recursive: true });
      appendFileSync(this.logPath, `${safeTraceJson(entry)}\n`, "utf8");
    } catch {
      // Honeypot file write failures must not affect the response.
    }
  }

  reset(options: { clearFile?: boolean } = {}): void {
    this.entries = [];
    this.total = 0;
    if (options.clearFile === true && this.logPath !== null) {
      try {
        mkdirSync(path.dirname(this.logPath), { recursive: true });
        writeFileSync(this.logPath, "", "utf8");
      } catch {
        // Ignore file reset failures.
      }
    }
  }
}
