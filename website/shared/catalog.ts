/**
 * Shared page catalog for the nsh-intelligent-ui showcase website and player.
 *
 * Pure TS (imported by Bun site generator and by NSH player TSX). Built-in
 * component pages pull canonical summaries, examples and prop specs from
 * `builtinSpecs()` so the docs never drift from the runtime registry.
 */

import { builtinSpecs } from "../../src/prompt/builtin-specs";

export const SITE_NAME = "nsh-intelligent-ui";
export const SITE_VERSION = "0.1.0";
export const PROTOCOL_LABEL = "iui/1";
export const GITHUB_URL = "https://github.com/Wade11s/NSH-intelligent-ui";
export const INSTALL_COMMAND = "nsh add github:Wade11s/NSH-intelligent-ui";
export const DEFAULT_COMMAND = "import { IntelligentAnswer } from \"nsh-intelligent-ui\"";

export interface GroupDef {
  id: string;
  label: string;
  kindLabel: string;
  title: string;
  description: string;
}

export const GROUPS: readonly GroupDef[] = Object.freeze([
  {
    id: "primitives",
    label: "PRIMITIVES",
    kindLabel: "Primitive",
    title: "Low-level primitives",
    description:
      "Token-only layout, typography and drawing surfaces that never accept model-supplied CSS, hex colors or classes.",
  },
  {
    id: "layout",
    label: "LAYOUT",
    kindLabel: "Layout",
    title: "Layout components",
    description:
      "Semantic cards and responsive rows for arranging answer blocks into readable compositions.",
  },
  {
    id: "inputs",
    label: "INPUTS",
    kindLabel: "Input",
    title: "Input controls",
    description:
      "Interactive controls wired into AnswerStore state through bind sugar, events and IU-Action handlers.",
  },
  {
    id: "display",
    label: "DISPLAY",
    kindLabel: "Display",
    title: "Data display",
    description:
      "Metrics, progress, charts, diffs and images — all able to bind to a host source tool or data slot.",
  },
  {
    id: "runtime",
    label: "RUNTIME",
    kindLabel: "Runtime",
    title: "Assembly runtime",
    description:
      "Streaming lexer, bounded expression and logic interpreters, source scheduling and per-node isolation.",
  },
  {
    id: "guardrails",
    label: "GUARDRAILS",
    kindLabel: "Guardrail",
    title: "Security guardrails",
    description:
      "No eval, prop allowlists, budgets and graceful per-node degradation for untrusted model output.",
  },
  {
    id: "scenarios",
    label: "REAL SCENARIOS",
    kindLabel: "Scenario",
    title: "Recorded real-model scenarios",
    description:
      "Replays of the eight curated model traces recorded from real gateways and models in tests/traces/ — no API key needed.",
  },
]);

export interface PageExample {
  title: string;
  description?: string;
  code: string;
}

export interface PageDef {
  slug: string;
  demoId: string;
  group: string;
  kindLabel: string;
  title: string;
  description: string;
  notes: string[];
  usageCode: string;
  composition: string;
  compositionNote?: string;
  examples: PageExample[];
  related: string[];
  specName?: string;
  sourcePath?: string;
  installCode?: string;
}

const groupKind = new Map(GROUPS.map((g) => [g.id, g.kindLabel]));

function page(input: Omit<PageDef, "kindLabel" | "demoId"> & { demoId?: string }): PageDef {
  const kindLabel = groupKind.get(input.group) ?? "Component";
  return {
    ...input,
    demoId: input.demoId ?? input.slug,
    kindLabel,
  };
}

const BUILTIN_FILES: Record<string, string> = {
  Box: "src/ui/box.tsx",
  Text: "src/ui/text.tsx",
  Canvas: "src/ui/canvas.tsx",
  Card: "src/ui/card.tsx",
  Row: "src/ui/row.tsx",
  Slider: "src/ui/slider.tsx",
  Switch: "src/ui/switch.tsx",
  Checkbox: "src/ui/checkbox.tsx",
  Input: "src/ui/input.tsx",
  Select: "src/ui/select.tsx",
  Button: "src/ui/button.tsx",
  Stat: "src/ui/stat.tsx",
  Progress: "src/ui/progress.tsx",
  Chart: "src/ui/chart.tsx",
  Diff: "src/ui/diff.tsx",
  Image: "src/ui/image.tsx",
};

const SPEC_NOTES: Record<string, string[]> = {
  Box: [
    "Box is one of the three low-level primitives. It exposes direction, gap, pad, align, justify, wrap and width strictly as theme token enums — model-authored `class`, `style` or hex strings are rejected by the registry allowlist.",
    "Width presets (`full`, `half`, `third`, `two-thirds`) make it practical to compose custom grids when `Row` is not the right shape.",
  ],
  Text: [
    "Text renders inline Markdown and reactive `{expr}` interpolations with tokenized size, weight and tone props. `mono={true}` selects the monospace token for values, identifiers and protocol snippets.",
    "When `Text` sits inside a block whose children are inline text, inline expressions inherit the parent slot's `data` context.",
  ],
  Canvas: [
    "Canvas executes a logic function in **draw mode** on every redraw: `state` writes, actions and network access are rejected, and every color argument must be a semantic theme token (`chart-1`, `card`, `foreground`, …).",
    "Canvas op budgets (`maxCanvasOps`, hard-capped at 500 per call) and the logic step budget keep runaway drawing loops from freezing the host. Reduced-motion and invalid draw results degrade to a labeled placeholder.",
  ],
  Card: [
    "Card provides a semantic surface (`default`, `muted`, `primary`, `destructive`) with an optional `title` and `subtitle`. It composes blocks and keeps its styling inside the answer theme adapter.",
  ],
  Row: [
    "Row arranges children in equal columns on wide layouts and automatically stacks below 520pt width so dense multi-column answers remain readable on phone viewports.",
  ],
  Slider: [
    "Prefer `bind=\"key\"` over manual `value` + `onChange`: `bind` builds the reactive `value={state.key}` and `set` handler together, seeding `initial` only once so re-renders never reset user input.",
    "`format=\"percent\"` formats fractional values (for example `0.65`) as percentages without model-written string formatting.",
  ],
  Switch: [
    "Switch binds a boolean state cell with `bind` (or `value` + `onChange`) and supports `hint` text and `disabled` expressions so controls can gate each other reactively.",
  ],
  Checkbox: [
    "Checkbox is a state-bound boolean input. Combine it with logic functions or inline `{state.x}` expressions for consent gates, multi-select filters and form validation.",
  ],
  Input: [
    "Input stores strings into state via `bind` and supports `keyboardType` (`default`, `decimal-pad`, `email-address`, `url`), `multiline` and a `submit` IU-Action run when the user presses Enter/Return.",
  ],
  Select: [
    "Options are `{ value, label }` objects (allowlisted as data, never raw JSX). Pair `bind` with `{state.topic}` text or logic functions for dependent UI.",
  ],
  Button: [
    "`onPress` is an IU-Action — `set(...)`, `toggle(...)`, `inc(...)`, `seq(...)`, `call(...)` into host tools, `emit(...)` events, or a logic function call. String literals are never executed as JavaScript.",
    "`busy` and `disabled` accept reactive expressions so a button can lock itself while a `call` tool request is in flight.",
  ],
  Stat: [
    "Stat is a `source`-capable display component: bind `id` + `source` + `args` and a host tool (or server `answer.patch`) supplies `data.value`, `data.temperature` or an error slot, showing loading, data and error states without model-authored state juggling.",
  ],
  Progress: [
    "Progress takes a reactive `value` and `max` (clamped to the valid range), supports `showValue` and semantic `tone`, and can also be driven by a `source` data slot.",
  ],
  Chart: [
    "Chart wraps `nsh/base` plot primitives and supports `line`, `bar`, `area`, `pie` and `scatter`. Stream the tag immediately with a `source` and let `answer.patch` or a client tool deliver `data` asynchronously.",
  ],
  Diff: [
    "Diff compares `before` and `after` strings in `unified` or `split` mode. It is ideal for model-proposed text, prompt or config edits that a user can review inline.",
  ],
  Image: [
    "Image validates its URL scheme and host against the host's `allowedImageHosts` allowlist — userinfo URLs, malformed URLs and unapproved hosts never render.",
    "With `source` + `id`, an image-search tool or `answer.patch` can return `{ src, alt, url }` asynchronously after the answer has already started streaming.",
  ],
};

const SPEC_COMPOSITION: Record<string, string> = {
  Box: "Box\n├── Text\n├── Card\n└── Box",
  Text: "Text\n└── inline Markdown + {expr}",
  Canvas: "```logic (draw function)\n└── Canvas (draw=\"fn\", label, height)",
  Card: "Card\n├── Text\n├── Stat / Chart / Progress\n└── Button",
  Row: "Row\n├── Card / Box\n└── Card / Box",
  Slider: "Slider (bind → state key)\n└── {state.key} in Text / logic",
  Switch: "Switch (bind → boolean state)\n└── conditional {state.flag ? … : …}",
  Checkbox: "Checkbox (bind → boolean state)\n└── form logic / disabled expr",
  Input: "Input (bind → string state)\n└── submit action (call / set / logic)",
  Select: "Select (options + bind)\n└── {state.selection}",
  Button: "Button (label, tone)\n└── onPress IU-Action → set / call / emit / logic",
  Stat: "Stat (source / data slot)\n└── label, value, unit, delta, hint",
  Progress: "Progress\n└── value / max + tone",
  Chart: "Chart (data or source)\n└── nsh/base plot series",
  Diff: "Diff\n└── before / after lines (unified | split)",
  Image: "Image\n└── allowlisted URL + aspect / fit",
};

interface BuiltinSpecLike {
  name: string;
  summary: string;
  props: Record<string, unknown>;
  children?: string;
  position?: string;
  examples?: readonly (string | string[])[];
}

const SPEC_BY_NAME = new Map(
  (builtinSpecs() as unknown as BuiltinSpecLike[]).map((s) => [s.name, s]),
);

function specExampleCode(ex: string | string[]): string {
  return typeof ex === "string" ? ex : ex.join("\n");
}

const SPEC_CURATED: Record<string, PageExample[]> = {
  Box: [
    {
      title: "Token-only row grid",
      code: '<Box direction="row" gap="md" pad="md" surface="card" border wrap>\n  <Box width="half" surface="muted" pad="sm" border>\n    <Text size="xs" tone="muted">Left column</Text>\n    <Text size="lg" weight="semibold">64</Text>\n  </Box>\n  <Box width="half" surface="muted" pad="sm" border>\n    <Text size="xs" tone="muted">Right column</Text>\n    <Text size="lg" weight="semibold">128</Text>\n  </Box>\n</Box>',
    },
    {
      title: "Distribution and alignment",
      description: "`justify=\"between\"` distributes children on the main axis; surfaces use named tokens only.",
      code: '<Box direction="row" justify="between" align="center" pad="sm" surface="muted" border>\n  <Text weight="medium">Build status</Text>\n  <Box direction="row" gap="xs" surface="primary" pad="xs" border>\n    <Text size="xs" tone="default">Passing</Text>\n  </Box>\n</Box>',
    },
  ],
  Text: [
    {
      title: "Typography scale and tones",
      code: '<Text size="2xl" weight="bold">Quarterly summary</Text>\n<Text size="base" tone="muted">Revenue, retention and **operational** notes.</Text>\n<Text size="sm" tone="primary" weight="medium">Updated 5 minutes ago</Text>\n<Text size="sm" mono>protocol = "iui/1" · registry = 16</Text>',
    },
    {
      title: "Reactive inline text",
      description: "`{expr}` reads state live — move the slider and the heading updates without re-sending tokens.",
      code: '<Slider bind="seats" initial={12} min={1} max={100} label="Team seats" />\n<Text size="xl" weight="semibold">Seats selected: {state.seats}</Text>\n<Text tone="muted">Estimated monthly total: ${state.seats * 24}</Text>',
    },
  ],
  Canvas: [
    {
      title: "Reactive bar drawing",
      description: "The draw function reads `state` in read-only mode and redraws when the slider moves.",
      code: '```logic\nfunction drawBars(w, h) {\n  const boost = state.boost ? state.boost : 30;\n  clear("background");\n  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });\n  const values = [0.35, 0.62, boost / 100, 0.78, 0.48];\n  for (let i = 0; i < 5; i = i + 1) {\n    const bh = (h - 40) * values[i];\n    rect(16 + i * 36, h - 20 - bh, 24, bh, { fill: "chart-1", radius: 4 });\n  }\n  text(14, 20, "Boost " + boost + "%", { fill: "foreground", size: "xs" });\n}\n```\n\n<Canvas draw="drawBars" label="Reactive bar chart" height={170} />\n<Slider bind="boost" initial={30} min={10} max={100} label="Third bar" />',
    },
    {
      title: "Grid and path primitives",
      code: '```logic\nfunction drawGrid(w, h) {\n  clear("card");\n  for (let y = 20; y < h; y += 24) {\n    line(8, y, w - 8, y, { stroke: "border", strokeWidth: 1 });\n  }\n  circle(w * 0.3, h * 0.5, 26, { fill: "chart-2", stroke: "foreground", strokeWidth: 2 });\n  circle(w * 0.68, h * 0.42, 18, { fill: "chart-4", stroke: "destructive", strokeWidth: 2 });\n  text(w / 2 - 34, h - 14, "Semantic tokens", { fill: "muted-foreground", size: "xs" });\n}\n```\n\n<Canvas draw="drawGrid" label="Geometric token demo" height={170} />',
    },
  ],
  Card: [
    {
      title: "Metric summary card",
      code: '<Card title="Weekly active teams" subtitle="Rolling 7 days">\n  <Stat label="Active teams" value={1284} delta={8.4} unit="teams" hint="Up from 1,184 last week" />\n  <Progress label="Onboarding goal" value={82} max={100} />\n</Card>',
    },
    {
      title: "Semantic tones",
      code: '<Box direction="column" gap="sm">\n  <Card title="Default surface" subtitle="Neutral container">\n    <Text tone="muted">Uses card, card-foreground and border tokens.</Text>\n  </Card>\n  <Card title="Muted surface" tone="muted">\n    <Text size="sm">Secondary grouping without extra chrome.</Text>\n  </Card>\n</Box>',
    },
  ],
  Row: [
    {
      title: "Two-column metric grid",
      description: "Side-by-side on desktop widths (≥520pt); automatically stacks inside narrow phone frames.",
      code: '<Row columns={2} gap={12}>\n  <Card title="Latency"><Stat label="p95" value={142} unit="ms" delta="-18" /></Card>\n  <Card title="Errors"><Stat label="Error rate" value={0.2} unit="%" delta={0.05} tone="primary" /></Card>\n</Row>',
    },
    {
      title: "Wrapping action chips",
      code: '<Row wrap gap={8} align="center">\n  <Button label="Approve" tone="primary" onPress={() => set("decision", "approved")} />\n  <Button label="Request changes" tone="secondary" onPress={() => set("decision", "changes")} />\n  <Text size="sm" tone="muted">Decision: {state.decision ? state.decision : "pending"}</Text>\n</Row>',
    },
  ],
  Slider: [
    {
      title: "Bound numeric state",
      code: '<Slider bind="temp" initial={21} min={16} max={30} step={1} label="Target temperature" />\n<Text size="lg" weight="semibold">Setpoint: {state.temp} °C</Text>',
    },
    {
      title: "Percent format with disabled gate",
      code: '<Switch bind="locked" initial={false} label="Lock brightness" />\n<Slider bind="brightness" initial={0.65} min={0} max={1} step={0.05} format="percent" label="Brightness" disabled={state.locked} />\n<Progress label="Current brightness" value={state.brightness ? state.brightness : 0.65} max={1} />',
    },
  ],
  Switch: [
    {
      title: "Toggle with reactive hint",
      code: '<Switch bind="live" initial={true} label="Live updates" hint="Streams patches as tools return." />\n<Text size="sm" tone={state.live ? "primary" : "muted"}>\n  {state.live ? "Receiving live telemetry…" : "Updates paused — showing last snapshot."}\n</Text>',
    },
    {
      title: "Conditional detail surface",
      code: '<Switch bind="details" initial={false} label="Show advanced diagnostics" />\n<Card title="Connection" subtitle={state.details ? "WebSocket · gateway loopback" : undefined} tone={state.details ? "primary" : "default"}>\n  <Text size="sm">{state.details ? "Latency 12 ms · reconnects automatic · protocol iui/1" : "Toggle diagnostics for connection metadata."}</Text>\n</Card>',
    },
  ],
  Checkbox: [
    {
      title: "Multi-select checklist",
      code: '<Checkbox bind="flight" initial={true} label="Flights included" />\n<Checkbox bind="hotel" initial={true} label="Hotel included" />\n<Checkbox bind="insurance" label="Travel insurance" />\n<Text weight="semibold">\n  Bundle: {(state.flight ? 320 : 0) + (state.hotel ? 480 : 0) + (state.insurance ? 45 : 0)} USD\n</Text>',
    },
  ],
  Input: [
    {
      title: "Live-bound text input",
      code: '<Input bind="city" initial="Seattle" label="Departure city" placeholder="City name" />\n<Text size="sm" tone="muted">Searching routes from {state.city}</Text>',
    },
    {
      title: "Submit action with logic",
      code: '```logic\nfunction saveNote() {\n  set("savedText", state.note ? state.note : "");\n}\n```\n\n<Input bind="note" initial="" label="Release note" placeholder="Ship on Friday…" submit={saveNote()} />\n<Button label="Save note" onPress={saveNote()} />\n<Text tone="primary">Saved: {state.savedText ? state.savedText : "(nothing yet)"}</Text>',
    },
  ],
  Select: [
    {
      title: "Dependent options",
      code: '<Select bind="region" initial="us-west" label="Region" options={[{ value: "us-west", label: "US West" }, { value: "us-east", label: "US East" }, { value: "eu-central", label: "EU Central" }]} />\n<Text size="sm">Selected region: {state.region}</Text>',
    },
  ],
  Button: [
    {
      title: "Semantic tones",
      code: '<Box direction="row" gap="sm" wrap>\n  <Button label="Primary" tone="primary" onPress={() => set("lastAction", "primary")} />\n  <Button label="Secondary" tone="secondary" onPress={() => set("lastAction", "secondary")} />\n  <Button label="Ghost" tone="ghost" onPress={() => set("lastAction", "ghost")} />\n</Box>\n<Text size="sm" tone="muted">Last pressed: {state.lastAction ? state.lastAction : "none"}</Text>',
    },
    {
      title: "Increment, toggle and disabled expressions",
      code: '<Button label="Increment counter" onPress={() => set("count", (state.count ? state.count : 0) + 1)} />\n<Button label="Reset" tone="secondary" onPress={() => set("count", 0)} disabled={!state.count} />\n<Text size="lg" weight="semibold">Count: {state.count ? state.count : 0}</Text>',
    },
  ],
  Stat: [
    {
      title: "Live source-bound metric",
      description: "Calls a host `tools` function for `weather.forecast` and fills the loading slot when it resolves.",
      code: '<Row columns={2} gap={12}>\n  <Stat id="stat-temp-sea" label="Seattle" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" hint="Live host tool" />\n  <Stat id="stat-temp-pdx" label="Portland" source="weather.forecast" args={{ city: "Portland" }} unit="°C" hint="Live host tool" />\n</Row>',
    },
    {
      title: "Explicit value, delta and tones",
      code: '<Stat label="Monthly recurring revenue" value={48200} unit="USD" delta={12.4} hint="vs. 42,870 last month" tone="primary" />\n<Stat label="Churn" value={1.1} unit="%" delta={-0.3} hint="Monthly logo churn" />',
    },
  ],
  Progress: [
    {
      title: "Bound progress",
      code: '<Slider bind="completed" initial={6} min={0} max={10} label="Tasks completed" />\n<Progress label="Sprint completion" value={state.completed} max={10} showValue />\n<Progress label="Storage used" value={state.completed * 0.09} max={1} tone="destructive" />',
    },
  ],
  Chart: [
    {
      title: "Line, bar and area presets",
      code: '<Chart type="bar" title="Quarterly revenue" xLabel="Quarter" yLabel="USD k" height={170} data={[{ label: "Q1", value: 42 }, { label: "Q2", value: 58 }, { label: "Q3", value: 71 }, { label: "Q4", value: 96 }]} />\n<Chart type="pie" title="Traffic share" height={170} data={[{ label: "Search", value: 45 }, { label: "Direct", value: 30 }, { label: "Referral", value: 25 }]} />',
    },
    {
      title: "Source-bound chart",
      description: "Streams the `<Chart>` tag first; the host `pace.history` tool supplies series data asynchronously.",
      code: '<Chart id="chart-pace" type="line" source="pace.history" title="Last 8 five-kilometre runs" xLabel="Run" yLabel="min/km" height={190} />',
    },
  ],
  Diff: [
    {
      title: "Unified diff",
      code: '<Diff mode="unified" before={"timeout = 30\\nretries = 2"} after={"timeout = 60\\nretries = 4"} />',
    },
    {
      title: "Copy editing review",
      code: '<Diff mode="split" before="We ship on Friday with a small group." after="We ship on Thursday with design partners, then review feedback every Friday." />',
    },
  ],
  Image: [
    {
      title: "Allowlisted static URL",
      code: '<Image src="https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower_(21711295373).jpg?width=1200" alt="Eiffel Tower at golden hour" aspect={16 / 9} fit="cover" />',
    },
    {
      title: "Source-bound image search",
      description: "An `image.search` host tool returns `{ src, alt }` into the bound node slot.",
      code: '<Image id="img-forest" source="image.search" args={{ query: "misty pine forest" }} alt="Misty pine forest" aspect={16 / 9} fit="cover" />',
    },
  ],
};

const BUILTIN_GROUP: Record<string, string> = {
  Box: "primitives",
  Text: "primitives",
  Canvas: "primitives",
  Card: "layout",
  Row: "layout",
  Slider: "inputs",
  Switch: "inputs",
  Checkbox: "inputs",
  Input: "inputs",
  Select: "inputs",
  Button: "inputs",
  Stat: "display",
  Progress: "display",
  Chart: "display",
  Diff: "display",
  Image: "display",
};

const BUILTIN_RELATED: Record<string, string[]> = {
  Box: ["row", "card", "text"],
  Text: ["box", "expressions", "card"],
  Canvas: ["logic", "box", "guardrails"],
  Card: ["row", "box", "stat"],
  Row: ["box", "card", "stat"],
  Slider: ["actions-state", "progress", "expressions"],
  Switch: ["checkbox", "actions-state", "expressions"],
  Checkbox: ["switch", "actions-state", "button"],
  Input: ["select", "button", "quiz-form"],
  Select: ["input", "checkbox", "quiz-form"],
  Button: ["actions-state", "sources", "logic"],
  Stat: ["sources", "card", "weather-compare"],
  Progress: ["slider", "stat", "bagel-scaling"],
  Chart: ["sources", "pace-5k", "stat"],
  Diff: ["draft-diff", "card", "text"],
  Image: ["sources", "image-search", "guardrails"],
};

const builtinPages: PageDef[] = Object.entries(BUILTIN_GROUP).map(([name, group]) => {
  const spec = SPEC_BY_NAME.get(name)!;
  const canonical = (spec.examples ?? []).map((ex) => ({
    title: "Canonical spec example",
    description: "Example published in the component's ComponentSpec (shared with prompt and validator).",
    code: specExampleCode(ex),
  }));
  const curated = SPEC_CURATED[name] ?? [];
  const seen = new Set<string>();
  const examples = [...curated, ...canonical].filter((ex) => {
    if (seen.has(ex.code)) return false;
    seen.add(ex.code);
    return true;
  });
  const id = name.toLowerCase();
  const notes = [...(SPEC_NOTES[name] ?? [])];
  return page({
    slug: id === "intelligent-answer" ? id : name.toLowerCase(),
    group,
    specName: name,
    title: name,
    description: spec.summary,
    notes,
    usageCode: `<IntelligentAnswer source={\`${examples[0].code.replace(/`/g, "\\`")}\`} />`,
    composition: SPEC_COMPOSITION[name] ?? `${name}\n└── children`,
    compositionNote:
      "Built-in components are resolved through the answer ComponentRegistry inside `<IntelligentAnswer>`. Model output supplies only allowlisted props and expression/action ASTs — never TSX or `nsh` imports.",
    examples,
    related: BUILTIN_RELATED[name],
    sourcePath: BUILTIN_FILES[name],
  });
});

const runtimePages: PageDef[] = [
  page({
    slug: "streaming",
    demoId: "streaming",
    group: "runtime",
    title: "Streaming Answers",
    description: "Compile IUI Markdown incrementally as tokens arrive — partial tags hold back cleanly.",
    notes: [
      "The `StreamLexer` scans the retained raw prefix on every delta, emitting only plans whose closing `>` has arrived. Unclosed tags, code fences and inline expressions stay hidden or in a loading state instead of flashing broken markup.",
      "`AnswerStore.pushDelta` caps raw answer characters (`maxAnswerChars`), deduplicates diagnostics and marks `truncated` + `E_ANSWER_TOO_LARGE` on overflow while still rendering the valid prefix.",
      "Press **Replay** to watch a recorded model answer arrive token by token; switch speed with the toolbar selector or jump straight to the final frame with **Instant**.",
    ],
    usageCode: `<IntelligentAnswer\n  source={() => rawText()}\n  streaming={() => !done()}\n  tools={clientTools}\n/>`,
    composition: "SSE `answer.delta` frames\n→ AnswerStore.text / streaming\n→ StreamLexer (scan + validate)\n→ per-plan ComponentSpec checks\n→ React-free NSH native tree",
    compositionNote: "One `<IntelligentAnswer>` instance maps each lexer plan to a keyed plan view; streaming updates patch props in place instead of remounting unaffected siblings.",
    examples: [
      {
        title: "Emit tags early, explain after",
        code: 'Here is the rollout plan, with live controls rendered before the explanation finishes.\n\n<Slider bind="rollout" initial={25} min={0} max={100} label="Rollout %" />\n<Progress label="Traffic moved" value={state.rollout ? state.rollout : 25} max={100} />\n\nWe begin with a **25% canary** in one availability zone, watch error budgets for thirty minutes, and only widen the cohort once latency and saturation stay flat.',
      },
      {
        title: "Streaming prose with inline math",
        code: "A 12-person team shipping **two** releases per week handles about `{12 * 2}` team-releases per week.\n\n<Card title=\"Throughput\"><Stat label=\"Releases per week\" value={12 * 2} unit=\"/wk\" /></Card>",
      },
    ],
    related: ["intelligent-answer", "logic", "weather-compare"],
  }),
  page({
    slug: "intelligent-answer",
    demoId: "intelligent-answer",
    group: "runtime",
    title: "IntelligentAnswer",
    description: "The assembly component that turns untrusted IUI Markdown into live, isolated native views.",
    notes: [
      "`<IntelligentAnswer>` combines the StreamLexer, ComponentRegistry, LogicRuntime, AnswerStore and per-node ErrorBoundaries. Unknown tags or bad props never blank-screen the answer.",
      "Host-supplied `tools` power both `source` slots and `call(...)` actions. `onEvent` receives `emit(...)` events, and `onDiagnostic` streams bounded protocol/lexer/runtime diagnostics to host telemetry.",
      "Pass a host-owned `store` to persist state across parent re-renders or feed frames directly through `store.ingest(...)`; `reset()` and swapping `props.store` keep subscriptions intact.",
    ],
    usageCode: `import { IntelligentAnswer } from "nsh-intelligent-ui";\n\n<IntelligentAnswer\n  source={answerText}\n  streaming={isStreaming}\n  tools={tools}\n  allowedImageHosts={["images.example.com"]}\n  allowInlineExpressions\n  allowLogic\n  onDiagnostic={(d) => console.log(d.code, d.message)}\n  onEvent={(event) => hostEvents.emit(event)}\n/>`,
    composition: "<IntelligentAnswer>\n└── IntelligentAnswerSession (store-keyed <Each>)\n    ├── LogicRuntime + expr/action function tables\n    ├── StreamLexer → Map<NodeKey, NodePlan>\n    └── Each plan → NodeBoundary → ComponentRegistry view",
    examples: [
      {
        title: "Mixed Markdown and widgets",
        code: '# Launch readiness\n\nEverything below is **model-authored IUI Markdown** rendered through the real runtime.\n\n<Row columns={2} gap={12}>\n  <Stat label="Readiness" value={92} unit="%" delta={4} />\n  <Stat label="Open risks" value={2} hint="Both mitigated" />\n</Row>\n\n<Button label="Acknowledge" onPress={() => set("ack", true)} />\n<Text tone="primary">{state.ack ? "Acknowledged ✓" : "Awaiting acknowledgement"}</Text>',
      },
    ],
    related: ["streaming", "custom-components", "sources", "guardrails"],
    sourcePath: "src/answer/answer.tsx",
    installCode: DEFAULT_COMMAND,
  }),
  page({
    slug: "logic",
    demoId: "logic",
    group: "runtime",
    title: "IU-Logic Blocks",
    description: "Bounded `logic` fenced blocks define pure helpers, actions and Canvas draw functions without eval.",
    notes: [
      "`logic` blocks are parsed into an AST and executed by a step-budgeted interpreter (`maxLogicBlockBytes`, `maxLogicFuncs`, `maxLogicFuncNodes`, `maxLogicSteps`, `maxLogicCallDepth`).",
      "Function names are shared by name into IU-Expr and IU-Action contexts. Nested IU-Logic ↔ IU-Expr calls share a **single** live step counter so mutual recursion cannot multiply budgets.",
      "Functions used from read-only expressions or Canvas draw mode cannot mutate state or dispatch actions.",
    ],
    usageCode: `<IntelligentAnswer source={answerWithLogic} allowLogic tools={tools} />`,
    composition: "```logic fenced block\n└── Parser AST (no JS evaluation)\n    ├── createExprFunctions (read-only)\n    ├── createLogicActionFunctions (mutable)\n    └── CanvasRunner (draw mode, maxCanvasOps)",
    examples: [
      {
        title: "Unit conversion helpers",
        code: '```logic\nfunction cToF(c) {\n  return round(c * 9 / 5 + 32);\n}\nfunction describe(c) {\n  if (c >= 28) { return "hot"; }\n  if (c >= 18) { return "mild"; }\n  return "cool";\n}\n```\n\n<Slider bind="c" initial={22} min={-5} max={40} label="Celsius" />\n<Text size="lg" weight="semibold">{state.c} °C = {cToF(state.c ? state.c : 22)} °F</Text>\n<Text tone="primary">It feels {describe(state.c ? state.c : 22)} today.</Text>',
      },
      {
        title: "Array reduction in logic",
        code: '```logic\nfunction totalCost(count) {\n  const n = count ? count : 1;\n  const unit = 18;\n  return n * unit - (n >= 5 ? n : 0);\n}\n```\n\n<Slider bind="qty" initial={5} min={1} max={20} label="Quantity (5+ gets $1 discount each)" />\n<Text size="xl" weight="semibold">Total: ${totalCost(state.qty)}</Text>',
      },
    ],
    related: ["expressions", "canvas", "bagel-scaling"],
    installCode: DEFAULT_COMMAND,
  }),
  page({
    slug: "expressions",
    demoId: "expressions",
    group: "runtime",
    title: "IU-Expr & Inline Scope",
    description: "Sandboxed `{expr}` interpolation over `state`, slot `data` and allowlisted builtins.",
    notes: [
      "IU-Expr is an AST expression interpreter — property access is restricted, function calls resolve only through the registry's callable allowlist, and array builtins skip getters and charge element budgets.",
      "Inline `{expr}` inside a source- or data-bound node's children receives that node's `data` slot value (`data.temperature`, `data.foo`), matching attribute expressions.",
    ],
    usageCode: `<IntelligentAnswer source={text} allowInlineExpressions />`,
    composition: "{expr} text\n→ IU-Expr parser (LRU AST cache)\n→ evaluator (steps, depth, output caps)\n└── scope: { state, data, ...builtins }",
    examples: [
      {
        title: "Builtins over reactive state",
        code: '<Slider bind="price" initial={40} min={10} max={200} label="Unit price" />\n<Slider bind="count" initial={3} min={1} max={30} label="Quantity" />\n<Text size="lg" weight="semibold">Subtotal: ${(state.price ? state.price : 40) * (state.count ? state.count : 3)}</Text>\n<Text tone="muted">Double check: {join(["label", str((state.price ? state.price : 40) * (state.count ? state.count : 3))], " = ")}</Text>',
      },
    ],
    related: ["logic", "slider", "text"],
    installCode: DEFAULT_COMMAND,
  }),
  page({
    slug: "sources",
    demoId: "sources",
    group: "runtime",
    title: "Sources & Host Tools",
    description: "Bind UI nodes to named host tools with loading, data, error and server-patch lifecycles.",
    notes: [
      "`source` only ever names a host-provided tool (`tools` prop or server gateway scheduler) — the model cannot make arbitrary network requests.",
      "The runtime `ClientSourceScheduler` dedupes canonical `(id, source, args)` requests, aborts in-flight requests when arguments change or nodes unmount, and defers to server `answer.patch` frames (`isServerPatched`).",
      "`call('tool.name', args, 'key')` from a Button action writes results into a data slot so later expressions and `data` props can read them reactively.",
    ],
    usageCode: `<IntelligentAnswer\n  source={answer}\n  tools={{\n    "weather.forecast": async (args, opts) => fetchWeather(args, opts?.signal),\n  }}\n/>`,
    composition: "Node source=\"tool.name\"\n└── ClientSourceScheduler (canonical dedupe + AbortController)\n    ├── local tools call (client) OR gateway scheduler (serverManaged)\n    └── AnswerStore.patch(key, data) / patchError(key, err)",
    examples: [
      {
        title: "Button-triggered tool call into a slot",
          description: "Press the button to run a local host tool and write its result into `state.stock`.",
          code: '<Button label="Load ACME quote" tone="primary" onPress={() => call("quote.lookup", { symbol: "ACME" }, "stock")} />\n<Text size="sm" tone="muted">Last price: {state.stock ? state.stock.price : "press Load"}</Text>',
      },
    ],
    related: ["stat", "image-search", "weather-compare"],
    installCode: DEFAULT_COMMAND,
  }),
  page({
    slug: "actions-state",
    demoId: "actions-state",
    group: "runtime",
    title: "Actions & Transactions",
    description: "IU-Action handlers run atomically with state write caps and transactional rollback.",
    notes: [
      "Actions execute `set`, `toggle`, `inc`, `seq`, `call` and `emit` against `stateApi`. State keys, payload sizes and write budgets are enforced before commit.",
      "If a batched logic write is rejected mid-sequence, earlier writes roll back without leaving phantom `undefined` keys behind and queued `emit`/`call` side effects are not dispatched.",
      "`onEvent` on `<IntelligentAnswer>` receives `emit(name, payload)` events for host-UI integration.",
    ],
    usageCode: `<IntelligentAnswer\n  source={answer}\n  onEvent={(event) => hostBus.publish(event.name, event.payload)}\n/>`,
    composition: "Button onPress (IU-Action AST)\n└── LogicRuntime / ActionRuntime transaction\n    ├── stateApi set / toggle / inc (budgeted)\n    ├── rollback on failed commit (no phantom keys)\n    └── emit host event / call host tool",
    examples: [
      {
        title: "Toggle, increment and reset",
        code: '<Box direction="row" gap="sm" wrap>\n  <Button label="Add item" onPress={() => set("items", (state.items ? state.items : 0) + 1)} />\n  <Button label="Toggle featured" tone="secondary" onPress={() => set("featured", !(state.featured ? state.featured : false))} />\n  <Button label="Clear" tone="ghost" onPress={() => set("items", 0)} />\n</Box>\n<Text size="lg">Items: {state.items ? state.items : 0} · Featured: {state.featured ? "yes" : "no"}</Text>',
      },
    ],
    related: ["button", "slider", "logic"],
    installCode: DEFAULT_COMMAND,
  }),
  page({
    slug: "custom-components",
    demoId: "custom-components",
    group: "runtime",
    title: "Host Components & Overrides",
    description: "Register domain components alongside the built-ins, or override a built-in implementation with your own.",
    notes: [
      "`components` maps PascalCase names to either a host implementation (keeping the canonical built-in spec and prop allowlist) or `{ spec, impl }` via `defineComponentSpec` for brand-new domain widgets.",
      "Host components receive evaluated reactive props, `data` and `state` accessors plus `key`/`id`, and render ordinary NSH views with semantic theme tokens.",
      "Host components must be included in the `tools`/prompt options you give the model (or `builtinSpecs` + host specs when calling `buildSystemPrompt`).",
    ],
    usageCode: `const components = {\n  StockQuote: { spec: stockQuoteSpec, impl: StockQuoteImpl },\n};\n\n<IntelligentAnswer source={answer} components={components} />`,
    composition: "<IntelligentAnswer components={{ StockQuote, Card }}>\n├── built-in map (builtinComponents())\n├── themeAdapter overrides\n├── host `components` overrides & additions\n└── validated ComponentRegistry",
    examples: [
      {
        title: "Host-registered StockQuote",
        description: "Rendered by the custom host implementation registered in this page's live demo.",
        code: '<StockQuote id="stock-acme" symbol="ACME" source="quote.lookup" args={{ symbol: "ACME" }} currency="USD" note="Host domain widget" />',
      },
    ],
    related: ["intelligent-answer", "sources", "themes"],
    installCode: DEFAULT_COMMAND,
  }),
];

const guardrailPages: PageDef[] = [
  page({
    slug: "guardrails",
    demoId: "guardrails",
    group: "guardrails",
    title: "Degradation & Budgets",
    description: "Untrusted model output degrades node-by-node — never blank-screens and never runs dynamic code.",
    notes: [
      "The live preview intentionally mixes **valid components**, an **unknown component** (`<Marquee>`), a **blocked image host**, a **non-allowlisted prop** (`class`) and a **runaway Canvas loop** that hits the step budget.",
      "Each failure is isolated to its own node boundary: valid siblings keep rendering and interacting, diagnostics are collected in a bounded collector and surfaced through `onDiagnostic`.",
      "No `eval`, `new Function` or dynamic code execution exists anywhere in `src/` or `server/` — enforced by `scripts/audit-no-eval.sh` in CI.",
    ],
    usageCode: `<IntelligentAnswer\n  source={untrustedModelOutput}\n  allowedImageHosts={[]}\n  onDiagnostic={(d) => telemetry.record(d.code)}\n/>`,
    composition: "Untrusted model text\n→ allowlist registry (unknown tag / unknown prop diagnostics)\n→ URL scheme + host checks (Image / links)\n→ AST interpreters + step/call budgets\n└── per-node ErrorBoundary + labeled placeholders",
    examples: [
      {
        title: "Unknown component alongside a healthy Card",
        code: 'Valid content renders above and below.\n\n<Marquee speed="fast">untrusted custom tag</Marquee>\n\n<Card title="Still healthy"><Text>Isolation worked — this Card never crashed.</Text></Card>',
      },
      {
        title: "Image host blocked by allowlist",
        code: 'This remote image is not on the host allowlist:\n\n<Image src="https://evil.example/tracker.png" alt="Unapproved host image" aspect={16 / 9} />\n\nSafe markdown link check: [https link](https://example.com)',
      },
      {
        title: "Runaway logic budget abort",
        code: '```logic\nfunction spinForever() {\n  let x = 0;\n  while (true) { x = x + 1; }\n  return x;\n}\n```\n\n<Button label="Try runaway loop" onPress={() => set("x", spinForever())} />\n<Text size="sm" tone="muted">Pressing the button terminates at `maxLogicSteps` and records a budget diagnostic instead of hanging the app.</Text>',
      },
    ],
    related: ["canvas", "sources", "intelligent-answer"],
    sourcePath: "scripts/audit-no-eval.sh",
    installCode: DEFAULT_COMMAND,
  }),
];

const SCENARIO_SPECS = [
  {
    slug: "weather-compare",
    traceKey: "weather-compare",
    title: "Weather Compare",
    description: "Source-bound Stats in two Cards patched by real `weather.forecast` results.",
    notes: [
      "Recorded from a live model gateway (`workbuddy-ai/deepseek-v4.1-flash-sg`). The model emits `<Row>` and two `<Card>` blocks with `source=\"weather.forecast\"` Stat nodes, then writes comparison prose.",
      "As `answer.patch` frames arrive, Seattle and Portland Stat slots fill in temperature, humidity, wind and high/low data — no manual host layout code.",
    ],
    related: ["stat", "row", "sources"],
  },
  {
    slug: "bagel-scaling",
    traceKey: "bagel-scaling",
    title: "Recipe Scaling",
    description: "IU-Logic functions + `Slider` `bind` + inline `{expr}` math in a real model answer.",
    notes: [
      "The model chooses a small `logic` helper pair (`flourGrams`, `waterGrams`), a bound `Slider` and inline `{flourGrams(state.bagels)}` expressions.",
      "Drag the slider after replay finishes — every derived gram total recomputes locally with zero model round-trips.",
    ],
    related: ["slider", "logic", "expressions"],
  },
  {
    slug: "pace-5k",
    traceKey: "pace-5k",
    title: "5K Pace Trend",
    description: "Line `Chart` streamed first, filled asynchronously by a `pace.history` patch.",
    notes: [
      "The `<Chart>` tag references `source=\"pace.history\"` with `id=\"pace\"`; the model writes eight sentences of interpretation while the chart skeleton is visible.",
      "When `answer.patch` arrives, the line series renders with min/km axes and real run splits.",
    ],
    related: ["chart", "sources", "stat"],
  },
  {
    slug: "draft-diff",
    traceKey: "draft-diff",
    title: "Draft Diff",
    description: "Launch announcement edits rendered as a unified `Diff` block.",
    notes: [
      "For text-editing requests, the model wraps `before` and `after` strings in a `Diff` component with escaped newlines, followed by plain prose explaining what changed.",
    ],
    related: ["diff", "text", "intelligent-answer"],
  },
  {
    slug: "quiz-form",
    traceKey: "quiz-form",
    title: "Quiz Form",
    description: "`Select`, `Input`, `Checkbox` and `Button` orchestrated by an IU-Logic `submitQuiz` action.",
    notes: [
      "All form state lives in `AnswerStore`. Choosing a topic, entering a name and pressing **Submit** runs `submitQuiz()` from the model's `logic` block.",
      "The confirmation line reads `{state.submitted ? ... : ...}` reactively — demonstrating multi-widget state coordination from pure model markup.",
    ],
    related: ["select", "input", "button"],
  },
  {
    slug: "chit-chat",
    traceKey: "chit-chat",
    title: "Plain Conversation",
    description: "When asked for plain chat, the model emits prose only — and nothing extra is drawn.",
    notes: [
      "Generative UI is not forced onto every turn. Here the real model reply contains zero component tags, rendering as clean native Markdown.",
    ],
    related: ["text", "intelligent-answer", "streaming"],
  },
  {
    slug: "image-search",
    traceKey: "image-search",
    title: "Image Search",
    description: "`Image` with `source=\"image.search\"` resolved by a patch, followed by landmark facts.",
    notes: [
      "The model streams a heading and `<Image id=\"eiffel\" source=\"image.search\" …>` first; the image data arrives in a patch and renders from Wikimedia Commons.",
      "This trace was recorded from `auto/kimi-k3.2-flash` and includes a pre-trigger early image tool call.",
    ],
    related: ["image", "sources", "stat"],
  },
  {
    slug: "custom-primitive",
    traceKey: "custom-primitive",
    title: "Canvas Sunset Simulator",
    description: "Low-level `Canvas` + `logic` draw function stepping a parabola sun over warm token bands.",
    notes: [
      "The model wrote a full procedural scene — sky bands, ground, parabolic sun path, rays and step controls — using only theme color tokens and logic budget steps.",
      "After replay completes, press **Later** to advance `state.time` and watch Canvas redraw reactively.",
    ],
    related: ["canvas", "logic", "bagel-scaling"],
  },
];

export const SCENARIO_SHORT_PROMPTS: Record<string, string> = {
  "weather-compare": "Compare the current weather in Seattle and Portland side by side.",
  "bagel-scaling": "Scale my bagel recipe (60 g flour, 36 g water per bagel) for a batch — with an adjustable slider.",
  "pace-5k": "Show my last eight 5K paces as a trend line and explain what the data means.",
  "draft-diff": "Show what changed between the two drafts of our launch announcement.",
  "quiz-form": "Create a short quiz form with topic, name, agreement checkbox and a Submit button.",
  "chit-chat": "Let's just chat for a moment — plain text only, no interface widgets.",
  "image-search": "Find an image of the Eiffel Tower for me and tell me about it.",
  "custom-primitive": "Build a sunset simulator with the low-level primitives — step time forward with a button.",
};

const SCENARIO_EXAMPLES: Record<string, PageExample[]> = {
  "weather-compare": [
    {
      title: "The Stat source pattern this trace uses",
      code: '<Row columns={2} gap={12}>\n  <Stat id="sea" label="Seattle" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" />\n  <Stat id="pdx" label="Portland" source="weather.forecast" args={{ city: "Portland" }} unit="°C" />\n</Row>',
    },
  ],
  "bagel-scaling": [
    {
      title: "Logic helpers + bound slider",
      code: '```logic\nfunction flourGrams(bagels) { return round(bagels * 60); }\nfunction waterGrams(bagels) { return round(bagels * 36); }\n```\n\n<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />\n<Text size="lg" weight="semibold">Flour: {flourGrams(state.bagels)} g · Water: {waterGrams(state.bagels)} g</Text>',
    },
  ],
  "pace-5k": [
    {
      title: "Chart with source tool",
      code: '<Chart id="pace" type="line" source="pace.history" args={{}} title="Last eight 5K paces" xLabel="Run" yLabel="Pace (min/km)" height={210} />',
    },
  ],
  "draft-diff": [
    {
      title: "Diff tag pattern from the trace",
      code: '<Diff id="draft-diff" mode="unified" before={"We will ship on Friday."} after={"We will ship on Thursday."} />',
    },
  ],
  "quiz-form": [
    {
      title: "Form subset using the same primitives",
      code: '```logic\nfunction submitQuiz() { set("submitted", true); }\n```\n\n<Select bind="topic" initial="math" label="Topic" options={[{ value: "math", label: "Math" }, { value: "science", label: "Science" }]} />\n<Input bind="name" initial="" label="Your name" placeholder="Ada" />\n<Button label="Submit" tone="primary" onPress={() => submitQuiz()} />\n<Text>{state.submitted ? "Submitted!" : "Ready when you are."}</Text>',
    },
  ],
  "chit-chat": [
    {
      title: "Plain Markdown answer",
      code: "No widgets needed here — just a thoughtful **Markdown** paragraph with a small list:\n\n- A cup of coffee\n- A quiet ten minutes\n- A good book",
    },
  ],
  "image-search": [
    {
      title: "Image source pattern from the trace",
      code: '<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />',
    },
  ],
  "custom-primitive": [
    {
      title: "Token-only Canvas pattern",
      code: '```logic\nfunction drawSky(w, h) {\n  clear("background");\n  rect(0, h * 0.6, w, h * 0.4, { fill: "card", stroke: "border", strokeWidth: 1 });\n  circle(w * 0.5, h * 0.6, 24, { fill: "chart-3", stroke: "chart-4", strokeWidth: 2 });\n}\n```\n\n<Canvas draw="drawSky" label="Sunset token scene" height={180} />',
    },
  ],
};

const scenarioPages: PageDef[] = SCENARIO_SPECS.map((s) =>
  page({
    slug: s.slug,
    group: "scenarios",
    title: s.title,
    description: s.description,
    notes: [
      ...s.notes,
      "Replay timing is compacted and chunked for viewing; press **Replay** to watch it again, switch **1× / 2× / 4×** playback speed, or click **Instant** to apply the complete trace immediately.",
    ],
    usageCode: `// Replays recorded iui/1 frames through the real store + component pipeline:\nconst store = new AnswerStore();\nstore.ingest({ type: "answer.delta", text: delta });\nstore.ingest({ type: "answer.patch", key, data });\nstore.ingest({ type: "answer.done", finishReason: "stop" });`,
    composition: "tests/traces/*.jsonl (real gateway recording)\n└── Timed replay → AnswerStore.ingest(frame)\n    ├── answer.delta → store.text → StreamLexer\n    ├── answer.patch → AnswerStore.patch (server-owned slot)\n    └── answer.done → store.streaming() = false",
    examples: SCENARIO_EXAMPLES[s.slug] ?? [],
    related: s.related,
    installCode: "bun scripts/run-scenarios.ts",
  }),
);

export const PAGES: readonly PageDef[] = Object.freeze([
  ...builtinPages,
  ...runtimePages,
  ...guardrailPages,
  ...scenarioPages,
]);

export const PAGE_MAP: ReadonlyMap<string, PageDef> = new Map(
  PAGES.map((p) => [p.slug, p]),
);

/** Scenario demoId -> trace key mapping used by the player. */
export const SCENARIO_TRACE_BY_DEMO: Record<string, string> = Object.fromEntries(
  SCENARIO_SPECS.map((s) => [s.slug, s.traceKey]),
);

/** Spec prop metadata serialized for API reference tables. */
export interface ApiPropRow {
  name: string;
  type: string;
  default: string;
  required: boolean;
  description: string;
  enumValues?: string[];
}

export interface ApiSpecTable {
  name: string;
  summary: string;
  children?: string;
  position?: string;
  source?: boolean;
  props: ApiPropRow[];
  events: { name: string; args: string[] }[];
}

export function apiTableForSpec(specName: string): ApiSpecTable | undefined {
  const spec = SPEC_BY_NAME.get(specName) as unknown as {
    name: string;
    summary: string;
    props: Record<string, {
      type: string;
      enum?: string[];
      default?: unknown;
      required?: boolean;
      description?: string;
    }>;
    children?: string;
    position?: string;
    source?: boolean;
    events?: Record<string, { args?: Record<string, unknown> }>;
  } | undefined;
  if (!spec) return undefined;
  const props = Object.entries(spec.props).map(([name, p]) => ({
    name,
    type: p.type,
    default: p.default !== undefined ? JSON.stringify(p.default) : "—",
    required: p.required === true,
    description: p.description ?? "",
    ...(p.enum ? { enumValues: p.enum } : {}),
  }));
  const events = Object.entries(spec.events ?? {}).map(([name, ev]) => ({
    name,
    args: Object.keys(ev.args ?? {}),
  }));
  return {
    name: spec.name,
    summary: spec.summary,
    ...(spec.children !== undefined ? { children: spec.children } : {}),
    ...(spec.position !== undefined ? { position: spec.position } : {}),
    ...(spec.source !== undefined ? { source: spec.source } : {}),
    props,
    events,
  };
}

/** Runtime props of `<IntelligentAnswer>` for IntelligentAnswer API sections. */
export const INTELLIGENT_ANSWER_PROPS: ApiPropRow[] = [
  { name: "source", type: "string | (() => string)", default: "—", required: true, description: "Raw IUI Markdown string or reactive accessor." },
  { name: "streaming", type: "boolean | (() => boolean)", default: "false", required: false, description: "True while answer tokens are still arriving." },
  { name: "store", type: "AnswerStore", default: "internal", required: false, description: "Host-owned store; created and disposed internally when omitted." },
  { name: "components", type: "Record<string, impl | { spec, impl }>", default: "16 built-ins", required: false, description: "Host component additions or overrides layered over built-ins." },
  { name: "themeAdapter", type: "AnswerThemeAdapter", default: "—", required: false, description: "Theme ecosystem adapter for token and component overrides." },
  { name: "tools", type: "Record<string, ToolFn>", default: "—", required: false, description: "Client tools for source fetching and call(...) actions; also attaches the client SourceScheduler." },
  { name: "allowedImageHosts", type: "readonly string[]", default: "[]", required: false, description: "Allowlisted remote https image hosts (exact or *.example.com)." },
  { name: "serverManaged", type: "boolean", default: "false", required: false, description: "True when answer.patch frames come from a server source scheduler." },
  { name: "allowInlineExpressions", type: "boolean", default: "true", required: false, description: "Enable {expr} inline interpolation." },
  { name: "allowLogic", type: "boolean", default: "true", required: false, description: "Enable ```logic blocks and Canvas draw functions." },
  { name: "onEvent", type: "(event) => void | Promise<void>", default: "—", required: false, description: "Host callback for emit(...) actions." },
  { name: "onOpenUrl", type: "(url) => void", default: "—", required: false, description: "Link callback invoked only for allowlisted URL schemes." },
  { name: "onDiagnostic", type: "(diagnostic) => void", default: "—", required: false, description: "Bounded diagnostics from lexer, expressions, store and actions." },
];
