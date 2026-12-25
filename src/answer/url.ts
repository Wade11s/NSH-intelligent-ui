/**
 * URL allowlist helpers for links and images (SPEC §4.2 rule 3).
 *
 * Pure string validation only: no network requests are made here.
 */

const LINK_SCHEMES: readonly string[] = ["https", "mailto"];
const SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/;

export function normalizeUrl(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Lowercased URL scheme, or undefined for relative/anchor URLs. */
export function urlScheme(url: string): string | undefined {
  const match = SCHEME_PATTERN.exec(url);
  return match === null ? undefined : match[1].toLowerCase();
}

/** Anchors (`#heading`) stay inside the document and open nothing. */
export function isDocumentAnchor(url: string): boolean {
  return url.charAt(0) === "#";
}

/** Links: only `https:` and `mailto:` by default (SPEC §4.2). */
export function isAllowedLinkUrl(url: string): boolean {
  const scheme = urlScheme(url);
  return scheme !== undefined && LINK_SCHEMES.indexOf(scheme) >= 0;
}

interface ParsedHttpUrl {
  readonly protocol: string;
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
}

function parseHttpUrl(url: string): ParsedHttpUrl | undefined {
  if (typeof url !== "string" || url.length === 0) return undefined;
  try {
    const parsed = new URL(url);
    return {
      protocol: parsed.protocol.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
      username: parsed.username,
      password: parsed.password,
      port: parsed.port,
    };
  } catch {
    return undefined;
  }
}

function stripTrailingDot(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

function isValidPort(port: string): boolean {
  if (port === "") return true;
  if (!/^\d{1,5}$/.test(port)) return false;
  const numeric = Number(port);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 65535;
}

function isLoopbackHostname(hostname: string): boolean {
  const host = stripTrailingDot(hostname);
  if (host === "localhost") return true;
  if (host === "[::1]" || host === "::1") return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const octet = Number(part);
    if (!Number.isFinite(octet) || octet < 0 || octet > 255) return false;
  }
  return true;
}

function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const host = stripTrailingDot(hostname.toLowerCase());
  const raw =
    typeof pattern === "string" ? stripTrailingDot(pattern.trim().toLowerCase()) : "";
  if (raw.length === 0 || host.length === 0) return false;
  if (raw.slice(0, 2) === "*.") {
    const base = raw.slice(2);
    if (base.length === 0) return false;
    return host.length > base.length + 1 && host.endsWith(`.${base}`);
  }
  return host === raw;
}

/**
 * Images: `https:` only when the hostname matches `allowedHosts` (exact host
 * or `*.example.com` wildcard; empty by default), plus loopback `http://`
 * (`localhost`, `127.0.0.0/8`, `[::1]`) for local development. Userinfo,
 * non-numeric/out-of-range ports and malformed URLs are always rejected.
 */
export function isAllowedImageUrl(
  url: string,
  allowedHosts: readonly string[] = [],
): boolean {
  const parsed = parseHttpUrl(url);
  if (parsed === undefined) return false;
  if (parsed.username.length > 0 || parsed.password.length > 0) return false;
  if (!isValidPort(parsed.port)) return false;
  const hostname = stripTrailingDot(parsed.hostname);
  if (hostname.length === 0) return false;
  if (parsed.protocol === "http:") {
    return isLoopbackHostname(hostname);
  }
  if (parsed.protocol === "https:") {
    if (!Array.isArray(allowedHosts)) return false;
    for (const pattern of allowedHosts) {
      if (hostMatchesPattern(hostname, pattern)) return true;
    }
    return false;
  }
  return false;
}

export function shortenUrl(url: string, max = 160): string {
  return url.length <= max ? url : `${url.slice(0, max)}…`;
}
