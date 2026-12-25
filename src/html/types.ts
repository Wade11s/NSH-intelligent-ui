/**
 * Types for the host-gated `<Html>` escape hatch (SPEC §4.2 rule 4).
 *
 * P0 does not register `Html` in the default built-in component map or the
 * model prompt. A host opts in explicitly by passing a registration built from
 * this module to `<IntelligentAnswer components={...} />`.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import type { HostComponentImpl } from "../answer/types";

/** Rendering modes supported by the host-gated `Html` component. */
export type HtmlMode = "html" | "webview";

/** Host-controlled options for `createHtmlComponent` (never model props). */
export interface HtmlComponentOptions {
  /**
   * Allow `mode="webview"`. Default false: a model request for `webview`
   * falls back to sanitized `TextView` html mode with a diagnostic.
   */
  allowWebview?: boolean;
  /**
   * Optional host allowlist used to derive `allowNavigation` host patterns
   * for `WebView` (`https://example.com`, `*.example.com`, or a bare host).
   * Empty/omitted means `allowNavigation: []` (every web page refused).
   */
  allowedWebviewOrigins?: readonly string[];
  /**
   * Host callback for `https:` / `mailto:` link presses inside the rendered
   * HTML. When omitted, safe links are ignored (never auto-opened).
   */
  onOpenUrl?: (url: string) => void;
  /** Maximum HTML input characters before truncation (default 32768). */
  maxHtmlChars?: number;
}

/** Runtime props a host component implementation may receive. */
export interface HtmlComponentProps {
  /** HTML fragment content (primary prop). */
  html?: unknown;
  /** Alias for `html` when `html` is empty/absent. */
  content?: unknown;
  /** Requested mode (`html` default; `webview` needs host opt-in). */
  mode?: unknown;
  /** Stable node id/key injected by the answer runtime. */
  id?: unknown;
  key?: unknown;
  /** Diagnostic reporter injected by the answer runtime. */
  reportDiagnostic?: unknown;
  [name: string]: unknown;
}

/** Full registration object for `components={{ Html: ... }}`. */
export interface HtmlComponentRegistration {
  spec: ComponentSpec;
  impl: HostComponentImpl;
}
