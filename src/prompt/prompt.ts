/**
 * Deterministic, versioned system prompt builder for IUI answers (SPEC §7.4).
 *
 * Everything in the component section is serialized from `ComponentSpec`
 * objects (never hand-maintained docs), and the output contains no timestamps
 * or randomness so it can be snapshotted and cache-busted by version/digest.
 */

import type {
  ComponentSpec,
  EventSpec,
  PropSpec,
} from "../protocol/component-spec";
import { DEFAULT_EXPR_BUDGET } from "../expr/parser";
import { BUILTIN_FUNCTION_NAMES } from "../expr/builtins";
import { DEFAULT_LOGIC_BUDGET } from "../logic/budget";
import { builtinSpecs } from "./builtin-specs";
import { BUILTIN_EXAMPLES, type PromptExample } from "./examples";

/** Cache-busting prompt contract version (bump on prompt format changes). */
export const PROMPT_VERSION = "iui/1.prompt.6";

export type PromptSpecInput =
  | readonly ComponentSpec[]
  | Record<string, ComponentSpec>;

export interface PromptToolSpec {
  name: string;
  description?: string;
  args?: unknown;
  parameters?: unknown;
}

export type PromptToolValue =
  | string
  | PromptToolSpec
  | {
      description?: string;
      args?: unknown;
      parameters?: unknown;
      name?: string;
    }
  | ((...args: unknown[]) => unknown);

export type PromptToolsInput =
  | Record<string, PromptToolValue>
  | readonly PromptToolValue[];

export interface SystemPromptOptions {
  /** Component specs to serialize; defaults to `builtinSpecs()`. */
  specs?: PromptSpecInput;
  /** Host tools (names/descriptions/args); an empty section is emitted when absent. */
  tools?: PromptToolsInput;
  /** Extra few-shot examples appended after the built-in golden examples. */
  examples?: readonly (PromptExample | string)[];
  /** Default response locale hint (default `"en"`). */
  locale?: string;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function singleLine(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeLocale(locale: unknown): string {
  if (typeof locale !== "string") return "en";
  const trimmed = locale.trim();
  if (trimmed.length === 0 || trimmed.length > 32) return "en";
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(trimmed) ? trimmed : "en";
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (kind === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const entry = record[key];
      if (entry === undefined || typeof entry === "function") continue;
      parts.push(`${JSON.stringify(key)}:${stableStringify(entry)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(String(value));
}

function maxBacktickRun(text: string): number {
  let max = 0;
  let current = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charAt(i) === "`") {
      current += 1;
      if (current > max) max = current;
    } else {
      current = 0;
    }
  }
  return max;
}

/** Fence content with a backtick run longer than anything inside it. */
function fencedBlock(content: string, language = ""): string {
  const length = Math.max(3, maxBacktickRun(content) + 1);
  const fence = "`".repeat(length);
  const body = content.endsWith("\n") ? content.slice(0, -1) : content;
  return `${fence}${language}\n${body}\n${fence}`;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function normalizeSpecs(specs: PromptSpecInput | undefined): ComponentSpec[] {
  const input = specs ?? builtinSpecs();
  const list: ComponentSpec[] = [];
  if (Array.isArray(input)) {
    for (const spec of input) {
      if (spec !== null && typeof spec === "object") list.push(spec);
    }
    return list;
  }
  const record = input as Record<string, ComponentSpec>;
  for (const key of Object.keys(record)) {
    const spec = record[key];
    if (spec !== null && typeof spec === "object") list.push(spec);
  }
  return list;
}

function formatPropLine(name: string, prop: PropSpec): string {
  const flags: string[] = [];
  if (prop.required === true) flags.push("required");
  else flags.push("optional");
  if (prop.default !== undefined) {
    flags.push(`default: ${stableStringify(prop.default)}`);
  }
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    flags.push(`values: ${prop.enum.join(" | ")}`);
  }
  const typeLabel = prop.type === "enum" ? "enum" : prop.type;
  const description = singleLine(prop.description);
  const suffix = description.length > 0 ? ` — ${description}` : "";
  return `  - \`${name}\`: ${typeLabel} (${flags.join("; ")})${suffix}`;
}

function formatEventArgs(args: Record<string, PropSpec> | undefined): string {
  if (args === undefined) return "";
  const names = Object.keys(args);
  if (names.length === 0) return "";
  const parts = names.map((name) => {
    const prop = args[name];
    return `${name}: ${prop.type}`;
  });
  return ` (args: ${parts.join(", ")})`;
}

function formatEventLine(name: string, event: EventSpec): string {
  return `  - \`${name}\`${formatEventArgs(event.args)}`;
}

function serializeComponent(spec: ComponentSpec): string {
  const lines: string[] = [];
  lines.push(`### ${spec.name}`);
  lines.push(singleLine(spec.summary));
  lines.push(`- position: ${spec.position ?? "block"}`);
  lines.push(`- children: ${spec.children ?? "none"}`);
  lines.push(`- binding: ${spec.binding === true ? "true" : "false"}`);
  lines.push(`- source: ${spec.source === true ? "true" : "false"}`);

  const propNames = Object.keys(spec.props);
  if (propNames.length === 0) {
    lines.push("- props: none");
  } else {
    lines.push("- props:");
    for (const propName of propNames) {
      lines.push(formatPropLine(propName, spec.props[propName]));
    }
  }

  const eventNames = spec.events === undefined ? [] : Object.keys(spec.events);
  if (eventNames.length === 0) {
    lines.push("- events: none");
  } else {
    lines.push("- events:");
    for (const eventName of eventNames) {
      lines.push(formatEventLine(eventName, spec.events?.[eventName] as EventSpec));
    }
  }

  const examples = Array.isArray(spec.examples) ? spec.examples : [];
  if (examples.length === 0) {
    lines.push("- examples: none");
  } else {
    lines.push("- examples:");
    for (const example of examples) {
      if (typeof example !== "string" || example.length === 0) continue;
      lines.push(`  - ${fencedBlock(example, "markdown").replace(/\n/g, "\n    ")}`);
    }
  }
  return lines.join("\n");
}

function normalizeToolValue(
  name: string,
  value: PromptToolValue | undefined,
): PromptToolSpec {
  if (typeof value === "string") {
    return { name, description: singleLine(value) };
  }
  if (typeof value === "function") {
    let description: string | undefined;
    let args: unknown;
    let parameters: unknown;
    try {
      const candidate = value as unknown as {
        description?: unknown;
        args?: unknown;
        parameters?: unknown;
      };
      if (typeof candidate.description === "string") {
        description = singleLine(candidate.description);
      }
      if (candidate.args !== undefined) args = candidate.args;
      if (candidate.parameters !== undefined) parameters = candidate.parameters;
    } catch {
      // Host tool metadata must never break prompt building.
    }
    return {
      name,
      ...(description !== undefined ? { description } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(parameters !== undefined ? { parameters } : {}),
    };
  }
  if (value !== null && typeof value === "object") {
    const record = value as {
      name?: unknown;
      description?: unknown;
      args?: unknown;
      parameters?: unknown;
    };
    const description = singleLine(record.description);
    return {
      name,
      ...(description.length > 0 ? { description } : {}),
      ...(record.args !== undefined ? { args: record.args } : {}),
      ...(record.parameters !== undefined ? { parameters: record.parameters } : {}),
    };
  }
  return { name };
}

function normalizeTools(tools: PromptToolsInput | undefined): PromptToolSpec[] {
  if (tools === undefined) return [];
  const entries: PromptToolSpec[] = [];
  if (Array.isArray(tools)) {
    for (const item of tools) {
      if (typeof item === "string") {
        const name = singleLine(item);
        if (name.length > 0) entries.push({ name });
        continue;
      }
      if (typeof item === "function") {
        const candidate = item as unknown as { name?: unknown };
        const name =
          typeof candidate.name === "string" ? singleLine(candidate.name) : "";
        if (name.length === 0) continue;
        entries.push(normalizeToolValue(name, item as PromptToolValue));
        continue;
      }
      if (item === null || typeof item !== "object") continue;
      const candidate = item as {
        name?: unknown;
        description?: unknown;
        args?: unknown;
        parameters?: unknown;
      };
      if (typeof candidate.name !== "string") continue;
      const name = singleLine(candidate.name);
      if (name.length === 0) continue;
      entries.push(normalizeToolValue(name, item as PromptToolValue));
    }
  } else if (typeof tools === "object") {
    const record = tools as Record<string, PromptToolValue>;
    for (const key of Object.keys(record)) {
      const name = singleLine(key);
      if (name.length === 0) continue;
      entries.push(normalizeToolValue(name, record[key]));
    }
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return entries;
}

function serializeTool(tool: PromptToolSpec): string {
  const lines: string[] = [];
  const description = singleLine(tool.description);
  lines.push(`- \`${tool.name}\`${description.length > 0 ? `: ${description}` : ""}`);
  if (tool.args !== undefined) {
    const rendered =
      typeof tool.args === "string" ? singleLine(tool.args) : stableStringify(tool.args);
    lines.push(`  - args: ${rendered}`);
  }
  if (tool.parameters !== undefined) {
    const rendered =
      typeof tool.parameters === "string"
        ? singleLine(tool.parameters)
        : stableStringify(tool.parameters);
    lines.push(`  - parameters: ${rendered}`);
  }
  return lines.join("\n");
}

function normalizeExamples(
  custom: readonly (PromptExample | string)[] | undefined,
): PromptExample[] {
  if (!Array.isArray(custom) || custom.length === 0) return [];
  const result: PromptExample[] = [];
  let index = 0;
  for (const item of custom) {
    index += 1;
    if (typeof item === "string") {
      result.push({
        id: `custom-${index}`,
        title: `Custom example ${index}`,
        markdown: item,
      });
      continue;
    }
    if (item === null || typeof item !== "object") continue;
    const candidate = item as PromptExample;
    if (typeof candidate.markdown !== "string") continue;
    result.push({
      id: candidate.id !== undefined ? singleLine(candidate.id) : `custom-${index}`,
      title:
        candidate.title !== undefined
          ? singleLine(candidate.title)
          : `Custom example ${index}`,
      ...(candidate.description !== undefined
        ? { description: singleLine(candidate.description) }
        : {}),
      markdown: candidate.markdown,
    });
  }
  return result;
}

function serializeExample(example: PromptExample): string {
  const title = singleLine(example.title) || singleLine(example.id) || "Example";
  const id = singleLine(example.id);
  const description = singleLine(example.description);
  const lines: string[] = [];
  lines.push(`### Example: ${title}${id.length > 0 ? ` (${id})` : ""}`);
  if (description.length > 0) lines.push(description);
  lines.push(fencedBlock(example.markdown, "markdown"));
  return lines.join("\n");
}

const LOGIC_SYNTAX_EXAMPLE = [
  "```logic",
  "function scaleBagels(bagels) {",
  "  const flour = bagels * 60;",
  "  if (flour <= 0) {",
  "    return 0;",
  "  }",
  "  return round(flour);",
  "}",
  "function bumpCount() {",
  '  state.count = (state.count ? state.count : 0) + 1;',
  "  return state.count;",
  "}",
  "```",
].join("\n");

const CANVAS_COMMAND_SYNTAX = [
  "```logic",
  "function drawBars(w, h) {",
  '  clear("background");',
  '  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });',
  '  rect(12, h - 40, 24, 40, { fill: "chart-1", radius: 4 });',
  '  text(12, 16, "Sales", { fill: "foreground", size: "sm", weight: "semibold" });',
  "}",
  "```",
].join("\n");

/**
 * Build the deterministic system prompt for IUI answer generation.
 * Component documentation is serialized from `specs` (default builtinSpecs()).
 */
export function buildSystemPrompt(options: SystemPromptOptions = {}): string {
  const specs = normalizeSpecs(options.specs).filter(
    (spec) => spec.restricted !== true,
  );
  const tools = normalizeTools(options.tools);
  const locale = normalizeLocale(options.locale);
  const customExamples = normalizeExamples(options.examples);

  const componentsText = specs.map(serializeComponent).join("\n\n");
  const toolText =
    tools.length === 0
      ? "No host tools are registered for this answer."
      : tools.map(serializeTool).join("\n");

  const digest = fnv1a(
    [PROMPT_VERSION, "components", componentsText, "tools", toolText].join("\n"),
  );

  const exprBudget = DEFAULT_EXPR_BUDGET;
  const logicBudget = DEFAULT_LOGIC_BUDGET;

  const sections: string[] = [];

  sections.push(
    [
      "# NSH-intelligent-ui answer contract (iui/1)",
      `Prompt version: ${PROMPT_VERSION}`,
      "Protocol: iui/1",
      `Spec digest: ${digest}`,
      `Response language: follow the user's language (default locale: ${locale}).`,
      "",
      "You write answers for a host that renders Markdown plus optional IUI components.",
      "Emit ordinary Markdown prose mixed with controlled PascalCase component tags and",
      "`logic` fenced blocks. The host parses your output statically and never executes",
      "arbitrary JavaScript.",
    ].join("\n"),
  );

  sections.push(
    [
      "## 1. When to emit plain Markdown vs UI",
      "",
      "- Use plain Markdown only for chit-chat, greetings, simple explanations, definitions,",
      "  narratives, simple lists, and ordinary code snippets. Do not force components into",
      "  answers that do not need them.",
      "- Use UI when the answer benefits from comparison, visualization, interactive",
      "  calculation, forms, charts, diagrams, or simulations.",
      "- Prefer high-level widgets when one fits the need (e.g. Card, Row, Slider, Switch,",
      "  Checkbox, Input, Select, Button, Stat, Progress, Chart, Diff, Image).",
      "- Use low-level primitives `Box`, `Text`, and `Canvas` plus a `logic` block for",
      "  unanticipated layouts, custom diagrams, or derived computations that no widget covers.",
      "- Keep interactive answers focused: use at most 1-2 primary interactive blocks per answer.",
      "- Answer directly and concisely: keep any hidden reasoning brief so the token budget is",
      "  spent on the final answer instead of being truncated before content is emitted.",
      "- When asked for a custom layout, dashboard, or diagram with Box/Text/Canvas primitives,",
      "  actually use a `Box` container (nested `direction`/`gap`/`pad`/`width` props) instead",
      "  of relying only on preset `Row`/`Card` grids.",
    ].join("\n"),
  );

  sections.push(
    [
      "## 2. Hard rules",
      "",
      "- Use exact PascalCase component names from the component list below only. Never",
      "  invent component names, HTML tags, lowercase tags, dotted/hyphenated names, or names",
      "  starting with the reserved `IUI` prefix.",
      "- Put interactive components on their own line and write them self-closing:",
      "  `<Slider bind=\"day\" min={1} max={365} initial={172} label=\"Day of year\" />`.",
      "- Container components (`children: blocks` or `inline`) wrap Markdown and child",
      "  components with matching open and close tags.",
      "- Every component that uses `source` must have a unique literal `id`. `id` is the stable",
      "  node key and patch target.",
      "- Use `source` for uncertain or dynamic data instead of inventing numbers or facts.",
      "  Pass tool arguments with `args={...}`; components read tool results via `data`.",
      "- Never output HTML, CSS, `class`, `style`, inline scripts, `eval`, `new Function`,",
      "  `require`/`import`, or timers (`setTimeout`/`setInterval`). Only the expression,",
      "  action, and logic subsets described here are allowed.",
      "- Allowed attribute forms only: string literal (`label=\"x\"`), expression (`value={...}`),",
      "  or boolean shorthand (`disabled`). Spread attributes (`{...props}`) are unsupported.",
      "- Generic props accepted on components: `id` (string literal), `data` (expression),",
      "  `source` (string literal), `args` (expression), `loading`/`error` (ignored). Never use",
      "  `class` or `style`; they are dropped with a diagnostic.",
    ].join("\n"),
  );

  sections.push(
    [
      "## 3. Inline expressions and actions",
      "",
      "- Inline expressions use `{expr}` in Markdown/Text children and are read-only",
      "  interpolation. Roots: `state`, `data`, `answer`, `props`. Use them sparingly.",
      `- Pure expression functions: ${BUILTIN_FUNCTION_NAMES.join(", ")}, plus`,
      "  `Math.round`, `Math.floor`, `Math.ceil`, `Math.abs`, `Math.min`, `Math.max`, `Math.pow`,",
      "  `Math.sqrt`.",
      `- Expression budgets: <= ${exprBudget.maxNodes} AST nodes, depth <= ${exprBudget.maxDepth},`,
      `  steps <= ${exprBudget.maxSteps}, source <= ${exprBudget.maxSourceLength} chars.`,
      "- Inline expressions must not call actions (`set`, `call`, `emit`, ...) or write state;",
      "  actions in prose are rejected with a diagnostic and render literally.",
      "- Event props (`onPress`, `onChange`, ...) and `type: action` props take an IU-Action:",
      "  `set('path', expr)`, `toggle('path')`, `inc('path', expr?)`, `reset('path')`,",
      "  `seq(a1, a2, ...)`, `call('toolId', args?, 'intoKey'?)`, `emit('eventName', payload?)`.",
      "  Arrow wrappers are accepted: `onChange={(v) => set('day', v)}` (`$value`/`$event`).",
      "- Prefer `bind=\"path\"` (with optional `initial={...}`) on binding controls; it equals",
      "  `value={state.path}` plus `onChange={(v) => set('path', v)}` and never overrides an",
      "  existing state cell.",
    ].join("\n"),
  );

  sections.push(
    [
      "## 4. Logic blocks (IU-Logic)",
      "",
      "- Put bounded JS-like functions in a fenced code block with the `logic` info string.",
      "  Logic blocks are hidden from rendered output and compiled before controls run.",
      "- Place the `logic` block BEFORE any control, expression, or Canvas that calls its",
      "  functions.",
      "- Do not use action names (`set`, `toggle`, `inc`, `reset`, `call`, `emit`) or",
      "  runtime roots (`state`, `data`, `answer`, `props`) as logic local variables,",
      "  parameters, or function names. Also avoid `seq` as a local variable or function",
      "  name: `seq` is not a logic builtin and calls to `seq()` in logic are rejected.",
      "  Prefer descriptive names such as `amount`, `value`, `total`, `safeIncome`, `taxOwed`.",
      "- Allowed statements: `const`/`let` declarations, local assignments (`=`, `+=`, `-=`),",
      "  `state.x = expr`, `if`/`else`, `for`, `while`, `return`, `break`, `continue`, action",
      "  statements (`set`, `toggle`, `inc`, `reset`, `call`, `emit`), and expression statements.",
      "- Forbidden: `async`/`await`, classes, `new`, `delete`, nested functions, arrow",
      "  functions/closures, `eval`/`Function`, `import`/`require`, timers, regex, `Date`,",
      "  randomness, DOM/NSH host APIs, network, and storage. Host interaction is only via",
      "  `call`/`emit` action statements.",
      "- Inside `logic` blocks call the bare builtin functions directly: `round(...)`,",
      "  `min(...)`, `max(...)`, `abs(...)`, `floor(...)`, `ceil(...)`, `clamp(...)`.",
      "  `Math.*` (including `Math.round`, `Math.min`, `Math.cos`) is NOT accepted inside",
      "  `logic` blocks. Attribute/inline expressions additionally accept only `Math.round`,",
      "  `Math.floor`, `Math.ceil`, `Math.abs`, `Math.min`, `Math.max`, `Math.pow`, `Math.sqrt`.",
      "  `Math.PI` is not available: in logic blocks it fails to compile; in inline",
      "  expressions it evaluates to nothing. Use a literal such as 3.14159.",
      "  Trigonometry functions (`Math.cos`, `Math.sin`, `Math.tan`, `Math.atan2`) are not",
      "  in the allowlist either; for arcs/circles use small precomputed numeric tables or",
      "  hand-written constant coordinates.",
      "- Modes: action mode (from event props) commits buffered state writes only on normal",
      "  return; read-only expression mode rejects state writes/actions; Canvas draw mode is",
      "  read-only for state/actions but may emit Canvas drawing commands.",
      `- Logic budgets: block <= ${logicBudget.maxLogicBlockBytes} bytes, <= ${logicBudget.maxLogicFuncs} functions`,
      `  per answer, <= ${logicBudget.maxLogicFuncNodes} AST nodes per function, <= ${logicBudget.maxLogicSteps} steps`,
      `  per call, call depth <= ${logicBudget.maxLogicCallDepth}, <= ${logicBudget.maxCanvasOps} Canvas ops per draw.`,
      "  Exceeding a budget aborts transactionally with `E_LOGIC_BUDGET`; parse errors record",
      "  `E_LOGIC_PARSE`; duplicate function names let the later definition win with",
      "  `W_DUPLICATE_LOGIC`.",
      "",
      "Syntax example:",
      "",
      LOGIC_SYNTAX_EXAMPLE,
    ].join("\n"),
  );

  sections.push(
    [
      "## 5. Canvas drawing commands",
      "",
      "- `<Canvas draw=\"fnName\" label=\"Accessibility label\" height={180} />` calls a logic",
      "  function `fnName(w, h)` in Canvas draw mode. `label` and `draw` are required.",
      "- Coordinates are in points with origin at top-left. Commands:",
      "  `clear(fill?)`, `rect(x, y, w, h, opts?)`, `line(x1, y1, x2, y2, opts?)`,",
      "  `circle(cx, cy, r, opts?)`, `path(points, opts?)`, `text(x, y, text, opts?)`.",
      "- Options: `fill`/`stroke` are theme token names or `\"none\"` (except `text` fill, which",
      "  must be a token); `strokeWidth` 1-8; `radius` 0-24; `dash` number[]; `closed` boolean;",
      "  text `size` xs/sm/base/lg and `weight` normal/medium/semibold/bold.",
      "- Colors MUST be theme token names such as `background`, `foreground`, `card`,",
      "  `muted-foreground`, `primary`, `secondary`, `accent`, `destructive`, `border`,",
      "  `chart-1`..`chart-5`, or `\"none\"`. Raw hex, `rgb()`/`hsl()`, CSS named colors, and",
      "  gradient strings are rejected with `W_CANVAS_INVALID`.",
      "- No images, raw context access, transforms, or animation loops. Draw functions are",
      "  read-only for state/actions; exceeding `maxCanvasOps` records `E_CANVAS_BUDGET` and",
      "  shows the placeholder.",
      "",
      CANVAS_COMMAND_SYNTAX,
    ].join("\n"),
  );

  sections.push(
    [
      "## 6. Component list (serialized from ComponentSpec)",
      "",
      "Generic props (`id`, `data`, `source`, `args`, `loading`, `error`) are accepted on",
      "components. Props marked `required` must be supplied; enum props accept only the",
      "listed values; unlisted props are dropped with `W_UNKNOWN_PROP`.",
      "",
      componentsText.length > 0 ? componentsText : "No components are registered.",
    ].join("\n"),
  );

  sections.push(
    [
      "## 7. Host tools",
      "",
      toolText,
      "",
      "When a tool is registered, reference it with `source=\"<toolName>\"` (and a unique `id`)",
      "or `call('<toolName>', args?, 'intoKey'?)` in actions/logic. Never invent tool names or",
      "network URLs. If no tool is registered, prefer literal `data={...}` values or explain",
      "what data is missing instead of fabricating it. Built-in golden examples are",
      "illustrative and may show `source` for hosts that register those tools.",
    ].join("\n"),
  );

  const allExamples = [...BUILTIN_EXAMPLES, ...customExamples];
  sections.push(
    [
      "## 8. Few-shot examples",
      "",
      "Each example is a complete answer document.",
      "",
      allExamples.map(serializeExample).join("\n\n"),
    ].join("\n"),
  );

  return `${sections.join("\n\n")}\n`;
}

export type { PromptExample };
