/** NSH-intelligent-ui: iui/1 protocol and runtime (see docs/SPEC.md). */
export const PROTOCOL_VERSION = "iui/1";

export * from "./protocol/index";
export * from "./expr/index";
export * from "./logic/index";
export * from "./store/index";
export * from "./stream/index";
export * from "./answer/index";
export {
  PROMPT_VERSION,
  BUILTIN_COMPONENT_NAMES,
  BUILTIN_EXAMPLES,
  builtinSpecs,
  builtinSpecMap,
  buildSystemPrompt,
  checkAnswer,
  runCheckCli,
  type CheckAnswerOptions,
  type CheckAnswerResult,
  type CheckAnswerStats,
  type CheckAnswerBudget,
  type CheckCliIo,
  type CheckCliResult,
  type PromptExample,
  type PromptToolSpec,
  type PromptToolsInput,
  type SystemPromptOptions,
} from "./prompt/index";

// Built-in answer-ui library (SPEC §5): default registration map, component
// implementations, per-group maps/specs and Canvas recorder helpers.
export * from "./ui/index";

// Theme ecosystem adapter interface (token contract + component overrides).
export * from "./theme/index";

// Host-gated HTML escape hatch (SPEC §4.2 rule 4, Future/M5). Never part of
// the default builtinComponents() map or model prompt; hosts opt in.
export {
  MAX_HTML_CHARS,
  STRICT_WEBVIEW_CSP,
  buildStrictCspDocument,
  buildWebviewProps,
  clampHtmlInput,
  createHtmlComponent,
  createHtmlComponents,
  createHtmlRegistration,
  decodeHtmlEntities,
  htmlComponent,
  htmlEscapeComponent,
  htmlEscapeComponents,
  htmlEscapeSpec,
  isSafeHtmlUrl,
  isWebviewUnavailableError,
  normalizeAllowedOrigins,
  resolveHtmlInput,
  resolveHtmlMode,
  sanitizeHtmlForTextView,
  type BuildWebviewPropsInput,
  type HtmlComponentOptions,
  type HtmlComponentProps,
  type HtmlComponentRegistration,
  type HtmlMode,
} from "./html/index";
