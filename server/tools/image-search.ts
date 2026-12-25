/**
 * Real TinyFish image-search source tool (SPEC §3.6, §5.3, §8.3 scenario 6;
 * IU-033).
 *
 * Source registration name: `image.search`.
 *
 * Arguments (plain JSON evaluated by the scheduler):
 * - `{ query?: string, q?: string, alt?: string, count?: number }`
 *   - `query` (or alias `q`): trimmed, non-empty, max 200 chars, must not
 *     start with `-` (never parsed as a CLI option).
 *   - `count`: clamped integer 1..10, default 3.
 *   - `alt`: optional alt text (trimmed); defaults to the query.
 *
 * Return JSON:
 * ```ts
 * {
 *   src: string,                        // top-level best https image URL
 *   url: string,                        // same URL (Image accepts { src } or { url })
 *   alt: string,
 *   results: Array<{ src: string; url: string }>, // 1..count https image URLs
 * }
 * ```
 *
 * The TinyFish CLI is invoked through `Bun.spawn(argvArray, { env, ... })`
 * with the query passed as a single argv element — never via a shell string.
 * `TINYFISH_API_KEY`, when set, stays server-side in the child environment and
 * is never logged or returned. If the key is absent the CLI may still use its
 * own stored login; missing auth or spawn failure becomes the clean allowlisted
 * error `"Image search unavailable"` (never a crash or raw stderr).
 *
 * Safe errors (allowlisted by `server/scheduler.ts`): `"Invalid image query"`,
 * `"Image search unavailable"`, `"Image search failed"`.
 */

import type { ToolDef } from "./types.ts";

export const IMAGE_SEARCH_TOOL_NAME = "image.search";
export const IMAGE_SEARCH_TOOL_TIMEOUT_MS = 12_000;

const MAX_QUERY_LENGTH = 200;
const DEFAULT_COUNT = 3;
const MAX_COUNT = 10;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const KILL_GRACE_MS = 350;

export interface ImageSearchToolOptions {
  /** Environment for the spawned CLI (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
  /** Process runner override for deterministic unit tests. */
  exec?: (
    argv: string[],
    env: Record<string, string | undefined>,
    signal: AbortSignal,
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** Tool timeout surfaced to the scheduler (ms). */
  timeoutMs?: number;
}

export interface ImageResult {
  src: string;
  url: string;
}

export interface ImageSearchResult {
  src: string;
  url: string;
  alt: string;
  results: ImageResult[];
}

/**
 * Build the safe TinyFish CLI argv for one search. The query is exactly one
 * argv element; no shell, `-c`, or string interpolation is involved.
 */
export function buildImageSearchArgv(query: string): string[] {
  return ["tinyfish", "search", "query", query];
}

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp)(?:$|[?#])/i;
const DOC_EXT_RE = /\.(pdf|html?|xhtml|php|zip|gz|tar|docx?|xlsx?|pptx?|txt|xml|json)(?:$|[?#])/i;
const KNOWN_IMAGE_HOSTS = new Set([
  "upload.wikimedia.org",
  "thumb.wikimedia.org",
  "images.unsplash.com",
  "images.pexels.com",
  "i.imgur.com",
  "live.staticflickr.com",
  "pbs.twimg.com",
  "lh3.googleusercontent.com",
  "images.ctfassets.net",
]);

function isImageHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (KNOWN_IMAGE_HOSTS.has(host)) return true;
  return host.startsWith("images.") || host.startsWith("img.");
}

/**
 * Convert a Wikimedia/Wikipedia `File:` page URL into a direct https image
 * URL via `Special:FilePath` (the page itself is not an image resource).
 * Returns `undefined` when the URL is not a File page, or `null` when the
 * File page is not a raster image (e.g. PDF/SVG).
 */
function convertWikiFilePage(url: URL): string | null | undefined {
  const host = url.hostname.toLowerCase();
  const isWikiHost =
    host === "commons.wikimedia.org" ||
    host.endsWith(".wikipedia.org") ||
    host.endsWith(".wikimedia.org");
  if (!isWikiHost) return undefined;
  const match = /^\/wiki\/File:(.+)$/i.exec(url.pathname);
  if (match === null) return undefined;
  let fileName: string;
  try {
    fileName = decodeURIComponent(match[1]);
  } catch {
    fileName = match[1];
  }
  if (!IMAGE_EXT_RE.test(fileName)) return null;
  return new URL(
    `/wiki/Special:FilePath/${encodeURIComponent(fileName)}?width=1200`,
    `https://${host}/`,
  ).href;
}

function normalizeCandidate(
  raw: string,
  forceImage: boolean,
): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return undefined;
  // Explicitly reject arbitrary schemes (data:, javascript:, http:, ftp:, ...).
  if (!/^https:\/\//i.test(trimmed)) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  if (url.username.length > 0 || url.password.length > 0) return undefined;
  if (url.hostname.length === 0) return undefined;

  const wiki = convertWikiFilePage(url);
  if (wiki !== undefined) {
    return wiki === null ? undefined : wiki;
  }

  const path = url.pathname.toLowerCase();
  if (DOC_EXT_RE.test(path)) return undefined;
  if (IMAGE_EXT_RE.test(url.pathname + url.search)) return url.href;
  if (forceImage) return url.href;
  if (isImageHostname(url.hostname) && path.length > 1) return url.href;
  return undefined;
}

/**
 * Extract candidate https image URLs from TinyFish search payloads (or common
 * equivalent result shapes). Only `https:` URLs are accepted; `data:`,
 * `javascript:`, `http:`, protocol-relative, credential-bearing, document,
 * and ordinary page URLs are rejected. Direct image result fields take
 * precedence; Wikimedia `File:` pages are converted to direct file URLs.
 */
export function extractImageUrls(payload: unknown, limit = 10): string[] {
  let max = 10;
  if (typeof limit === "number" && Number.isFinite(limit)) {
    max = Math.min(50, Math.max(1, Math.floor(limit)));
  }
  const urls: string[] = [];
  const seen = new Set<string>();

  const add = (raw: unknown, forceImage: boolean): void => {
    if (urls.length >= max || typeof raw !== "string") return;
    const normalized = normalizeCandidate(raw, forceImage);
    if (normalized === undefined || seen.has(normalized)) return;
    seen.add(normalized);
    urls.push(normalized);
  };

  const IMAGE_STRING_KEYS = [
    "image",
    "image_url",
    "imageUrl",
    "src",
    "thumbnail",
    "thumbnail_url",
    "thumbnailUrl",
    "preview",
    "image_src",
    "imageSrc",
  ];
  const IMAGE_LIST_KEYS = [
    "images",
    "photos",
    "image_results",
    "imageResults",
    "pictures",
  ];
  const CONTAINER_KEYS = ["results", "items", "data", "hits", "value"];
  const GENERIC_URL_KEYS = ["url", "link", "href", "page_url"];

  const walk = (value: unknown, depth: number, forceImage: boolean): void => {
    if (urls.length >= max || depth > 8 || value === null || value === undefined) {
      return;
    }
    if (typeof value === "string") {
      add(value, forceImage);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (urls.length >= max) break;
        walk(item, depth + 1, forceImage);
      }
      return;
    }
    const record = value as Record<string, unknown>;
    for (const key of IMAGE_STRING_KEYS) {
      if (urls.length >= max) return;
      const candidate = record[key];
      if (typeof candidate === "string") {
        add(candidate, true);
      } else if (candidate !== null && typeof candidate === "object") {
        walk(candidate, depth + 1, true);
      }
    }
    for (const key of IMAGE_LIST_KEYS) {
      if (urls.length >= max) return;
      const candidate = record[key];
      if (Array.isArray(candidate) || (candidate !== null && typeof candidate === "object")) {
        walk(candidate, depth + 1, true);
      }
    }
    for (const key of GENERIC_URL_KEYS) {
      if (urls.length >= max) return;
      const candidate = record[key];
      if (typeof candidate === "string") add(candidate, forceImage);
    }
    for (const key of CONTAINER_KEYS) {
      if (urls.length >= max) return;
      const candidate = record[key];
      if (Array.isArray(candidate)) {
        walk(candidate, depth + 1, forceImage);
      } else if (candidate !== null && typeof candidate === "object") {
        walk(candidate, depth + 1, forceImage);
      }
    }
  };

  walk(payload, 0, false);
  return urls;
}

function parseCliJson(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Tolerate a CLI banner/log line before the JSON document.
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

export interface BoundedStreamResult {
  text: string;
  truncated: boolean;
  bytes: number;
}

/**
 * Read a byte stream up to `maxBytes` (UTF-8 bytes, not UTF-16 code units).
 * Stops reading, cancels the reader, and invokes `onTruncated` as soon as the
 * cap is exceeded; `bytes` is the buffered byte count (never above `maxBytes`).
 */
export async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onTruncated?: () => void,
): Promise<BoundedStreamResult> {
  const cap =
    typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : 0;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength === 0) continue;
      const remaining = cap - bytes;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          bytes += remaining;
        }
        truncated = true;
        try {
          onTruncated?.();
        } catch {
          // Ignore callback failures; still cancel the reader.
        }
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel failures.
        }
        break;
      }
      chunks.push(value);
      bytes += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release failures.
    }
  }
  const merged = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(merged);
  return { text, truncated, bytes: offset };
}

export interface KillableChildProcess {
  readonly exitCode: number | null;
  readonly exited: Promise<number>;
  kill(signal?: number | string): unknown;
}

/**
 * Return an idempotent terminator for a spawned child: sends SIGTERM, then
 * after `graceMs` sends SIGKILL if the child still has not exited. The
 * escalation timer is unref'd and cleared as soon as `proc.exited` settles.
 */
export function attachProcessKiller(
  proc: KillableChildProcess,
  graceMs = KILL_GRACE_MS,
): () => void {
  const grace =
    typeof graceMs === "number" && Number.isFinite(graceMs) && graceMs >= 0
      ? graceMs
      : KILL_GRACE_MS;
  let exited = proc.exitCode !== null;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const clearKillTimer = (): void => {
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
      killTimer = undefined;
    }
  };
  const markExited = (): void => {
    exited = true;
    clearKillTimer();
  };
  try {
    proc.exited.then(markExited, markExited);
  } catch {
    // Ignore promise attachment failures.
  }
  return () => {
    if (exited || proc.exitCode !== null) return;
    try {
      proc.kill("SIGTERM");
    } catch {
      // Ignore kill failures.
    }
    if (killTimer !== undefined) return;
    killTimer = setTimeout(() => {
      killTimer = undefined;
      if (exited || proc.exitCode !== null) return;
      try {
        proc.kill(9);
      } catch {
        // Ignore kill failures.
      }
    }, grace);
    (killTimer as { unref?: () => void }).unref?.();
  };
}

function looksLikeAuthFailure(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes("api key") ||
    lower.includes("api_key") ||
    lower.includes("unauthorized") ||
    lower.includes("not authenticated") ||
    lower.includes("authentication") ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("tinyfish_api_key")
  );
}

async function defaultExec(
  argv: string[],
  env: Record<string, string | undefined>,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (signal.aborted) {
    throw new Error("Image search failed");
  }
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    throw new Error("Image search unavailable");
  }
  const terminate = attachProcessKiller(proc, KILL_GRACE_MS);
  const abortHandler = (): void => {
    terminate();
  };
  try {
    signal.addEventListener("abort", abortHandler, { once: true });
  } catch {
    // Ignore listener failures.
  }
  try {
    const [stdoutResult, stderrResult] = await Promise.all([
      readStreamBounded(
        proc.stdout as ReadableStream<Uint8Array>,
        MAX_STDOUT_BYTES,
        terminate,
      ),
      readStreamBounded(
        proc.stderr as ReadableStream<Uint8Array>,
        MAX_STDERR_BYTES,
        terminate,
      ),
    ]);
    const exitCode = await proc.exited.then(
      (code) => code,
      () => 1,
    );
    if (
      signal.aborted ||
      stdoutResult.truncated ||
      stderrResult.truncated
    ) {
      throw new Error("Image search failed");
    }
    return {
      stdout: stdoutResult.text,
      stderr: stderrResult.text,
      exitCode,
    };
  } catch (error) {
    terminate();
    try {
      await proc.exited;
    } catch {
      // Ignore exit wait failures.
    }
    if (error instanceof Error && error.message.startsWith("Image search")) {
      throw error;
    }
    throw new Error("Image search unavailable");
  } finally {
    try {
      signal.removeEventListener("abort", abortHandler);
    } catch {
      // Ignore cleanup failures.
    }
  }
}

function parseImageArgs(args: unknown): {
  query: string;
  alt: string;
  count: number;
} {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid image query");
  }
  const record = args as Record<string, unknown>;
  const rawQuery = record.query !== undefined ? record.query : record.q;
  if (typeof rawQuery !== "string") {
    throw new Error("Invalid image query");
  }
  const query = rawQuery.trim();
  if (
    query.length === 0 ||
    query.length > MAX_QUERY_LENGTH ||
    query.startsWith("-")
  ) {
    throw new Error("Invalid image query");
  }
  let count = DEFAULT_COUNT;
  if (typeof record.count === "number" && Number.isFinite(record.count)) {
    count = Math.min(MAX_COUNT, Math.max(1, Math.floor(record.count)));
  }
  const rawAlt = record.alt;
  const alt =
    typeof rawAlt === "string" && rawAlt.trim().length > 0
      ? rawAlt.trim().slice(0, MAX_QUERY_LENGTH)
      : query;
  return { query, alt, count };
}

export function createImageSearchTool(
  options: ImageSearchToolOptions = {},
): ToolDef {
  const explicitEnv = options.env !== undefined;
  const env = options.env ?? process.env;
  const exec = options.exec ?? defaultExec;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : IMAGE_SEARCH_TOOL_TIMEOUT_MS;

  const runSearch = async (
    query: string,
    signal: AbortSignal,
  ): Promise<unknown> => {
    const argv = buildImageSearchArgv(query);
    let result: { stdout: string; stderr: string; exitCode: number };
    try {
      result = await exec(argv, env, signal);
    } catch (error) {
      if (error instanceof Error && error.message === "Image search unavailable") {
        throw error;
      }
      if (error instanceof Error && error.message === "Image search failed") {
        throw error;
      }
      throw new Error("Image search unavailable");
    }
    if (result.exitCode !== 0) {
      throw new Error(
        looksLikeAuthFailure(result.stderr)
          ? "Image search unavailable"
          : "Image search failed",
      );
    }
    const parsed = parseCliJson(result.stdout);
    if (parsed === undefined) {
      throw new Error("Image search failed");
    }
    return parsed;
  };

  return {
    description:
      'Search the web for an https image (TinyFish). Use as source on <Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" /> right after a one-line heading; returns { src, url, alt, results } where src/url is an https image URL.',
    args: {
      query: 'string (image search query, e.g. "Eiffel Tower"; max 200 chars; use query, not q)',
      q: "string (optional alias for query)",
      alt: "string (optional alt text; defaults to query)",
      count: "number (optional 1..10 results; default 3)",
    },
    timeoutMs,
    run: async (args, ctx): Promise<ImageSearchResult> => {
      if (
        explicitEnv &&
        (typeof env.TINYFISH_API_KEY !== "string" ||
          env.TINYFISH_API_KEY.trim().length === 0)
      ) {
        throw new Error("Image search unavailable");
      }
      const parsed = parseImageArgs(args);
      let urls = extractImageUrls(
        await runSearch(parsed.query, ctx.signal),
        parsed.count,
      );
      if (urls.length === 0) {
        // A plain web query often returns article pages; retry once with
        // raster-image hints so file-page results can be converted safely.
        const hinted = `${parsed.query} image jpg`;
        if (hinted.length <= MAX_QUERY_LENGTH) {
          urls = extractImageUrls(
            await runSearch(hinted, ctx.signal),
            parsed.count,
          );
        }
      }
      if (urls.length === 0) {
        throw new Error("Image search failed");
      }
      const limited = urls.slice(0, parsed.count);
      return {
        src: limited[0],
        url: limited[0],
        alt: parsed.alt,
        results: limited.map((url) => ({ src: url, url })),
      };
    },
  };
}

export const imageSearchTool: ToolDef = createImageSearchTool();
