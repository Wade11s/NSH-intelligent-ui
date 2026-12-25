/**
 * Pure `WebView` prop builder for the host-opt-in `mode="webview"` path of
 * the `<Html>` escape hatch (SPEC §4.2 rule 4).
 *
 * Every returned prop is grounded in `lab/.nsh/types/nsh`:
 * - `html`: strict CSP document wrapping the sanitized fragment.
 * - `javaScriptEnabled: false` (scripts off by default).
 * - `incognito: true` (per-web-view website data; see platform caveats).
 * - `allowNavigation`: host patterns (`[]` refuses every web page per
 *   `WebViewHostProps.allowNavigation` docs).
 * - no `baseUrl` key at all (host base URLs are never passed).
 * - `onError`: only forwards access-denied / feature-unavailable failures so
 *   the component can fall back to sanitized HTML without retry loops.
 */

import type { WebViewProps } from "nsh";
import { sanitizeHtmlForTextView } from "./sanitize";

/** Strict CSP used by `mode="webview"` documents (scripts/network off). */
export const STRICT_WEBVIEW_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "connect-src 'none'",
  "img-src https:",
  "style-src 'unsafe-inline'",
  "font-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Wrap a sanitized HTML fragment in a UTF-8 document with strict CSP meta. */
export function buildStrictCspDocument(html: unknown): string {
  const body = typeof html === "string" ? html : "";
  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${STRICT_WEBVIEW_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
  ].join("");
}

function originToHostPattern(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim().toLowerCase();
  if (value.length === 0) return undefined;
  const scheme = value.indexOf("://");
  if (scheme >= 0) {
    value = value.slice(scheme + 3);
  }
  const slash = value.indexOf("/");
  if (slash >= 0) value = value.slice(0, slash);
  if (value.indexOf("@") >= 0) return undefined;
  // Strip a numeric port; host patterns do not carry ports.
  value = value.replace(/:\d+$/, "");
  if (value.length === 0) return undefined;
  // Accept host name, `*.domain` wildcard, or the explicit `*` pattern from
  // `WebViewHostProps.allowNavigation`; reject anything else.
  if (!/^(\*|\*\.[a-z0-9.-]+|[a-z0-9.-]+)$/.test(value)) return undefined;
  return value;
}

/**
 * Normalize host-provided origins into `allowNavigation` host patterns.
 * Empty/omitted input returns `[]`, which refuses every web page.
 */
export function normalizeAllowedOrigins(
  origins: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(origins)) return [];
  const result: string[] = [];
  for (const origin of origins) {
    const pattern = originToHostPattern(origin);
    if (pattern !== undefined && result.indexOf(pattern) < 0) {
      result.push(pattern);
    }
  }
  return result;
}

/** Host-opt-in gate for `mode="webview"`: requests fall back to `html`. */
export function resolveHtmlMode(
  requested: unknown,
  allowWebview: boolean,
): { mode: "html" | "webview"; downgraded: boolean } {
  if (requested === "webview") {
    if (allowWebview === true) return { mode: "webview", downgraded: false };
    return { mode: "html", downgraded: true };
  }
  return { mode: "html", downgraded: false };
}

/** Error codes that mean this platform/app cannot show a WebView at all. */
export function isWebviewUnavailableError(code: unknown): boolean {
  return (
    code === "ERR_ACCESS_DENIED" ||
    code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM"
  );
}

export interface BuildWebviewPropsInput {
  /** Raw HTML fragment; sanitized again before wrapping in the CSP doc. */
  html: unknown;
  /** Host-allowed origins; empty/omitted becomes `allowNavigation: []`. */
  allowedOrigins?: readonly string[] | null;
  /** Called only for `ERR_ACCESS_DENIED` / feature-unavailable errors. */
  onError?: (event: { message: string; code?: string }) => void;
}

/**
 * Build the exact `WebView` props for host-gated `mode="webview"`.
 * Deliberately omits `baseUrl`, `src`, `allowOrigin`, `injectedJavaScript`,
 * `injectedJavaScriptBeforeContentLoaded`, and `userAgent`.
 */
export function buildWebviewProps(input: BuildWebviewPropsInput): WebViewProps {
  const sanitized = sanitizeHtmlForTextView(input.html);
  const allowNavigation = normalizeAllowedOrigins(input.allowedOrigins);
  const callback = input.onError;
  const onError = (event: { message: string; code?: string }): void => {
    if (!isWebviewUnavailableError(event?.code)) return;
    if (typeof callback === "function") {
      try {
        callback(event);
      } catch {
        // Host callbacks must never break rendering.
      }
    }
  };
  return {
    html: buildStrictCspDocument(sanitized),
    javaScriptEnabled: false,
    incognito: true,
    allowNavigation,
    onError,
  };
}
