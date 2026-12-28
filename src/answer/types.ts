/**
 * Public and internal types for the `<IntelligentAnswer>` assembly layer
 * (SPEC §7.1).
 */

import type { JSX, ViewStyle } from "nsh";
import type { ComponentSpec, ComponentRegistration } from "../protocol/component-spec";
import type { Diagnostic, DiagnosticCode } from "../protocol/diagnostics";
import type { ActionEvent, ActionTool } from "../expr/action";
import type { LogicBudgetOptions } from "../logic/budget";
import type { AnswerStore } from "../store/answer-store";
import type { AnswerThemeAdapter } from "../theme";

/** Host tool used by client `source`/`call` actions (SPEC §3.6). */
export type ToolFn = ActionTool;

/**
 * Host component implementation. Props are evaluated, reactive getters plus
 * the runtime props described in SPEC §3.7 (`data`, `state`, `key`, `id`,
 * `children`). Implementations are called once as NSH components.
 */
export type HostComponentImpl = (props: Record<string, any>) => unknown;

/** Host component registration with its prompt/diagnostic spec. */
export interface HostComponentRegistration {
  spec: ComponentSpec<any>;
  impl?: HostComponentImpl;
}

export type ComponentsInput = Record<
  string,
  HostComponentImpl | HostComponentRegistration | ComponentRegistration<any>
>;

/** Options for the answer-scoped Canvas draw runner runtime prop. */
export interface CanvasRunnerOptions {
  /** Node key used in diagnostics. */
  key?: string;
  /** Attribute used in diagnostics (default "draw"). */
  attr?: string;
  /** Optional per-call Canvas op budget override (hard-capped at 500). */
  maxCanvasOps?: number;
  /** Optional per-call logic budget override. */
  budget?: LogicBudgetOptions;
}

/** Result of running one logic function in Canvas draw mode. */
export interface CanvasRunnerResult {
  ok: boolean;
  /** Raw commands emitted by the interpreter (validated by the recorder). */
  commands: readonly unknown[];
  diagnostics: Diagnostic[];
  error?: { code: DiagnosticCode; message: string; detail?: unknown };
}

/**
 * Answer-scoped Canvas draw runner passed to host components as the
 * `runCanvasDraw` runtime prop. Enforces `allowLogic`, invokes the answer's
 * `LogicRuntime` in Canvas draw mode against the answer store, and reports
 * diagnostics through the answer store's bounded collector.
 */
export type CanvasRunner = (
  name: string,
  args: readonly unknown[],
  options?: CanvasRunnerOptions,
) => CanvasRunnerResult;

/** Reactive source: a string, a signal-like accessor, or a plain accessor. */
export type AnswerSource = string | (() => string);

export interface IntelligentAnswerProps {
  /** Raw IUI Markdown text or a reactive accessor returning it. */
  source: AnswerSource;
  /** True while the answer is still streaming (default false). */
  streaming?: boolean;
  /** Optional host-owned store; created and disposed by the component when omitted. */
  store?: AnswerStore;
  /** Host component implementations / registrations keyed by PascalCase name. */
  components?: ComponentsInput;
  /**
   * Optional NSH theme ecosystem adapter. Its component overrides apply below
   * the host `components` map; apply its token layer with
   * `resolveAnswerTheme()` / `setTheme()` or merge into `nsh.json`.
   */
  themeAdapter?: AnswerThemeAdapter;
  /**
   * Client-side tools for `call(...)` actions and client `source` fetching
   * (SPEC §3.6). When provided and no SourceScheduler is attached to `store`,
   * `<IntelligentAnswer>` attaches a built-in client `ClientSourceScheduler`.
   */
  tools?: Record<string, ToolFn>;
  /**
   * Host allowlist for remote `https:` images (exact host or `*.example.com`
   * wildcard). Empty by default: remote https images are blocked unless the
   * host configures them. Loopback `http://` images remain allowed for local
   * development; userinfo and malformed URLs are always rejected.
   */
  allowedImageHosts?: readonly string[];
  /**
   * True when data patches arrive from a server scheduler: client auto-fetch
   * skips server-safe `source` args and never fetches ids already patched by a
   * server `answer.patch` frame. Runtime-state/data args the server skips are
   * still fetched on the client per SPEC §7.3. Default undefined (client mode
   * fetches source nodes directly unless server-patched/pre-populated).
   */
  serverManaged?: boolean;
  /** Allow inline `{expr}` interpolation (default true). */
  allowInlineExpressions?: boolean;
  /** Allow `logic` blocks and Canvas draw functions (default true). */
  allowLogic?: boolean;
  /** Host event callback for `emit(...)` actions. */
  onEvent?: (event: ActionEvent) => void | Promise<void>;
  /** Link click callback, called only for allowlisted URL schemes. */
  onOpenUrl?: (url: string) => void;
  /** Diagnostic callback for lexer, dispatcher, expression and store diagnostics. */
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  /** Root container layout class (host-controlled, never model-controlled). */
  class?: string;
  /** Root container layout style (host-controlled, never model-controlled). */
  style?: ViewStyle;
}

/** Runtime props injected into host component implementations (SPEC §3.7). */
export interface AnswerComponentRuntimeProps {
  /** Reactive accessor for this node's data slot / explicit data prop. */
  data: () => unknown;
  /** Answer-scoped state API (SPEC §3.5). */
  state: AnswerStore["stateApi"];
  /** Stable node key. */
  key: string;
  /** Stable node id (same as key). */
  id: string;
  /** Container children rendered as a nested TextView sharing the dispatcher. */
  children?: JSX.Element;
  /** Reactive accessor for the answer's logic table revision (Canvas redraw). */
  logicVersion?: () => number;
  /** Answer-scoped Canvas draw runner (Canvas draw mode, allowLogic-guarded). */
  runCanvasDraw?: CanvasRunner;
  /** Report a diagnostic through the answer store's bounded collector. */
  reportDiagnostic?: (diagnostic: Diagnostic) => void;
}
