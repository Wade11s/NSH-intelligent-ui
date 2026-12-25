/**
 * Built-in component specs for answer-ui (SPEC §3.7, §5).
 *
 * Implementations arrive in M2 (`src/ui/`); this module is the single source
 * of truth for the prompt builder, `checkAnswer`, and the component registry.
 */

import {
  type ComponentSpec,
  defineComponentSpec,
} from "../protocol/component-spec";

const TONE_ENUM = ["default", "muted", "primary", "destructive"];
const BUTTON_TONE_ENUM = ["primary", "secondary", "ghost", "destructive"];

const boxSpec = defineComponentSpec({
  name: "Box",
  summary:
    "Low-level flexbox container for custom layouts (token/enum props only).",
  props: {
    direction: {
      type: "enum",
      enum: ["row", "column"],
      default: "column",
      description: "Main axis direction (default column).",
    },
    gap: {
      type: "enum",
      enum: ["none", "xs", "sm", "md", "lg"],
      description: "Space between children from theme spacing tokens.",
    },
    pad: {
      type: "enum",
      enum: ["none", "xs", "sm", "md", "lg"],
      description: "Inner padding from theme spacing tokens.",
    },
    align: {
      type: "enum",
      enum: ["start", "center", "end", "stretch"],
      description: "Cross-axis alignment of children.",
    },
    justify: {
      type: "enum",
      enum: ["start", "center", "end", "between"],
      description: "Main-axis distribution of children.",
    },
    wrap: {
      type: "boolean",
      description: "Allow children to wrap onto multiple lines.",
    },
    width: {
      type: "enum",
      enum: ["auto", "full", "half", "third", "two-thirds"],
      description: "Relative width preset.",
    },
    surface: {
      type: "enum",
      enum: ["none", "card", "muted", "primary", "destructive"],
      description: "Semantic surface token for the container background.",
    },
    border: {
      type: "boolean",
      description: "Draw a tokenized border around the container.",
    },
  },
  children: "blocks",
  position: "block",
  examples: [
    '<Box direction="row" gap="md" pad="md" surface="card" border><Card title="Left">One</Card><Card title="Right">Two</Card></Box>',
  ],
});

const textSpec = defineComponentSpec({
  name: "Text",
  summary:
    "Low-level typography wrapper; supports inline Markdown and expressions.",
  props: {
    size: {
      type: "enum",
      enum: ["xs", "sm", "base", "lg", "xl", "2xl"],
      default: "base",
      description: "Text size token (default base, matching TextView).",
    },
    weight: {
      type: "enum",
      enum: ["normal", "medium", "semibold", "bold"],
      description: "Font weight token.",
    },
    tone: {
      type: "enum",
      enum: TONE_ENUM,
      default: "default",
      description: "Semantic text color token.",
    },
    align: {
      type: "enum",
      enum: ["start", "center", "end"],
      description: "Horizontal text alignment.",
    },
    mono: {
      type: "boolean",
      description: "Use the monospace font token.",
    },
  },
  children: "inline",
  position: "block",
  examples: [
    '<Text size="lg" weight="semibold">Total: {state.total}</Text>',
  ],
});

const canvasSpec = defineComponentSpec({
  name: "Canvas",
  summary:
    "Token-only drawing surface rendered by a logic function in Canvas draw mode.",
  props: {
    draw: {
      type: "string",
      required: true,
      description: "Name of a logic function `draw(w, h)` in a logic block.",
    },
    label: {
      type: "string",
      required: true,
      description: "Accessibility label shown if drawing degrades.",
    },
    height: {
      type: "number",
      default: 180,
      description: "Canvas height in points (default 180).",
    },
  },
  children: "none",
  position: "block",
  examples: [
    [
      "```logic",
      "function drawBars(w, h) {",
      '  clear("background");',
      '  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });',
      '  rect(12, h - 40, 24, 40, { fill: "chart-1", radius: 4 });',
      "}",
      "```",
      "",
      '<Canvas draw="drawBars" label="Sales by quarter" height={180} />',
    ].join("\n"),
  ],
});

const cardSpec = defineComponentSpec({
  name: "Card",
  summary: "Tokenized surface card with optional title and subtitle.",
  props: {
    title: { type: "string", description: "Card heading." },
    subtitle: { type: "string", description: "Secondary heading line." },
    tone: {
      type: "enum",
      enum: TONE_ENUM,
      default: "default",
      description: "Semantic card tone.",
    },
  },
  children: "blocks",
  position: "block",
  examples: [
    '<Card title="Summary" subtitle="This week"><Stat label="Revenue" value={state.revenue} unit="USD" /></Card>',
  ],
});

const rowSpec = defineComponentSpec({
  name: "Row",
  summary:
    "Side-by-side or grid layout for child blocks (stacks on narrow widths).",
  props: {
    gap: { type: "number", description: "Space between items in points." },
    align: {
      type: "enum",
      enum: ["start", "center", "end", "stretch"],
      description: "Cross-axis alignment.",
    },
    wrap: { type: "boolean", description: "Allow items to wrap." },
    columns: {
      type: "number",
      description: "Number of equal columns (>=2); stacks on narrow widths.",
    },
  },
  children: "blocks",
  position: "block",
  examples: [
    '<Row columns={2} gap={12}><Card title="Seattle"><Stat label="Temp" value={data.seattle} unit="°C" /></Card><Card title="Portland"><Stat label="Temp" value={data.portland} unit="°C" /></Card></Row>',
  ],
});

const sliderSpec = defineComponentSpec({
  name: "Slider",
  summary: "Numeric slider with label and live state binding.",
  props: {
    bind: {
      type: "string",
      description: 'State key shorthand: value={state.path} + onChange set (e.g. bind="bagels").',
    },
    value: { type: "number", description: "Controlled value (prefer bind)." },
    initial: {
      type: "number",
      description: "Initial value for the bound state cell (never overrides an existing cell).",
    },
    defaultValue: { type: "number", description: "Uncontrolled initial value." },
    min: { type: "number", required: true, description: "Minimum value." },
    max: { type: "number", required: true, description: "Maximum value." },
    step: { type: "number", default: 1, description: "Step increment (default 1)." },
    label: { type: "string", required: true, description: "Visible and accessibility label." },
    format: {
      type: "enum",
      enum: ["number", "percent"],
      default: "number",
      description: "Value display format.",
    },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: { args: { value: { type: "number" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />',
  ],
});

const switchSpec = defineComponentSpec({
  name: "Switch",
  summary: "Boolean toggle with label and optional hint.",
  props: {
    bind: { type: "string", description: "State key shorthand for a boolean cell." },
    value: { type: "boolean", description: "Controlled boolean value." },
    initial: { type: "boolean", description: "Initial value for the bound cell." },
    label: { type: "string", required: true, description: "Visible and accessibility label." },
    hint: { type: "string", description: "Optional helper text." },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: {
      args: {
        checked: { type: "boolean" },
        value: { type: "boolean" },
      },
    },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Switch bind="notifications" initial={false} label="Enable notifications" hint="Only important updates." />',
  ],
});

const checkboxSpec = defineComponentSpec({
  name: "Checkbox",
  summary: "Boolean checkbox with label and state binding.",
  props: {
    bind: { type: "string", description: "State key shorthand for a boolean cell." },
    value: { type: "boolean", description: "Controlled boolean value." },
    initial: { type: "boolean", description: "Initial value for the bound cell." },
    label: { type: "string", required: true, description: "Visible and accessibility label." },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: {
      args: {
        checked: { type: "boolean" },
        value: { type: "boolean" },
      },
    },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Checkbox bind="agree" initial={false} label="I agree to the terms" />',
  ],
});

const inputSpec = defineComponentSpec({
  name: "Input",
  summary: "Text input with label, keyboard type and state binding.",
  props: {
    bind: { type: "string", description: "State key shorthand for a string cell." },
    value: { type: "string", description: "Controlled string value." },
    initial: { type: "string", description: "Initial value for the bound cell." },
    label: { type: "string", required: true, description: "Visible and accessibility label." },
    placeholder: { type: "string", description: "Placeholder text." },
    multiline: { type: "boolean", default: false, description: "Allow multiple lines." },
    keyboardType: {
      type: "enum",
      enum: ["default", "decimal-pad", "email-address", "url"],
      default: "default",
      description: "Software keyboard type.",
    },
    submit: {
      type: "action",
      description: "Action run when the input is submitted (Enter/Return).",
    },
  },
  events: {
    onChange: { args: { value: { type: "string" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Input bind="name" initial="" label="Name" placeholder="Ada" />',
  ],
});

const selectSpec = defineComponentSpec({
  name: "Select",
  summary: "Single-choice select with label and options list.",
  props: {
    bind: { type: "string", description: "State key shorthand for the selected value." },
    value: { type: "string", description: "Controlled selected value." },
    initial: { type: "string", description: "Initial value for the bound cell." },
    label: { type: "string", required: true, description: "Visible and accessibility label." },
    options: {
      type: "json",
      required: true,
      description: "Array of { value: string, label: string } options.",
    },
    placeholder: { type: "string", description: "Placeholder when nothing is selected." },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: { args: { value: { type: "string" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />',
  ],
});

const buttonSpec = defineComponentSpec({
  name: "Button",
  summary: "Action button with tone, disabled and busy states.",
  props: {
    label: { type: "string", required: true, description: "Required button text." },
    tone: {
      type: "enum",
      enum: BUTTON_TONE_ENUM,
      default: "primary",
      description: "Semantic button tone.",
    },
    onPress: {
      type: "action",
      required: true,
      description: "Required action run on press/Enter/Space.",
    },
    disabled: { type: "boolean", description: "Disable the button (expr allowed)." },
    busy: { type: "boolean", description: "Show busy state and disable (expr allowed)." },
  },
  events: { onPress: {} },
  children: "none",
  position: "block",
  examples: [
    '<Button label="Save" tone="primary" onPress={() => set(\'saved\', true)} />',
  ],
});

const statSpec = defineComponentSpec({
  name: "Stat",
  summary: "Large metric display with label, unit, delta and hint.",
  props: {
    label: { type: "string", required: true, description: "Metric label." },
    value: {
      type: "json",
      required: true,
      description: "Metric value expression (number or string), or bound via data/source.",
    },
    unit: { type: "string", description: "Unit suffix (e.g. °C, USD)." },
    delta: { type: "json", description: "Change indicator (number or string)." },
    hint: { type: "string", description: "Secondary helper line." },
    tone: {
      type: "enum",
      enum: TONE_ENUM,
      default: "default",
      description: "Semantic tone.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<Stat label="Temperature" value={data.temperature} unit="°C" delta={data.delta} hint="Compared with yesterday" />',
  ],
});

const progressSpec = defineComponentSpec({
  name: "Progress",
  summary: "Progress bar for a value against a maximum.",
  props: {
    label: { type: "string", description: "Optional progress label." },
    value: {
      type: "json",
      required: true,
      description: "Current value expression (number).",
    },
    max: { type: "number", default: 1, description: "Maximum value (default 1)." },
    showValue: {
      type: "boolean",
      default: true,
      description: "Show the numeric or percent value.",
    },
    tone: {
      type: "enum",
      enum: TONE_ENUM,
      default: "primary",
      description: "Semantic tone.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<Progress label="Goal" value={state.completed} max={10} showValue />',
  ],
});

const chartSpec = defineComponentSpec({
  name: "Chart",
  summary: "Line, bar, area, pie or scatter chart from data or a source tool.",
  props: {
    type: {
      type: "enum",
      enum: ["line", "bar", "area", "pie", "scatter"],
      required: true,
      description: "Chart type.",
    },
    data: {
      type: "json",
      description:
        "Chart data object/array via data={...} or a source tool. Line and area render multiple { series }; bar, pie and scatter render the first series.",
    },
    title: { type: "string", description: "Chart title." },
    xLabel: { type: "string", description: "X-axis label." },
    yLabel: { type: "string", description: "Y-axis label." },
    height: { type: "number", default: 220, description: "Chart height in points (default 220)." },
    emptyText: { type: "string", description: "Text shown when data is empty." },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<Chart type="bar" title="Sales" xLabel="Quarter" yLabel="Revenue" data={[{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }]} />',
  ],
});

const diffSpec = defineComponentSpec({
  name: "Diff",
  summary: "Unified or split diff between two strings.",
  props: {
    before: { type: "string", required: true, description: "Original text." },
    after: { type: "string", required: true, description: "Updated text." },
    mode: {
      type: "enum",
      enum: ["unified", "split"],
      default: "unified",
      description: "Diff layout mode.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<Diff before="Draft one" after="Draft two" mode="unified" />',
  ],
});

const imageSpec = defineComponentSpec({
  name: "Image",
  summary: "Allowlisted remote image with alt text, aspect ratio and fit.",
  props: {
    alt: {
      type: "string",
      required: true,
      description: "Required accessibility description.",
    },
    src: {
      type: "string",
      description:
        "Validated https URL (or resolved from a source tool as { src } or { url }).",
    },
    aspect: {
      type: "number",
      default: 16 / 9,
      description: "Width/height aspect ratio (default 16/9).",
    },
    fit: {
      type: "enum",
      enum: ["cover", "contain"],
      default: "cover",
      description: "Image fit mode.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<Image alt="Eiffel Tower" src="https://example.com/eiffel.jpg" aspect={16 / 9} fit="cover" />',
  ],
});

/** All P0 built-in component specs in canonical SPEC §5 order. */
export const BUILTIN_SPECS: readonly ComponentSpec[] = Object.freeze([
  boxSpec,
  textSpec,
  canvasSpec,
  cardSpec,
  rowSpec,
  sliderSpec,
  switchSpec,
  checkboxSpec,
  inputSpec,
  selectSpec,
  buttonSpec,
  statSpec,
  progressSpec,
  chartSpec,
  diffSpec,
  imageSpec,
]);

/** Canonical names of all built-in components in SPEC §5 order. */
export const BUILTIN_COMPONENT_NAMES: readonly string[] = Object.freeze(
  BUILTIN_SPECS.map((spec) => spec.name),
);

/** Return a fresh list of all P0 built-in component specs. */
export function builtinSpecs(): ComponentSpec[] {
  return BUILTIN_SPECS.slice();
}

/** Return a fresh name -> spec map of all P0 built-in component specs. */
export function builtinSpecMap(): Record<string, ComponentSpec> {
  const map: Record<string, ComponentSpec> = {};
  for (const spec of BUILTIN_SPECS) {
    Object.defineProperty(map, spec.name, {
      value: spec,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return map;
}
