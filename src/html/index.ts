/**
 * Host-gated `<Html>` escape hatch subpath (`nsh-intelligent-ui/html`).
 *
 * P0 keeps `Html` out of `builtinComponents()` and the default prompt
 * vocabulary; hosts opt in explicitly through `<IntelligentAnswer
 * components={...} />`.
 */

export type {
  HtmlComponentOptions,
  HtmlComponentProps,
  HtmlComponentRegistration,
  HtmlMode,
} from "./types";
export {
  MAX_HTML_CHARS,
  clampHtmlInput,
  decodeHtmlEntities,
  isSafeHtmlUrl,
  resolveHtmlInput,
  sanitizeHtmlForTextView,
} from "./sanitize";
export {
  STRICT_WEBVIEW_CSP,
  buildStrictCspDocument,
  buildWebviewProps,
  isWebviewUnavailableError,
  normalizeAllowedOrigins,
  resolveHtmlMode,
  type BuildWebviewPropsInput,
} from "./webview-props";
export {
  createHtmlComponent,
  createHtmlComponents,
  createHtmlRegistration,
  htmlComponent,
  htmlEscapeComponent,
  htmlEscapeComponents,
  htmlEscapeSpec,
} from "./html";
