/** HTTP/CORS/body helpers shared by the local gateway endpoints. */

export const LOCAL_ORIGIN_RE =
  /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

export function isAllowedOrigin(origin: string | null | undefined): boolean {
  return typeof origin === "string" && LOCAL_ORIGIN_RE.test(origin);
}

/** Parse `hostname[:port]` / `[ipv6][:port]` authority and return lowercase hostname. */
function authorityHostname(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value.length === 0 || /[\s/@\\?#%]/.test(value)) return null;
  if (value === "::1") return value;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    if (end < 0) return null;
    const hostname = value.slice(1, end);
    const rest = value.slice(end + 1);
    if (rest.length > 0) {
      if (!/^:\d{1,5}$/.test(rest) || Number(rest.slice(1)) > 65535) return null;
    }
    return hostname;
  }
  const colon = value.indexOf(":");
  if (colon < 0) return value;
  if (value.indexOf(":", colon + 1) >= 0) return null;
  const portText = value.slice(colon + 1);
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) return null;
  return value.slice(0, colon);
}

/**
 * Reject DNS-rebinding `Host` headers on loopback-bound control endpoints.
 * Loopback names (`127.0.0.1`, `localhost`, `[::1]`) and an explicitly configured
 * non-wildcard bind host are accepted. Missing `Host` (synthetic `Request`) falls
 * back to the request URL's own hostname.
 */
export function isAllowedRequestHost(
  request: Request,
  configuredHost?: string,
): boolean {
  const header = request.headers.get("host");
  let hostname: string | null;
  if (header === null || header.trim().length === 0) {
    try {
      hostname = new URL(request.url).hostname.toLowerCase();
      if (hostname.startsWith("[") && hostname.endsWith("]")) {
        hostname = hostname.slice(1, -1);
      }
    } catch {
      return false;
    }
  } else {
    hostname = authorityHostname(header);
  }
  if (hostname === null) return false;
  if (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1") {
    return true;
  }
  const configured = (configuredHost ?? "").trim().toLowerCase();
  if (configured.length > 0 && configured !== "0.0.0.0" && configured !== "::") {
    return hostname === configured;
  }
  return false;
}

/** `Content-Type` media type must be exactly `application/json` (params allowed). */
export function isJsonContentType(request: Request): boolean {
  const header = request.headers.get("content-type");
  if (header === null) return false;
  return header.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

export function isCrossSiteFetch(request: Request): boolean {
  return request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site";
}

/**
 * CSRF guard for unsafe (`POST`) local endpoints. Browsers always attach `Origin`
 * to cross-site POSTs; native loopback clients omit `Origin` and remain allowed.
 */
export function isAllowedUnsafeRequest(
  request: Request,
  allowCrossSite = false,
): boolean {
  if (allowCrossSite) return true;
  const origin = request.headers.get("origin");
  if (origin !== null && !isAllowedOrigin(origin)) return false;
  if (isCrossSiteFetch(request)) return false;
  return true;
}

export function corsHeadersFor(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin as string,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
  };
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(
  request: Request | null,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...(request !== null ? corsHeadersFor(request) : {}),
    ...extraHeaders,
  };
  let body: string;
  try {
    body = JSON.stringify(data);
  } catch {
    body = JSON.stringify({ ok: false, error: "serialization_error" });
  }
  return new Response(body, { status, headers });
}

export function errorResponse(
  request: Request | null,
  status: number,
  code: string,
  message: string,
): Response {
  return jsonResponse(
    request,
    { ok: false, error: code, message },
    status,
  );
}

export function preflightResponse(request: Request): Response {
  const origin = request.headers.get("origin");
  if (origin === null) {
    return new Response(null, { status: 204 });
  }
  if (!isAllowedOrigin(origin)) {
    return errorResponse(
      request,
      403,
      "cors_forbidden",
      "Origin is not allowed",
    );
  }
  return new Response(null, {
    status: 204,
    headers: corsHeadersFor(request),
  });
}

export function sseHeadersFor(request: Request): Record<string, string> {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...corsHeadersFor(request),
  };
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read a request body with a hard byte cap (throws 413 when exceeded). */
export async function readBodyBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpError(413, "E_BODY_TOO_LARGE", "Request body too large");
    }
  }
  if (request.body === null || request.body === undefined) {
    return new Uint8Array(0);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel failures.
        }
        throw new HttpError(413, "E_BODY_TOO_LARGE", "Request body too large");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release failures.
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const bytes = await readBodyBytes(request, maxBytes);
  if (bytes.byteLength === 0) {
    throw new HttpError(400, "E_BAD_REQUEST", "Request body must be JSON");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HttpError(400, "E_BAD_REQUEST", "Request body must be UTF-8 JSON");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "E_BAD_REQUEST", "Invalid JSON request body");
  }
}

/** Read at most `maxBytes` from a Response body as UTF-8 text. */
export async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
): Promise<string> {
  if (response.body === null || response.body === undefined) {
    try {
      const text = await response.text();
      return text.length > maxBytes ? text.slice(0, maxBytes) : text;
    } catch {
      return "";
    }
  }
  const reader = response.body.getReader();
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
    // Return whatever was read so far.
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
