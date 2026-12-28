/**
 * `<IntelligentAnswer>` assembly and render dispatch (SPEC §7.1, §3.3, §3.7,
 * §3.8).
 *
 * Pipeline: `source` -> `StreamLexer` -> `TextView` with `mdx: true` and a
 * `renderCustom` dispatcher. No dynamic code: expression attributes and inline
 * expressions run only through the IU-Expr AST evaluator, and event props run
 * only through the IU-Action executor in `AnswerStore`.
 */

import {
  cleanup,
  computed,
  effect,
  ErrorBoundary,
  Image,
  signal,
  Text,
  View,
  type Accessor,
  type JSX,
} from "nsh";
import {
  TextView,
  type MarkdownExtension,
  type TextViewBlock,
  type TextViewClasses,
  type TextViewCustomNode,
  type TextViewImage,
  type TextViewImageContext,
  type TextViewInline,
  type TextViewLinkPressEvent,
} from "nsh/base";

import {
  type ComponentSpec,
  type EventSpec,
  matchesPropType,
  type PropSpec,
} from "../protocol/component-spec";
import {
  createDiagnostic,
  type Diagnostic,
  E_COMPONENT_THREW,
  E_LOGIC_PARSE,
  W_CANVAS_INVALID,
  W_INVALID_ACTION,
  W_LOGIC_ERROR,
  W_PROP_TYPE,
  W_UNKNOWN_COMPONENT,
  W_URL_BLOCKED,
} from "../protocol/diagnostics";
import { ComponentRegistry } from "../protocol/registry";
import type {
  ActionEvent,
  ActionFunction,
  ActionPlan,
} from "../expr/action";
import {
  evaluateExpressionResult,
  evaluateSource,
  type ExprCallable,
} from "../expr/evaluator";
import {
  createLogicActionFunctions,
  extractLogicFences,
  LogicRuntime,
} from "../logic";
import { isValidStateKey } from "../expr/security";
import {
  createAnswerStore,
  type AnswerStore,
} from "../store/answer-store";
import { ClientSourceScheduler } from "../store/source";
import {
  type AttrPlan,
  type NodePlan,
  StreamLexer,
  type StreamLexerSnapshot,
} from "../stream/stream-lexer";
import { builtinComponents } from "../ui/builtin-components";
import { answerThemeComponents } from "../ui/theme";
import { ChartImpl } from "../ui/chart";
import type {
  AnswerSource,
  CanvasRunner,
  HostComponentImpl,
  IntelligentAnswerProps,
  ToolFn,
} from "./types";
import {
  isAllowedImageUrl,
  isAllowedLinkUrl,
  isDocumentAnchor,
  normalizeUrl,
  shortenUrl,
} from "./url";

// ---------------------------------------------------------------------------
// Internal runtime
// ---------------------------------------------------------------------------

interface InlineDataContext {
  key?: string;
  data?: () => unknown;
}

interface AnswerRuntime {
  store: AnswerStore;
  getSpec(name: string): ComponentSpec | undefined;
  getImpl(name: string): HostComponentImpl | undefined;
  snapshot: Accessor<StreamLexerSnapshot>;
  isStreaming: Accessor<boolean>;
  allowInlineExpressions: boolean;
  allowLogic: boolean;
  logic: LogicRuntime;
  logicVersion: Accessor<number>;
  logicExprFunctions(): Record<string, ExprCallable>;
  logicActionFunctions(): Record<string, ActionFunction>;
  runCanvasDraw: CanvasRunner;
  reportDiagnostic(diagnostic: Diagnostic): void;
  renderCustom(
    node: TextViewCustomNode,
    surfaceTone?: () => string,
    inlineData?: InlineDataContext,
  ): JSX.Element;
  extensions: MarkdownExtension[];
  onLinkPress(event: TextViewLinkPressEvent): void;
  allowedImageHosts?: readonly string[];
  renderImage(image: TextViewImage, context: TextViewImageContext): JSX.Element;
  onEvent?: (event: ActionEvent) => void | Promise<void>;
  tools?: Record<string, ToolFn>;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "unknown error";
}

/**
 * Normalized Markdown safe to hand to TextView. When a budget stop truncated
 * parsing, StreamLexer keeps the remaining raw tail as plain text; escape any
 * raw `<` there except the internal `<IUINode>` / `<IUIGroup>` markers so the
 * tail stays inert text instead of confusing TextView's tag parser (and never
 * leaks internal markers as raw output).
 */
function renderableNormalized(snapshot: StreamLexerSnapshot): string {
  const start = snapshot.truncatedTailStart;
  if (start === undefined) return snapshot.normalized;
  const end = snapshot.truncatedTailEnd ?? snapshot.normalized.length;
  if (end <= start) return snapshot.normalized;
  const prefix = snapshot.normalized.slice(0, start);
  const tail = snapshot.normalized.slice(start, end);
  const suffix = snapshot.normalized.slice(end);
  // Escape only the raw unparsed tail so raw tags stay inert text and collapse
  // blank lines only inside it (validated prefix/suffix — code fences, math,
  // inline expressions, block blank-line separators — stay untouched).
  const safeTail = tail
    .replace(/</g, "&lt;")
    .replace(/\n[ \t]*\n+/g, "\n");
  return prefix + safeTail + suffix;
}

function valueToText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ---------------------------------------------------------------------------
// Permissive spec for implementation-only host components
// ---------------------------------------------------------------------------

const EVENT_NAME_PATTERN = /^on[A-Z][A-Za-z0-9]*$/;

function permissivePropsProxy(): Record<string, PropSpec> {
  const target: Record<string, PropSpec> = Object.create(null);
  return new Proxy(target, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (
        property === "constructor" ||
        property === "__proto__" ||
        property === "then" ||
        property === "toJSON"
      ) {
        return undefined;
      }
      return { type: "json" } as PropSpec;
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property !== "string") return undefined;
      if (
        property === "constructor" ||
        property === "__proto__" ||
        property === "then" ||
        property === "toJSON"
      ) {
        return undefined;
      }
      return {
        value: { type: "json" } as PropSpec,
        enumerable: true,
        configurable: true,
        writable: true,
      };
    },
    ownKeys() {
      return [];
    },
  });
}

function permissiveEventsProxy(): Record<string, EventSpec> {
  const target: Record<string, EventSpec> = Object.create(null);
  return new Proxy(target, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      return EVENT_NAME_PATTERN.test(property) ? {} : undefined;
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property !== "string") return undefined;
      if (!EVENT_NAME_PATTERN.test(property)) return undefined;
      return {
        value: {} as EventSpec,
        enumerable: true,
        configurable: true,
        writable: true,
      };
    },
    ownKeys() {
      return [];
    },
  });
}

function createPermissiveSpec(name: string): ComponentSpec {
  return {
    name,
    summary: `Host component ${name}`,
    props: permissivePropsProxy(),
    events: permissiveEventsProxy(),
    binding: true,
    source: true,
  };
}

/** Key is the authoritative component name; align a mismatched spec.name. */
function alignSpecName(spec: unknown, name: string): ComponentSpec | undefined {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    return undefined;
  }
  try {
    const record = spec as Record<string, unknown>;
    if (record.name === name) return spec as ComponentSpec;
    return { ...record, name } as unknown as ComponentSpec;
  } catch {
    return undefined;
  }
}

function specPropsOf(
  spec: ComponentSpec | undefined,
): Record<string, PropSpec> | undefined {
  if (spec === undefined) return undefined;
  try {
    const props = (spec as { props?: unknown }).props;
    return props !== null && typeof props === "object" && !Array.isArray(props)
      ? (props as Record<string, PropSpec>)
      : undefined;
  } catch {
    return undefined;
  }
}

function specEventsOf(
  spec: ComponentSpec | undefined,
): Record<string, EventSpec> | undefined {
  if (spec === undefined) return undefined;
  try {
    const events = (spec as { events?: unknown }).events;
    return events !== null && typeof events === "object" && !Array.isArray(events)
      ? (events as Record<string, EventSpec>)
      : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Small presentational components
// ---------------------------------------------------------------------------

function StreamingCaret() {
  return <View class="h-4 w-0.5 rounded-sm bg-muted-foreground" />;
}

function FallbackCard() {
  return (
    <View class="rounded-(--radius) border border-border bg-muted p-3">
      <Text class="text-sm text-muted-foreground">
        This interactive content is unavailable
      </Text>
    </View>
  );
}

function PlaceholderCard(props: { text: string }) {
  return (
    <View class="rounded-(--radius) border border-border bg-muted p-3">
      <Text class="text-sm text-muted-foreground">{props.text}</Text>
    </View>
  );
}

function ErrorFallback(props: {
  runtime: AnswerRuntime;
  name: string;
  nodeKey: string;
  error: unknown;
}) {
  effect(() => {
    props.runtime.reportDiagnostic(
      createDiagnostic(
        E_COMPONENT_THREW,
        `Component "${props.name}" threw during render`,
        {
          key: props.nodeKey,
          detail: {
            component: props.name,
            message: errorMessage(props.error),
          },
        },
      ),
    );
  });
  return <FallbackCard />;
}

function BlockedImagePlaceholder(props: {
  runtime: AnswerRuntime;
  url: string;
  alt?: string;
}) {
  effect(() => {
    props.runtime.reportDiagnostic(
      createDiagnostic(W_URL_BLOCKED, "Blocked image URL", {
        attr: "url",
        detail: {
          url: shortenUrl(props.url),
          ...(props.alt !== undefined ? { alt: props.alt } : {}),
        },
      }),
    );
  });
  const label = props.alt ? `Image unavailable: ${props.alt}` : "Image unavailable";
  return (
    <View class="rounded-(--radius) border border-border bg-muted p-3">
      <Text class="text-sm text-muted-foreground">{label}</Text>
    </View>
  );
}

type ClassInput<T> = T | (() => T);

function resolveClassInput<T>(input: ClassInput<T> | undefined): T | undefined {
  return typeof input === "function" ? (input as () => T)() : input;
}

function NestedDocument(props: {
  blocks: TextViewBlock[];
  runtime: AnswerRuntime;
  classes?: ClassInput<TextViewClasses>;
  rootClass?: ClassInput<string>;
  testID?: string;
  surfaceTone?: () => string;
  inlineData?: InlineDataContext;
}) {
  const rootClass = (): string | undefined =>
    resolveClassInput(props.rootClass);
  const classes = (): TextViewClasses | undefined =>
    resolveClassInput(props.classes);
  return (
    <TextView
      document={{ blocks: props.blocks }}
      testID={props.testID}
      class={rootClass()}
      classes={classes()}
      options={{ mdx: true, streaming: props.runtime.isStreaming() }}
      extensions={props.runtime.extensions}
      links="report"
      onLinkPress={(event) => props.runtime.onLinkPress(event)}
      renderCustom={(node) =>
        props.runtime.renderCustom(node, props.surfaceTone, props.inlineData)
      }
      renderImage={(image, context) => props.runtime.renderImage(image, context)}
      streamingCaret={
        props.runtime.isStreaming() ? <StreamingCaret /> : undefined
      }
    />
  );
}

/**
 * Inline content of a custom node: an inline element carries `content`, while
 * a single-paragraph block element carries the paragraph in `children`.
 */
function nodeInline(node: TextViewCustomNode): TextViewInline[] | undefined {
  if (Array.isArray(node.content)) return node.content;
  if (Array.isArray(node.children) && node.children.length === 1) {
    const only = node.children[0];
    if (only.type === "paragraph") return only.content;
  }
  return undefined;
}

function nodeBlocks(node: TextViewCustomNode): TextViewBlock[] {
  if (Array.isArray(node.children) && node.children.length > 0) {
    return node.children;
  }
  if (Array.isArray(node.content) && node.content.length > 0) {
    return [{ type: "paragraph", content: node.content }];
  }
  if (typeof node.text === "string" && node.text.length > 0) {
    return [
      { type: "paragraph", content: [{ type: "text", text: node.text }] },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Inline expression + chart/logic custom nodes
// ---------------------------------------------------------------------------

function ExpressionView(props: {
  text: string;
  runtime: AnswerRuntime;
  surfaceTone?: () => string;
  inlineData?: InlineDataContext;
}) {
  const toneClass = (): string => {
    const inherited =
      props.surfaceTone !== undefined ? props.surfaceTone() : "";
    return inherited.length > 0 ? inherited : "text-foreground";
  };
  const result = computed(() => {
    const inlineDataFn = props.inlineData?.data;
    const inlineKey = props.inlineData?.key;
    const scope = props.runtime.store.scope({
      ...(inlineKey !== undefined ? { key: inlineKey } : {}),
      data: inlineDataFn !== undefined ? inlineDataFn() : undefined,
      functions: props.runtime.logicExprFunctions(),
    });
    return evaluateSource(props.text, scope, {
      attr: "expression",
      silent: true,
    });
  });

  effect(() => {
    const res = result();
    for (const diagnostic of res.diagnostics) {
      props.runtime.reportDiagnostic(diagnostic);
    }
  });

  const display = (): string => {
    const res = result();
    if (res.ok) return valueToText(res.value);
    return props.text.length > 0 ? `{${props.text}}` : "";
  };

  return <Text class={toneClass()}>{display()}</Text>;
}

interface ParsedChartConfig {
  type: "line" | "bar" | "area" | "pie" | "scatter";
  data: unknown;
  title?: string;
  xLabel?: string;
  yLabel?: string;
  height?: number;
  emptyText?: string;
}

const CHART_BLOCK_TYPES = ["line", "bar", "area", "pie", "scatter"] as const;
type ChartBlockType = (typeof CHART_BLOCK_TYPES)[number];

function chartBlockType(value: unknown): ChartBlockType {
  return typeof value === "string" &&
    (CHART_BLOCK_TYPES as readonly string[]).indexOf(value) >= 0
    ? (value as ChartBlockType)
    : "line";
}

function parseChartConfig(text: string): ParsedChartConfig | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (Array.isArray(parsed)) {
    return { type: "line", data: parsed };
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  const type = chartBlockType(record.type);
  const data = record.data !== undefined ? record.data : record;
  const title =
    typeof record.title === "string" && record.title.length > 0
      ? record.title
      : undefined;
  const config: ParsedChartConfig = { type, data };
  if (title !== undefined) config.title = title;
  if (typeof record.xLabel === "string") config.xLabel = record.xLabel;
  if (typeof record.yLabel === "string") config.yLabel = record.yLabel;
  if (
    typeof record.height === "number" &&
    Number.isFinite(record.height)
  ) {
    config.height = record.height;
  }
  if (typeof record.emptyText === "string") {
    config.emptyText = record.emptyText;
  }
  return config;
}

function ChartBlock(props: { text: string; runtime: AnswerRuntime }) {
  const parsed = computed(() => parseChartConfig(props.text));

  const renderChart = (config: ParsedChartConfig): JSX.Element => {
    const specProps = specPropsOf(props.runtime.getSpec("Chart"));
    const nodeProps: Record<string, unknown> = Object.create(null);
    if (specProps !== undefined) {
      for (const name of Object.keys(specProps)) {
        const propSpec = specProps[name];
        if (
          propSpec !== null &&
          typeof propSpec === "object" &&
          propSpec.default !== undefined
        ) {
          nodeProps[name] = propSpec.default;
        }
      }
    }
    nodeProps.type = config.type;
    nodeProps.data = () => config.data;
    if (config.title !== undefined) nodeProps.title = config.title;
    if (config.xLabel !== undefined) nodeProps.xLabel = config.xLabel;
    if (config.yLabel !== undefined) nodeProps.yLabel = config.yLabel;
    if (config.height !== undefined) nodeProps.height = config.height;
    if (config.emptyText !== undefined) nodeProps.emptyText = config.emptyText;
    nodeProps.state = props.runtime.store.stateApi;
    nodeProps.key = "chart";
    nodeProps.id = "chart";
    const impl = props.runtime.getImpl("Chart") ?? ChartImpl;
    return <ComponentHost impl={impl} nodeProps={nodeProps} />;
  };

  const body = (): JSX.Element => {
    const config = parsed();
    if (config === undefined) {
      if (props.runtime.isStreaming()) {
        return (
          <View class="w-full gap-2 rounded-(--radius) border border-border bg-card p-3">
            <View class="h-4 w-1/3 rounded-sm bg-muted animate-pulse" />
            <View class="h-32 w-full rounded-(--radius) bg-muted animate-pulse" />
            <Text class="text-xs text-muted-foreground">Loading chart…</Text>
          </View>
        );
      }
      return (
        <View class="w-full rounded-(--radius) border border-border bg-card p-3">
          <Text class="font-mono text-xs text-foreground">{props.text}</Text>
        </View>
      );
    }
    return (
      <ErrorBoundary
        fallback={(error) => (
          <ErrorFallback
            runtime={props.runtime}
            name="Chart"
            nodeKey="chart"
            error={error}
          />
        )}
      >
        {renderChart(config)}
      </ErrorBoundary>
    );
  };

  return body();
}

// ---------------------------------------------------------------------------
// Action callbacks
// ---------------------------------------------------------------------------

function extractActionArgs(
  args: unknown[],
): { value: unknown; event: Record<string, unknown> } {
  if (args.length === 0) return { value: undefined, event: {} };
  const first = args[0];
  if (first !== null && typeof first === "object" && !Array.isArray(first)) {
    const record = first as Record<string, unknown>;
    let value: unknown;
    if (hasOwn(record, "checked")) value = record.checked;
    else if (hasOwn(record, "value")) value = record.value;
    else if (hasOwn(record, "text")) value = record.text;
    return { value, event: record };
  }
  return { value: first, event: { value: first } };
}

function ignoreRejection(value: unknown): void {
  if (
    value !== null &&
    (typeof value === "object" || typeof value === "function")
  ) {
    const maybe = value as { catch?: unknown };
    if (typeof maybe.catch === "function") {
      try {
        (
          maybe.catch as (
            this: unknown,
            handler: () => void,
          ) => unknown
        ).call(maybe, () => {});
      } catch {
        // A non-standard thenable must not break UI event handling.
      }
    }
  }
}

function createActionCallback(
  attrName: string,
  action: ActionPlan,
  planKey: string,
  runtime: AnswerRuntime,
  literalProps: Record<string, unknown>,
): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    const { value, event } = extractActionArgs(args);
    const data = runtime.store.getData(planKey);
    try {
      const options: Record<string, unknown> = {
        key: planKey,
        attr: attrName,
        value,
        event,
        data,
        props: literalProps,
        onEvent: runtime.onEvent,
        functions: runtime.logicActionFunctions(),
        exprFunctions: runtime.logicExprFunctions(),
      };
      if (runtime.tools !== undefined) options.tools = runtime.tools;
      ignoreRejection(
        runtime.store.executeAction(action, options as never),
      );
    } catch {
      // Action failures are reported by the store; never throw into UI.
    }
  };
}

function createBindCallback(
  bindPath: string,
  planKey: string,
  runtime: AnswerRuntime,
  literalProps: Record<string, unknown>,
): (...args: unknown[]) => void {
  return (...args: unknown[]) => {
    const { value, event } = extractActionArgs(args);
    const data = runtime.store.getData(planKey);
    try {
      const options: Record<string, unknown> = {
        key: planKey,
        attr: "bind",
        event,
        data,
        props: literalProps,
        onEvent: runtime.onEvent,
      };
      if (runtime.tools !== undefined) options.tools = runtime.tools;
      ignoreRejection(
        runtime.store.executeBind(bindPath, value, options as never),
      );
    } catch {
      // Action failures are reported by the store; never throw into UI.
    }
  };
}

// ---------------------------------------------------------------------------
// Node rendering
// ---------------------------------------------------------------------------

function ComponentHost(props: {
  impl: HostComponentImpl;
  nodeProps: Record<string, unknown>;
}) {
  const impl = props.impl;
  const nodeProps = props.nodeProps;
  return impl(nodeProps) as JSX.Element;
}

function AnswerNode(props: {
  plan: NodePlan;
  node: TextViewCustomNode;
  runtime: AnswerRuntime;
  surfaceTone?: () => string;
  parentInlineData?: InlineDataContext;
}) {
  const plan = props.plan;
  const node = props.node;
  const runtime = props.runtime;
  const spec = runtime.getSpec(plan.name);
  const specProps = specPropsOf(spec);
  const specEvents = specEventsOf(spec);
  const impl = runtime.getImpl(plan.name);

  if (impl === undefined) {
    effect(() => {
      if (spec === undefined) {
        runtime.reportDiagnostic(
          createDiagnostic(
            W_UNKNOWN_COMPONENT,
            `Unknown component "${plan.name}"`,
            { key: plan.key, attr: "name", detail: { name: plan.name } },
          ),
        );
      } else {
        runtime.reportDiagnostic(
          createDiagnostic(
            W_UNKNOWN_COMPONENT,
            `Component "${plan.name}" has no implementation`,
            { key: plan.key, attr: "name", detail: { name: plan.name } },
          ),
        );
      }
    });
    const blocks = nodeBlocks(node);
    if (blocks.length > 0) {
      return (
        <NestedDocument
          blocks={blocks}
          runtime={runtime}
          surfaceTone={props.surfaceTone}
          inlineData={{
            key: plan.key,
            data: () => runtime.store.getData(plan.key),
          }}
        />
      );
    }
    const text = node.text ?? "";
    if (text.length > 0) {
      return <Text class="text-foreground">{text}</Text>;
    }
    return <View />;
  }

  // Static required-prop check (the lexer reports W_PROP_REQUIRED too).
  // Source-bound components may receive value/data/before/after/src from the
  // data slot instead of a model-authored attribute.
  const sourceBound = spec?.source === true && plan.attrs["source"] !== undefined;
  if (specProps !== undefined) {
    for (const propName of Object.keys(specProps)) {
      const propSpec = specProps[propName];
      const sourceProvided =
        sourceBound &&
        (propName === "value" ||
          propName === "data" ||
          propName === "before" ||
          propName === "after" ||
          propName === "src");
      if (
        propSpec !== null &&
        typeof propSpec === "object" &&
        propSpec.required === true &&
        plan.attrs[propName] === undefined &&
        propSpec.default === undefined &&
        !sourceProvided
      ) {
        return (
          <PlaceholderCard
            text={`Component "${plan.name}" needs "${propName}"`}
          />
        );
      }
    }
  }

  const literalProps: Record<string, unknown> = Object.create(null);
  for (const attrName of Object.keys(plan.attrs)) {
    const attr = plan.attrs[attrName];
    if (attr.kind === "literal" || attr.kind === "bool") {
      literalProps[attrName] = attr.value;
    }
  }

  const nodeProps: Record<string, unknown> = Object.create(null);
  const setValue = (name: string, value: unknown): void => {
    Object.defineProperty(nodeProps, name, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  };
  const defineGetter = (name: string, getter: () => unknown): void => {
    Object.defineProperty(nodeProps, name, {
      get: getter,
      enumerable: true,
      configurable: true,
    });
  };

  if (specProps !== undefined) {
    for (const propName of Object.keys(specProps)) {
      const propSpec = specProps[propName];
      if (
        propSpec !== null &&
        typeof propSpec === "object" &&
        propSpec.default !== undefined
      ) {
        setValue(propName, propSpec.default);
      }
    }
  }

  // `bind="path"` shorthand: value={state.path} + onChange set action.
  const bindAttr = plan.attrs["bind"];
  const bindPath =
    bindAttr !== undefined &&
    bindAttr.kind === "literal" &&
    typeof bindAttr.value === "string"
      ? bindAttr.value
      : undefined;
  const validBind =
    bindPath !== undefined && isValidStateKey(bindPath) ? bindPath : undefined;
  if (bindPath !== undefined && validBind === undefined) {
    effect(() => {
      runtime.reportDiagnostic(
        createDiagnostic(
          W_INVALID_ACTION,
          `Invalid bind path "${String(bindPath)}"`,
          { key: plan.key, attr: "bind", detail: { path: bindPath } },
        ),
      );
    });
  }
  if (validBind !== undefined && plan.initial !== undefined) {
    runtime.store.initializeCell(validBind, plan.initial);
  }

  let dataAccessor: (() => unknown) | undefined;

  for (const attrName of Object.keys(plan.attrs)) {
    const attr: AttrPlan = plan.attrs[attrName];
    if (
      attrName === "id" ||
      attrName === "source" ||
      attrName === "args" ||
      attrName === "loading" ||
      attrName === "error" ||
      attrName === "bind"
    ) {
      continue;
    }
    if (attrName === "data") {
      if (attr.kind === "literal" || attr.kind === "bool") {
        const fixed = attr.value;
        dataAccessor = () => fixed;
      } else if (attr.kind === "expr" && attr.ast !== undefined) {
        const ast = attr.ast;
        const fallback = attr.value;
        const explicit = computed(() => {
          const slot = runtime.store.getData(plan.key);
          const scope = runtime.store.scope({
            key: plan.key,
            data: slot,
            props: literalProps,
            functions: runtime.logicExprFunctions(),
          });
          const result = evaluateExpressionResult(ast, scope, {
            key: plan.key,
            attr: "data",
            silent: true,
          });
          return {
            value: result.ok ? result.value : fallback,
            diagnostics: result.diagnostics,
          };
        });
        effect(() => {
          const evaluated = explicit();
          for (const diagnostic of evaluated.diagnostics) {
            runtime.reportDiagnostic(diagnostic);
          }
        });
        dataAccessor = () => explicit().value;
      } else {
        const fixed = attr.value;
        dataAccessor = () => fixed;
      }
      continue;
    }

    const rawPropSpec =
      specProps !== undefined && hasOwn(specProps, attrName)
        ? specProps[attrName]
        : undefined;
    const propSpec: PropSpec | undefined =
      rawPropSpec !== null && typeof rawPropSpec === "object"
        ? rawPropSpec
        : undefined;
    const rawEventSpec =
      specEvents !== undefined && hasOwn(specEvents, attrName)
        ? specEvents[attrName]
        : undefined;
    const eventSpec: EventSpec | undefined =
      rawEventSpec !== null && typeof rawEventSpec === "object"
        ? rawEventSpec
        : undefined;
    const isActionAttr =
      eventSpec !== undefined ||
      (propSpec !== undefined && propSpec.type === "action") ||
      attr.action !== undefined;

    if (isActionAttr) {
      if (attr.action !== undefined) {
        const callback = createActionCallback(
          attrName,
          attr.action,
          plan.key,
          runtime,
          literalProps,
        );
        setValue(attrName, callback);
      }
      continue;
    }

    if (attr.kind === "literal" || attr.kind === "bool") {
      setValue(attrName, attr.value);
      continue;
    }

    if (attr.kind === "expr") {
      if (attr.ast !== undefined) {
        const ast = attr.ast;
        const fallback = propSpec?.default ?? attr.value;
        const accessor = computed(() => {
          const dataValue = runtime.store.getData(plan.key);
          const scope = runtime.store.scope({
            key: plan.key,
            data: dataValue,
            props: literalProps,
            functions: runtime.logicExprFunctions(),
          });
          const result = evaluateExpressionResult(ast, scope, {
            key: plan.key,
            attr: attrName,
            silent: true,
          });
          const diagnostics = result.diagnostics.slice();
          if (!result.ok) return { value: fallback, diagnostics };
          let value = result.value;
          if (value === undefined) value = fallback;
          if (
            propSpec !== undefined &&
            value !== undefined &&
            !matchesPropType(propSpec, value)
          ) {
            diagnostics.push(
              createDiagnostic(
                W_PROP_TYPE,
                `Prop "${attrName}" on component "${plan.name}" expects ${propSpec.type}`,
                {
                  key: plan.key,
                  attr: attrName,
                  detail: {
                    component: plan.name,
                    expected: propSpec.type,
                  },
                },
              ),
            );
            return { value: fallback, diagnostics };
          }
          return { value, diagnostics };
        });
        effect(() => {
          const evaluated = accessor();
          for (const diagnostic of evaluated.diagnostics) {
            runtime.reportDiagnostic(diagnostic);
          }
        });
        defineGetter(attrName, () => accessor().value);
      } else if (attr.value !== undefined) {
        setValue(attrName, attr.value);
      }
    }
  }

  if (validBind !== undefined) {
    defineGetter("value", () => runtime.store.get(validBind));
    if (!hasOwn(plan.attrs, "onChange")) {
      setValue(
        "onChange",
        createBindCallback(validBind, plan.key, runtime, literalProps),
      );
    }
  }

  // Runtime props (SPEC §3.7).
  const dataProp = (): unknown =>
    dataAccessor !== undefined
      ? dataAccessor()
      : runtime.store.getData(plan.key);
  // Inline {expr} inside this node's body sees the same slot `data` value as its
  // attribute expressions (store.getData(plan.key), SPEC §3.4). Inline-only leaf
  // typography without its own data/source binding inherits the parent node's
  // context (so <Box data=...><Text>{data.x}</Text></Box> works); data-bearing
  // nodes establish their own boundary for their body.
  const ownInlineData: InlineDataContext = {
    key: plan.key,
    data: () => runtime.store.getData(plan.key),
  };
  const isInlineLeafWithoutData =
    spec?.children === "inline" &&
    !hasOwn(plan.attrs, "data") &&
    plan.source === undefined;
  const inlineData: InlineDataContext =
    isInlineLeafWithoutData && props.parentInlineData !== undefined
      ? props.parentInlineData
      : ownInlineData;
  setValue("data", dataProp);
  setValue("state", runtime.store.stateApi);
  setValue("key", plan.key);
  setValue("id", plan.key);
  // Answer-scoped runtime helpers for Canvas draw functions (SPEC §5.0).
  // Set after model attrs so unlisted/malicious attrs can never override them.
  setValue("logicVersion", runtime.logicVersion);
  setValue("runCanvasDraw", runtime.runCanvasDraw);
  setValue(
    "reportDiagnostic",
    (diagnostic: Diagnostic) => runtime.reportDiagnostic(diagnostic),
  );
  setValue("imageUrlAllowed", (url: string) => {
    const trimmed = typeof url === "string" ? url.trim() : "";
    return (
      trimmed.length > 0 &&
      isAllowedImageUrl(trimmed, runtime.allowedImageHosts ?? [])
    );
  });
  if (props.surfaceTone !== undefined) setValue("surfaceTone", props.surfaceTone);
  if (plan.kind === "group") {
    const blocks = nodeBlocks(node);
    setValue(
      "children",
      <NestedDocument blocks={blocks} runtime={runtime} inlineData={inlineData} />,
    );
    // Runtime helpers for container implementations (SPEC §5.0): primitives
    // lay out top-level child blocks as flex items and style inline content
    // while sharing this answer's TextView renderer (custom nodes, links,
    // images, streaming). Model props never reach these names because the
    // spec allowlist drops unlisted attributes first.
    const renderBlocks = (
      childBlocks: TextViewBlock[],
      options?: {
        classes?: ClassInput<TextViewClasses>;
        rootClass?: ClassInput<string>;
        testID?: string;
        surfaceTone?: () => string;
        inlineData?: InlineDataContext;
      },
    ): JSX.Element => (
      <NestedDocument
        blocks={childBlocks}
        runtime={runtime}
        classes={options?.classes}
        rootClass={options?.rootClass}
        testID={options?.testID}
        surfaceTone={options?.surfaceTone}
        inlineData={options?.inlineData ?? inlineData}
      />
    );
    const renderBlock = (
      block: TextViewBlock,
      options?: {
        classes?: ClassInput<TextViewClasses>;
        rootClass?: ClassInput<string>;
        testID?: string;
        surfaceTone?: () => string;
        inlineData?: InlineDataContext;
      },
    ): JSX.Element =>
      block.type === "custom"
        ? runtime.renderCustom(block, options?.surfaceTone, options?.inlineData ?? inlineData)
        : renderBlocks([block], options);
    setValue("blocks", blocks);
    setValue("renderBlocks", renderBlocks);
    setValue("renderBlock", renderBlock);
    const inline = nodeInline(node);
    if (inline !== undefined) setValue("inline", inline);
  }

  return (
    <ErrorBoundary
      fallback={(error) => (
        <ErrorFallback
          runtime={runtime}
          name={plan.name}
          nodeKey={plan.key}
          error={error}
        />
      )}
    >
      <ComponentHost impl={impl} nodeProps={nodeProps} />
    </ErrorBoundary>
  );
}

function dispatchCustomNode(
  node: TextViewCustomNode,
  runtime: AnswerRuntime,
  surfaceTone?: () => string,
  inlineData?: InlineDataContext,
): JSX.Element {
  if (node.name === "expression") {
    return (
      <ExpressionView
        text={node.text ?? ""}
        runtime={runtime}
        surfaceTone={surfaceTone}
        inlineData={inlineData}
      />
    );
  }
  if (node.name === "chart") {
    return <ChartBlock text={node.text ?? ""} runtime={runtime} />;
  }
  if (node.name === "logic") {
    // Logic fences are compiled into the answer's logic function table by the
    // source effect above and stay hidden from rendered output.
    return <View />;
  }
  if (node.name === "IUINode" || node.name === "IUIGroup") {
    const key = node.attributes?.key ?? "";
    const plan = runtime.snapshot().plans.get(key);
    if (plan === undefined) {
      const blocks = nodeBlocks(node);
      if (blocks.length > 0) {
        return (
          <NestedDocument
            blocks={blocks}
            runtime={runtime}
            inlineData={inlineData}
          />
        );
      }
      const text = node.text ?? "";
      return text.length > 0 ? (
        <Text class="text-foreground">{text}</Text>
      ) : (
        <View />
      );
    }
    return (
      <ErrorBoundary
        fallback={(error) => (
          <ErrorFallback
            runtime={runtime}
            name={plan.name}
            nodeKey={plan.key}
            error={error}
          />
        )}
      >
        <AnswerNode
          plan={plan}
          node={node}
          runtime={runtime}
          surfaceTone={surfaceTone}
          parentInlineData={inlineData}
        />
      </ErrorBoundary>
    );
  }
  const blocks = nodeBlocks(node);
  if (blocks.length > 0) {
    return (
      <NestedDocument
        blocks={blocks}
        runtime={runtime}
        inlineData={inlineData}
      />
    );
  }
  const text = node.text ?? "";
  return text.length > 0 ? (
    <Text class="text-foreground">{text}</Text>
  ) : (
    <View />
  );
}

// ---------------------------------------------------------------------------
// <IntelligentAnswer>
// ---------------------------------------------------------------------------

type IntelligentAnswerSessionProps = IntelligentAnswerProps & {
  sessionStore: AnswerStore;
};

function IntelligentAnswerSession(props: IntelligentAnswerSessionProps) {
  // Theme adapter component overrides apply below explicit host components.
  const themedComponents =
    props.themeAdapter !== undefined
      ? answerThemeComponents(props.themeAdapter)
      : undefined;
  const componentsInput =
    themedComponents !== undefined
      ? {
          ...themedComponents,
          ...(props.components !== undefined && props.components !== null
            ? props.components
            : {}),
        }
      : props.components;
  const allowInline = props.allowInlineExpressions !== false;
  const allowLogic = props.allowLogic !== false;
  const onEvent = props.onEvent;
  const onOpenUrl = props.onOpenUrl;
  const onDiagnostic = props.onDiagnostic;
  const tools = props.tools;
  const allowedImageHosts = props.allowedImageHosts;

  // Resolve components (SPEC §3.7/§7.1): every P0 built-in is registered by
  // default, then host `components` entries apply on top. Only specs accepted
  // by the registry are used by the lexer/dispatcher. Plain implementation
  // functions keep an existing (built-in) spec and fall back to a validated
  // permissive spec for new names; invalid host specs with a usable impl also
  // fall back to a permissive spec so one bad registration cannot break
  // rendering.
  const specByName = new Map<string, ComponentSpec>();
  const implByName = new Map<string, HostComponentImpl>();

  // Each registration validates in an isolated registry so host overrides can
  // replace both spec and implementation of an already-registered built-in.
  const registerResolved = (
    name: string,
    spec: ComponentSpec,
    impl: HostComponentImpl | undefined,
  ): boolean => {
    const probe = new ComponentRegistry();
    try {
      probe.registerComponent({
        spec,
        ...(impl !== undefined ? { impl: impl as never } : {}),
      });
    } catch {
      return false;
    }
    const validated = probe.getSpec(name);
    if (validated === undefined) return false;
    specByName.set(name, validated);
    if (validated.name !== name) specByName.set(validated.name, validated);
    if (impl !== undefined) {
      implByName.set(name, impl);
      if (validated.name !== name) implByName.set(validated.name, impl);
    }
    return true;
  };

  const builtins = builtinComponents();
  for (const name of Object.keys(builtins)) {
    const entry = builtins[name];
    if (typeof entry === "function") {
      registerResolved(name, createPermissiveSpec(name), entry as HostComponentImpl);
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const registration = entry as { spec?: unknown; impl?: unknown };
    const impl =
      typeof registration.impl === "function"
        ? (registration.impl as HostComponentImpl)
        : undefined;
    const aligned = alignSpecName(registration.spec, name);
    if (aligned !== undefined) registerResolved(name, aligned, impl);
  }

  if (
    componentsInput !== undefined &&
    componentsInput !== null &&
    typeof componentsInput === "object"
  ) {
    for (const key of Object.keys(componentsInput)) {
      const entry = componentsInput[key];
      if (typeof entry === "function") {
        const existingSpec = specByName.get(key);
        if (existingSpec !== undefined) {
          // Host implementation override: keep the existing (built-in) spec
          // so prop validation, allowlists and required props still apply.
          implByName.set(key, entry as HostComponentImpl);
        } else {
          registerResolved(key, createPermissiveSpec(key), entry as HostComponentImpl);
        }
        continue;
      }
      if (entry === null || typeof entry !== "object") continue;
      const registration = entry as {
        spec?: unknown;
        impl?: unknown;
      };
      const impl =
        typeof registration.impl === "function"
          ? (registration.impl as HostComponentImpl)
          : undefined;
      const aligned = alignSpecName(registration.spec, key);
      if (aligned !== undefined && registerResolved(key, aligned, impl)) {
        continue;
      }
      if (impl !== undefined) {
        registerResolved(key, createPermissiveSpec(key), impl);
      }
    }
  }

  // Final registry for the StreamLexer (prop validation and required props)
  // containing every resolved built-in and host registration.
  const registry = new ComponentRegistry();
  for (const [name, spec] of specByName) {
    if (spec.name !== name) continue;
    const impl = implByName.get(name);
    try {
      registry.registerComponent({
        spec,
        ...(impl !== undefined ? { impl: impl as never } : {}),
      });
    } catch {
      // Resolved specs are already validated; keep going on any edge case.
    }
  }

  // Fixed for this session's lifetime: the outer IntelligentAnswer wraps this
  // component in an <Each> keyed by store identity, so a store swap builds a
  // fresh session and disposes this session's subscriptions/cleanups.
  const store = props.sessionStore;

  // Deliver diagnostics solely from the store's bounded collector, so both
  // internal and external store diagnostics (including action failures) reach
  // the host callback and the per-answer cap cannot be bypassed.
  const unsubscribeDiagnostic = store.subscribeDiagnostic((diagnostic) => {
    if (typeof onDiagnostic === "function") {
      try {
        onDiagnostic(diagnostic);
      } catch {
        // Host diagnostic callbacks must never break rendering.
      }
    }
  });
  cleanup(() => {
    unsubscribeDiagnostic();
  });

  const reportDiagnostic = (diagnostic: Diagnostic): void => {
    try {
      store.reportDiagnostic(diagnostic);
    } catch {
      // Store collector failures must never break rendering.
    }
  };

  const logic = new LogicRuntime();
  const logicVersion = signal(0);
  let logicExprCacheVersion = -1;
  let logicExprCache: Record<string, ExprCallable> | undefined;
  let logicActionCacheVersion = -1;
  let logicActionCache: Record<string, ActionFunction> | undefined;
  const getLogicExprFunctions = (): Record<string, ExprCallable> => {
    // Track the logic revision so expressions re-evaluate when a later
    // streamed logic fence registers functions.
    logicVersion();
    const version = logic.version;
    if (logicExprCache === undefined || logicExprCacheVersion !== version) {
      logicExprCache = logic.createExprFunctions({
        getState: (key) => store.get(key),
      });
      logicExprCacheVersion = version;
    }
    return logicExprCache;
  };
  const getLogicActionFunctions = (): Record<string, ActionFunction> => {
    logicVersion();
    const version = logic.version;
    if (logicActionCache === undefined || logicActionCacheVersion !== version) {
      logicActionCache = createLogicActionFunctions(logic);
      logicActionCacheVersion = version;
    }
    return logicActionCache;
  };

  const runCanvasDraw: CanvasRunner = (name, args, options = {}) => {
    const key = options.key;
    const attr = options.attr ?? "draw";
    const report = (diagnostic: Diagnostic): void => {
      reportDiagnostic(diagnostic);
    };
    if (!allowLogic) {
      const message = "Canvas draw functions are disabled (allowLogic=false)";
      const detail = { component: "Canvas", reason: "logic-disabled" };
      const diagnostic = createDiagnostic(W_CANVAS_INVALID, message, {
        ...(key !== undefined ? { key } : {}),
        attr,
        detail,
      });
      report(diagnostic);
      return {
        ok: false,
        commands: [],
        diagnostics: [diagnostic],
        error: { code: W_CANVAS_INVALID, message, detail },
      };
    }
    const budget = {
      ...(options.budget ?? {}),
      ...(options.maxCanvasOps !== undefined
        ? { maxCanvasOps: options.maxCanvasOps }
        : {}),
    };
    const result = logic.invokeCanvas(name, args, {
      state: store.stateApi,
      ...(key !== undefined ? { key } : {}),
      attr,
      ...(Object.keys(budget).length > 0 ? { budget } : {}),
    });
    if (!result.ok) {
      const primary = result.error;
      if (primary !== undefined && primary.code === "W_UNKNOWN_ACTION") {
        const message = `Canvas draw function "${name}" is not defined in a logic block`;
        const detail = { component: "Canvas", function: name };
        const diagnostic = createDiagnostic(W_CANVAS_INVALID, message, {
          ...(key !== undefined ? { key } : {}),
          attr,
          detail,
        });
        report(diagnostic);
        return {
          ok: false,
          commands: [],
          diagnostics: [diagnostic],
          error: { code: W_CANVAS_INVALID, message, detail },
        };
      }
      const diagnostics = result.diagnostics.slice();
      if (diagnostics.length === 0) {
        const code = primary?.code ?? W_LOGIC_ERROR;
        const message =
          primary?.message ?? `Canvas draw function "${name}" failed`;
        diagnostics.push(
          createDiagnostic(code, message, {
            ...(key !== undefined ? { key } : {}),
            attr,
            ...(primary?.detail !== undefined
              ? { detail: primary.detail }
              : {}),
          }),
        );
      }
      for (const diagnostic of diagnostics) report(diagnostic);
      return {
        ok: false,
        commands: result.commands,
        diagnostics,
        ...(primary !== undefined
          ? {
              error: {
                code: primary.code,
                message: primary.message,
                ...(primary.detail !== undefined
                  ? { detail: primary.detail }
                  : {}),
              },
            }
          : {}),
      };
    }
    const unknownHelper = result.diagnostics.find(
      (diagnostic) => diagnostic.code === "W_UNKNOWN_ACTION",
    );
    if (unknownHelper !== undefined) {
      const message = `Canvas draw function "${name}" calls an unknown function`;
      const detail = {
        component: "Canvas",
        function: name,
        ...(unknownHelper.detail !== undefined
          ? { cause: unknownHelper.detail }
          : {}),
      };
      const diagnostic = createDiagnostic(W_CANVAS_INVALID, message, {
        ...(key !== undefined ? { key } : {}),
        attr,
        detail,
      });
      report(diagnostic);
      return {
        ok: false,
        commands: [],
        diagnostics: [diagnostic],
        error: { code: W_CANVAS_INVALID, message, detail },
      };
    }
    for (const diagnostic of result.diagnostics) report(diagnostic);
    return {
      ok: true,
      commands: result.commands,
      diagnostics: result.diagnostics,
    };
  };

  const lexer = new StreamLexer({
    ...(registry.size > 0 ? { registry } : {}),
    allowInlineExpressions: allowInline,
    streaming: props.streaming === true,
  });

  const readSource = (): string => {
    const source = props.source as unknown;
    if (typeof source === "function") {
      try {
        const value = (source as () => unknown)();
        return typeof value === "string" ? value : "";
      } catch {
        return "";
      }
    }
    return typeof source === "string" ? source : "";
  };

  const isStreaming = computed(() => props.streaming === true);
  const snapshot = computed(() => {
    const raw = readSource();
    const streaming = isStreaming();
    let result: StreamLexerSnapshot | undefined;
    if (lexer.streaming !== streaming) result = lexer.setStreaming(streaming);
    if (lexer.raw !== raw) result = lexer.setRaw(raw);
    return result ?? lexer.snapshot();
  });

  // Client source tool scheduling (SPEC §3.6): if the host supplied client tools
  // and did not attach custom SourceScheduler(s) on the store, attach a single
  // built-in client scheduler and drive plan-aware schedulers from our existing
  // incremental StreamLexer snapshot (no second full-text lexing per token).
  if (tools !== undefined && tools !== null && !store.hasSourceSchedulers()) {
    const clientSourceScheduler = new ClientSourceScheduler({
      getTools: () => props.tools ?? tools,
      serverManaged: () => props.serverManaged,
    });
    const detachSourceScheduler = store.attachSourceScheduler(clientSourceScheduler);
    cleanup(detachSourceScheduler);
  }
  effect(() => {
    // Re-run after store.reset()/dispose() so the re-attached scheduler is
    // immediately synced from current plans and planDriven stays authoritative.
    store.lifecycleVersion();
    store.syncSourcePlans(snapshot().plans);
  });

  const compiledLogicFences = new Map<string, string>();
  const reportedUnclosedLogic = new Set<string>();
  let lastLogicRaw = "";
  let lastLogicVersion = logic.version;

  effect(() => {
    const snap = snapshot();
    for (const diagnostic of snap.diagnostics) {
      reportDiagnostic(diagnostic);
    }
    const raw = snap.raw;
    if (lastLogicRaw.length > 0 && !raw.startsWith(lastLogicRaw)) {
      logic.clear();
      compiledLogicFences.clear();
      reportedUnclosedLogic.clear();
    }
    lastLogicRaw = raw;
    if (allowLogic) {
      const fences = extractLogicFences(raw);
      for (const fence of fences) {
        if (fence.closed) {
          const fenceKey = `${fence.start}:${fence.end}`;
          if (compiledLogicFences.get(fenceKey) === fence.source) continue;
          compiledLogicFences.set(fenceKey, fence.source);
          const result = logic.registerBlock(fence.source, {
            key: `logic-${fence.index}`,
          });
          for (const diagnostic of result.diagnostics) {
            reportDiagnostic(diagnostic);
          }
        } else if (!snap.streaming) {
          const fenceKey = `unclosed:${fence.start}:${fence.source}`;
          if (reportedUnclosedLogic.has(fenceKey)) continue;
          reportedUnclosedLogic.add(fenceKey);
          reportDiagnostic(
            createDiagnostic(
              E_LOGIC_PARSE,
              "Unclosed logic fence at end of input",
              { detail: { index: fence.index, start: fence.start } },
            ),
          );
        }
      }
    }
    if (logic.version !== lastLogicVersion) {
      lastLogicVersion = logic.version;
      logicVersion.set(logicVersion() + 1);
    }
  });

  const extensions: MarkdownExtension[] = [
    { name: "chart", language: "chart" },
    { name: "logic", language: "logic" },
  ];

  const handleLinkPress = (event: TextViewLinkPressEvent): void => {
    const url = normalizeUrl(event?.url);
    if (url.length === 0) return;
    if (isDocumentAnchor(url)) return;
    if (isAllowedLinkUrl(url)) {
      if (typeof onOpenUrl === "function") {
        try {
          onOpenUrl(url);
        } catch {
          // Host callback errors never break rendering.
        }
      }
      return;
    }
    reportDiagnostic(
      createDiagnostic(W_URL_BLOCKED, "Blocked link URL", {
        attr: "url",
        detail: { url: shortenUrl(url) },
      }),
    );
  };

  const runtime: AnswerRuntime = {
    store,
    getSpec: (name) => specByName.get(name),
    getImpl: (name) => implByName.get(name),
    snapshot,
    isStreaming,
    allowInlineExpressions: allowInline,
    allowLogic,
    logic,
    logicVersion,
    logicExprFunctions: getLogicExprFunctions,
    logicActionFunctions: getLogicActionFunctions,
    runCanvasDraw,
    reportDiagnostic,
    renderCustom: (node, surfaceTone, inlineData) =>
      dispatchCustomNode(node, runtime, surfaceTone, inlineData),
    extensions,
    onLinkPress: handleLinkPress,
    ...(allowedImageHosts !== undefined ? { allowedImageHosts } : {}),
    renderImage: (image, _context) => {
      const src = normalizeUrl(image?.src);
      const hosts = Array.isArray(allowedImageHosts) ? allowedImageHosts : [];
      if (isAllowedImageUrl(src, hosts)) {
        return (
          <Image
            src={src}
            accessibilityLabel={image?.alt ?? "Image"}
            class="rounded-(--radius)"
            style={{ width: image?.width, height: image?.height }}
          />
        );
      }
      return (
        <BlockedImagePlaceholder
          runtime={runtime}
          url={src}
          {...(image?.alt !== undefined ? { alt: image.alt } : {})}
        />
      );
    },
    ...(onEvent !== undefined ? { onEvent } : {}),
    ...(tools !== undefined ? { tools } : {}),
  };

  return (
    <View class={`gap-2 p-2 ${props.class ?? ""}`} style={props.style}>
      <ErrorBoundary
        fallback={
          <View class="rounded-(--radius) border border-border bg-muted p-3">
            <Text class="text-sm text-muted-foreground">
              This content is unavailable
            </Text>
          </View>
        }
      >
        <TextView
          markdown={renderableNormalized(snapshot())}
          options={{ mdx: true, streaming: isStreaming() }}
          extensions={runtime.extensions}
          links="report"
          onLinkPress={(event) => runtime.onLinkPress(event)}
          renderCustom={(node) => runtime.renderCustom(node)}
          renderImage={(image, context) => runtime.renderImage(image, context)}
          streamingCaret={
            isStreaming() ? <StreamingCaret /> : undefined
          }
        />
      </ErrorBoundary>
    </View>
  );
}

/**
 * Public `<IntelligentAnswer>` wrapper. Owns the internal store when `props.store`
 * is omitted and keys an inner session component by the active store instance so
 * swapping `props.store` (SPEC §7.1 regenerate path) rebinds rendering, logic,
 * lexer state and actions to the new store without disposing host-owned stores.
 */
export function IntelligentAnswer(props: IntelligentAnswerProps) {
  let internalStore: AnswerStore | undefined;
  const activeStore = (): AnswerStore => {
    const provided = props.store;
    if (provided !== undefined && provided !== null) return provided;
    if (internalStore === undefined) {
      internalStore = createAnswerStore({
        ...(props.tools !== undefined ? { tools: props.tools } : {}),
        ...(props.onEvent !== undefined ? { onEvent: props.onEvent } : {}),
      });
    }
    return internalStore;
  };
  cleanup(() => {
    if (internalStore !== undefined) internalStore.dispose();
  });

  return (
    <Each of={[activeStore()]} key={(item: AnswerStore) => item}>
      {(item: () => AnswerStore) => (
        <IntelligentAnswerSession {...props} sessionStore={item()} />
      )}
    </Each>
  );
}

export type { AnswerSource };
