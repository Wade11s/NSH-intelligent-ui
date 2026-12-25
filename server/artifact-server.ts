/**
 * Artifact HTTP server (Issue #27 / IU-052).
 *
 * Endpoints:
 *   POST /api/artifacts           { tsx } -> compile bundle.js + package Web site
 *   GET  /api/artifacts/:id       artifact metadata (cached compile result)
 *   GET  /artifact/:id/           packaged artifact index.html
 *   GET  /artifact/:id/<path>     packaged artifact asset
 *   GET  /health                  { ok: true }
 *
 * Security model:
 *  - Binds 127.0.0.1 by default; artifact files live in a server-owned temp dir.
 *  - The artifact origin is cookie-less: the server never sends Set-Cookie.
 *  - Every artifact response carries a strict CSP whose inline-script hashes
 *    are computed from that artifact's packaged index.html.
 *  - Path traversal, absolute paths, backslashes, NUL bytes and bytecode file
 *    extensions are rejected before touching the filesystem.
 *  - Only bundle.js is returned from the compiler; bytecode is never served.
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import {
  DEFAULT_MAX_SOURCE_BYTES,
  DEFAULT_COMPILE_TIMEOUT_MS,
  DEFAULT_PACKAGE_TIMEOUT_MS,
  artifactIdForSource,
  compileTsxArtifact,
  isValidArtifactId,
  packageTsxArtifact,
  type CompileResult,
  type PackageResult,
} from "./artifact-compiler.ts";

export const DEFAULT_ARTIFACT_PORT = 8792;
export const DEFAULT_PARENT_ORIGIN = "http://127.0.0.1:8791";
export const DEFAULT_MAX_ARTIFACTS = 16;
export const DEFAULT_MAX_BODY_BYTES = 256 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const SRC_ATTR_RE = /(?:^|\s)src\s*=/i;

export interface ArtifactRecord {
  id: string;
  bundleBytes: number;
  bundleJsBytes: number;
  packageBytes: number;
  warnings: string[];
  createdAt: number;
  webDir: string;
  tempDir: string;
  files: string[];
  csp: string;
  inlineScriptHashes: string[];
}

export interface ArtifactServerOptions {
  /** Bind host (default 127.0.0.1). */
  host?: string;
  /** Bind port (default 0 = ephemeral; CLI default 8792). */
  port?: number;
  /** Parent directory for artifact temp dirs (default os.tmpdir()). */
  artifactDir?: string;
  /** Max cached artifacts (default 16; oldest evicted). */
  maxArtifacts?: number;
  /** Max POST /api/artifacts body bytes (default 256 KiB). */
  maxBodyBytes?: number;
  /** Max artifact source bytes (default 64 KiB). */
  maxSourceBytes?: number;
  /** `nsh build` timeout (default 30s). */
  timeoutMs?: number;
  /** `nsh package` timeout (default 60s). */
  packageTimeoutMs?: number;
  /** Allowed parent origin for CORS (default http://127.0.0.1:8791; never credentials). */
  parentOrigin?: string;
  /** Explicitly allow parentOrigin "*" (default false; wildcard is rejected). */
  allowWildcardOrigin?: boolean;
  /** Injectable compiler/package functions for tests/instrumentation. */
  compileTsx?: (source: string, options?: { outRoot?: string; timeoutMs?: number; maxSourceBytes?: number }) => Promise<CompileResult>;
  packageTsx?: (source: string, options?: { outRoot?: string; timeoutMs?: number; maxSourceBytes?: number }) => Promise<PackageResult>;
}

export interface ArtifactServer {
  url: string;
  host: string;
  port: number;
  parentOrigin: string;
  artifacts: Map<string, ArtifactRecord>;
  stats: { compileCalls: number; packageCalls: number; cacheHits: number };
  compile(body: unknown): Promise<{ status: number; json: Record<string, unknown> }>;
  close(): Promise<void>;
}

/** SHA-256 hashes of every inline `<script>` block in an HTML document. */
export function computeInlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  SCRIPT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_TAG_RE.exec(html)) !== null) {
    const attrs = match[1] ?? "";
    const text = match[2] ?? "";
    if (SRC_ATTR_RE.test(attrs)) continue;
    const digest = createHash("sha256").update(text, "utf8").digest("base64");
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

/** Strict CSP for packaged artifact pages (cookie-less cross-origin iframe). */
export function buildArtifactCsp(inlineHashes: readonly string[]): string {
  const scriptSrc = ["'self'", "'wasm-unsafe-eval'", ...inlineHashes].join(" ");
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "frame-ancestors *",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}

/** Strict CSP used on artifact error responses when no artifact CSP applies. */
export const DEFAULT_ARTIFACT_CSP = buildArtifactCsp([]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanupDirBestEffort(dir: string | null | undefined): void {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort.
  }
}

function safeArtifactPath(webDir: string, rawRest: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawRest);
  } catch {
    return null;
  }
  if (decoded.length === 0) decoded = "index.html";
  if (decoded.includes("\0")) return null;
  if (decoded.includes("\\")) return null;
  if (decoded.startsWith("/")) return null;
  if (decoded.includes("..")) return null;
  const normalized = normalize(decoded);
  if (normalized === ".." || normalized.startsWith(".." + sep) || normalized.includes("/../")) {
    return null;
  }
  const root = resolve(webDir);
  const absolute = resolve(root, normalized);
  if (absolute !== root && !absolute.startsWith(root + sep)) return null;
  return absolute;
}

function artifactMime(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

async function readBodyBounded(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const contentLength = req.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: "Request body too large" };
    }
  }
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value;
      if (!value || value.length === 0) continue;
      total += value.length;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel failures.
        }
        return { ok: false, status: 413, error: "Request body too large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Could not read request body" };
  }
  return { ok: true, text: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8") };
}

function sumFileBytes(webDir: string, files: readonly string[]): number {
  let total = 0;
  for (const file of files) {
    try {
      total += statSync(join(webDir, file)).size;
    } catch {
      // Ignore vanished files.
    }
  }
  return total;
}

type CompileOutcome =
  | { ok: true; record: ArtifactRecord }
  | { ok: false; status: number; json: Record<string, unknown> };

export async function createArtifactServer(
  options: ArtifactServerOptions = {},
): Promise<ArtifactServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const maxArtifacts = Math.max(1, options.maxArtifacts ?? DEFAULT_MAX_ARTIFACTS);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxSourceBytes = options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
  const packageTimeoutMs = options.packageTimeoutMs ?? DEFAULT_PACKAGE_TIMEOUT_MS;
  const allowWildcardOrigin = options.allowWildcardOrigin === true;
  const configuredParentOrigin = options.parentOrigin ?? DEFAULT_PARENT_ORIGIN;
  let parentOrigin: string;
  if (configuredParentOrigin === "*") {
    if (!allowWildcardOrigin) {
      throw new Error('Wildcard parentOrigin "*" requires allowWildcardOrigin: true');
    }
    parentOrigin = "*";
  } else {
    let parsed: URL;
    try {
      parsed = new URL(configuredParentOrigin);
    } catch {
      throw new Error("Invalid parentOrigin");
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username.length > 0 ||
      parsed.password.length > 0
    ) {
      throw new Error("Invalid parentOrigin");
    }
    parentOrigin = parsed.origin;
  }
  const compileTsx = options.compileTsx ?? compileTsxArtifact;
  const packageTsx = options.packageTsx ?? packageTsxArtifact;

  const baseDir = options.artifactDir ? resolve(options.artifactDir) : tmpdir();
  mkdirSync(baseDir, { recursive: true });
  const serverRoot = mkdtempSync(join(baseDir, "iui-artifacts-"));
  const artifacts = new Map<string, ArtifactRecord>();
  const inFlight = new Map<string, Promise<CompileOutcome>>();
  const stats = { compileCalls: 0, packageCalls: 0, cacheHits: 0 };

  const requestOrigin = (req: Request): string | null => {
    const raw = req.headers.get("origin");
    if (raw === null) return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const isOriginAllowed = (origin: string | null): boolean => {
    if (origin === null) return true;
    if (parentOrigin === "*") return true;
    return origin === parentOrigin;
  };

  const originForbidden = (req: Request): boolean => {
    const origin = requestOrigin(req);
    return origin !== null && !isOriginAllowed(origin);
  };

  const corsHeaders = (req: Request): Record<string, string> => {
    const origin = requestOrigin(req);
    if (origin === null || !isOriginAllowed(origin)) return {};
    if (parentOrigin === "*") {
      return { "Access-Control-Allow-Origin": "*", Vary: "Origin" };
    }
    return {
      "Access-Control-Allow-Origin": parentOrigin,
      Vary: "Origin",
    };
  };

  const baseHeaders = (req: Request, extra?: Record<string, string>): Headers => {
    const headers = new Headers({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      ...corsHeaders(req),
    });
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        headers.set(key, value);
      }
    }
    return headers;
  };

  const jsonResponse = (
    req: Request,
    body: Record<string, unknown>,
    status: number,
    extra?: Record<string, string>,
  ): Response => {
    const headers = baseHeaders(req, {
      "Content-Type": "application/json; charset=utf-8",
      ...(extra ?? {}),
    });
    return new Response(JSON.stringify(body), { status, headers });
  };

  const textResponse = (
    req: Request,
    body: string,
    status: number,
    extra?: Record<string, string>,
  ): Response => {
    const headers = baseHeaders(req, {
      "Content-Type": "text/plain; charset=utf-8",
      ...(extra ?? {}),
    });
    return new Response(body, { status, headers });
  };

  const metaJson = (record: ArtifactRecord, cached: boolean): Record<string, unknown> => ({
    ok: true,
    id: record.id,
    bundleBytes: record.bundleBytes,
    bundleJsBytes: record.bundleJsBytes,
    warnings: record.warnings,
    cached,
    createdAt: record.createdAt,
    packageBytes: record.packageBytes,
    artifactUrl: `/artifact/${record.id}/`,
  });

  const runCompile = async (tsx: string, id: string): Promise<CompileOutcome> => {
    const compiled = await compileTsx(tsx, {
      outRoot: serverRoot,
      timeoutMs,
      maxSourceBytes,
    });
    if (!compiled.ok) {
      return {
        ok: false,
        status: 400,
        json: { ok: false, error: compiled.error, warnings: compiled.warnings },
      };
    }

    stats.packageCalls += 1;
    const packaged = await packageTsx(tsx, {
      outRoot: serverRoot,
      timeoutMs: packageTimeoutMs,
      maxSourceBytes,
    });
    if (!packaged.ok) {
      return {
        ok: false,
        status: 400,
        json: { ok: false, error: packaged.error, warnings: packaged.warnings },
      };
    }

    let inlineScriptHashes: string[];
    try {
      const indexHtml = readFileSync(join(packaged.webDir, "index.html"), "utf8");
      inlineScriptHashes = computeInlineScriptHashes(indexHtml);
    } catch {
      cleanupDirBestEffort(packaged.tempDir);
      return {
        ok: false,
        status: 400,
        json: { ok: false, error: "Artifact package is missing index.html" },
      };
    }
    const record: ArtifactRecord = {
      id,
      bundleBytes: compiled.bundleBytes,
      bundleJsBytes: compiled.bundleJsBytes ?? compiled.bundleBytes,
      packageBytes: sumFileBytes(packaged.webDir, packaged.files),
      warnings: [...compiled.warnings, ...packaged.warnings],
      createdAt: Date.now(),
      webDir: packaged.webDir,
      tempDir: packaged.tempDir,
      files: packaged.files,
      csp: buildArtifactCsp(inlineScriptHashes),
      inlineScriptHashes,
    };

    while (artifacts.size >= maxArtifacts) {
      let oldest: ArtifactRecord | null = null;
      for (const candidate of artifacts.values()) {
        if (!oldest || candidate.createdAt < oldest.createdAt) oldest = candidate;
      }
      if (!oldest) break;
      artifacts.delete(oldest.id);
      cleanupDirBestEffort(oldest.tempDir);
    }
    artifacts.set(id, record);
    return { ok: true, record };
  };

  const compileArtifact = async (
    body: unknown,
  ): Promise<{ status: number; json: Record<string, unknown> }> => {
    let tsx: unknown;
    if (typeof body === "string") {
      tsx = body;
    } else if (isPlainObject(body)) {
      tsx = body.tsx;
    } else {
      tsx = undefined;
    }
    if (typeof tsx !== "string" || tsx.trim().length === 0) {
      return { status: 400, json: { ok: false, error: "Artifact source is empty" } };
    }
    if (Buffer.byteLength(tsx, "utf8") > maxSourceBytes) {
      return { status: 400, json: { ok: false, error: "Artifact source too large" } };
    }
    const id = artifactIdForSource(tsx);
    const existing = artifacts.get(id);
    if (existing) {
      stats.cacheHits += 1;
      return { status: 200, json: metaJson(existing, true) };
    }

    const existingInFlight = inFlight.get(id);
    if (existingInFlight) {
      const outcome = await existingInFlight;
      if (!outcome.ok) return { status: outcome.status, json: outcome.json };
      stats.cacheHits += 1;
      return { status: 200, json: metaJson(outcome.record, true) };
    }

    stats.compileCalls += 1;
    const work = (async (): Promise<CompileOutcome> => {
      try {
        return await runCompile(tsx, id);
      } catch {
        return { ok: false, status: 400, json: { ok: false, error: "Artifact compile failed" } };
      }
    })();
    inFlight.set(id, work);
    try {
      const outcome = await work;
      if (!outcome.ok) return { status: outcome.status, json: outcome.json };
      return { status: 200, json: metaJson(outcome.record, false) };
    } finally {
      if (inFlight.get(id) === work) inFlight.delete(id);
    }
  };

  const serveArtifact = (
    req: Request,
    record: ArtifactRecord,
    subPath: string,
    method: string,
  ): Response => {
    let rest = subPath;
    if (rest.length === 0) rest = "index.html";
    let decodedForExt: string;
    try {
      decodedForExt = decodeURIComponent(rest);
    } catch {
      return textResponse(req, "Bad Request", 400, { "Content-Security-Policy": record.csp });
    }
    if (decodedForExt.toLowerCase().endsWith(".nshc")) {
      return textResponse(req, "Not Found", 404, { "Content-Security-Policy": record.csp });
    }
    const filePath = safeArtifactPath(record.webDir, rest);
    if (filePath === null) {
      return textResponse(req, "Bad Request", 400, { "Content-Security-Policy": record.csp });
    }
    let size = 0;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) throw new Error("not a file");
      size = stat.size;
    } catch {
      return textResponse(req, "Not Found", 404, { "Content-Security-Policy": record.csp });
    }
    const headers = baseHeaders(req, {
      "Content-Type": artifactMime(filePath),
      "Content-Length": String(size),
      "Content-Security-Policy": record.csp,
    });
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    const file = Bun.file(filePath);
    return new Response(file.stream(), { status: 200, headers });
  };

  const handleRequest = async (req: Request): Promise<Response> => {
    const method = req.method.toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      return textResponse(req, "Bad Request", 400);
    }
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      if (originForbidden(req)) {
        return jsonResponse(req, { ok: false, error: "Origin not allowed" }, 403);
      }
      const extra: Record<string, string> = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "0",
      };
      if (pathname.startsWith("/artifact/")) {
        extra["Content-Security-Policy"] = DEFAULT_ARTIFACT_CSP;
      }
      return new Response(null, { status: 204, headers: baseHeaders(req, extra) });
    }

    if (pathname === "/health") {
      if (method !== "GET" && method !== "HEAD") {
        return jsonResponse(req, { ok: false, error: "Method Not Allowed" }, 405, {
          Allow: "GET, HEAD",
        });
      }
      return jsonResponse(req, { ok: true }, 200);
    }

    if (pathname === "/api/artifacts") {
      if (originForbidden(req)) {
        return jsonResponse(req, { ok: false, error: "Origin not allowed" }, 403);
      }
      if (method !== "POST") {
        return jsonResponse(req, { ok: false, error: "Method Not Allowed" }, 405, {
          Allow: "POST",
        });
      }
      const contentType = (req.headers.get("content-type") ?? "").trim().toLowerCase();
      if (!contentType.startsWith("application/json")) {
        return jsonResponse(req, { ok: false, error: "Content-Type must be application/json" }, 415);
      }
      const rawBody = await readBodyBounded(req, maxBodyBytes);
      if (!rawBody.ok) {
        return jsonResponse(req, { ok: false, error: rawBody.error }, rawBody.status);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody.text);
      } catch {
        return jsonResponse(req, { ok: false, error: "Invalid JSON body" }, 400);
      }
      const result = await compileArtifact(parsed);
      return jsonResponse(req, result.json, result.status);
    }

    if (pathname.startsWith("/api/artifacts/")) {
      if (originForbidden(req)) {
        return jsonResponse(req, { ok: false, error: "Origin not allowed" }, 403);
      }
      if (method !== "GET" && method !== "HEAD") {
        return jsonResponse(req, { ok: false, error: "Method Not Allowed" }, 405, {
          Allow: "GET, HEAD",
        });
      }
      const id = pathname.slice("/api/artifacts/".length);
      if (id.includes("/")) {
        return jsonResponse(req, { ok: false, error: "Artifact not found" }, 404);
      }
      if (!isValidArtifactId(id)) {
        return jsonResponse(req, { ok: false, error: "Invalid artifact id" }, 400);
      }
      const record = artifacts.get(id);
      if (!record) {
        return jsonResponse(req, { ok: false, error: "Artifact not found" }, 404);
      }
      return jsonResponse(
        req,
        {
          ok: true,
          id: record.id,
          bundleBytes: record.bundleBytes,
          bundleJsBytes: record.bundleJsBytes,
          warnings: record.warnings,
          createdAt: record.createdAt,
          packageBytes: record.packageBytes,
          artifactUrl: `/artifact/${record.id}/`,
        },
        200,
      );
    }

    if (pathname.startsWith("/artifact/")) {
      if (method !== "GET" && method !== "HEAD") {
        return textResponse(req, "Method Not Allowed", 405, {
          Allow: "GET, HEAD",
          "Content-Security-Policy": DEFAULT_ARTIFACT_CSP,
        });
      }
      const remainder = pathname.slice("/artifact/".length);
      const slash = remainder.indexOf("/");
      const id = slash < 0 ? remainder : remainder.slice(0, slash);
      const subPath = slash < 0 ? null : remainder.slice(slash + 1);
      if (!isValidArtifactId(id)) {
        return textResponse(req, "Invalid artifact id", 400, {
          "Content-Security-Policy": DEFAULT_ARTIFACT_CSP,
        });
      }
      const record = artifacts.get(id);
      if (!record) {
        return textResponse(req, "Artifact not found", 404, {
          "Content-Security-Policy": DEFAULT_ARTIFACT_CSP,
        });
      }
      if (subPath === null) {
        return new Response(null, {
          status: 302,
          headers: baseHeaders(req, {
            Location: `/artifact/${id}/`,
            "Content-Security-Policy": record.csp,
          }),
        });
      }
      return serveArtifact(req, record, subPath, method);
    }

    return textResponse(req, "Not Found", 404, {
      "Content-Security-Policy": DEFAULT_ARTIFACT_CSP,
    });
  };

  const server = Bun.serve({
    hostname: host,
    port,
    fetch: handleRequest,
  });
  const actualPort = server.port ?? port;
  const url = `http://${host}:${actualPort}`;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await server.stop(true);
    } catch {
      // Ignore stop races.
    }
    for (const record of artifacts.values()) {
      cleanupDirBestEffort(record.tempDir);
    }
    artifacts.clear();
    cleanupDirBestEffort(serverRoot);
  };

  return {
    url,
    host,
    port: actualPort,
    parentOrigin,
    artifacts,
    stats,
    compile: compileArtifact,
    close,
  };
}

function parseArg(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const value = args[index + 1];
  return typeof value === "string" ? value : undefined;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const portArg = parseArg(args, "--port");
  const parsedPort = portArg === undefined ? DEFAULT_ARTIFACT_PORT : Number(portArg);
  const host = parseArg(args, "--host") ?? "127.0.0.1";
  const artifactDir = parseArg(args, "--artifact-dir");
  const parentOrigin = parseArg(args, "--parent-origin") ?? DEFAULT_PARENT_ORIGIN;
  const allowWildcardOrigin = args.includes("--allow-wildcard-origin");
  const handle = await createArtifactServer({
    host,
    port: Number.isFinite(parsedPort) ? parsedPort : DEFAULT_ARTIFACT_PORT,
    artifactDir,
    parentOrigin,
    allowWildcardOrigin,
  });
  process.stdout.write(
    `${JSON.stringify({ ok: true, url: handle.url, host: handle.host, port: handle.port, parentOrigin: handle.parentOrigin })}\n`,
  );
  const shutdown = (): void => {
    void handle.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
