/**
 * Golden valid fixtures: realistic answers that must pass `checkAnswer` with
 * zero diagnostics and render cleanly under `<IntelligentAnswer>`.
 */

import { CLEAN_EXPECT, type ScenarioFixture } from "./types";

const weatherCompare = [
  "Here is the current comparison for **Seattle** and **Portland**.",
  "",
  "<Row columns={2} gap={12}>",
  '  <Card title="Seattle">',
  '    <Stat id="seattle-temp" label="Temperature" value={12} unit="°C" delta={1.5} hint="Compared with yesterday" />',
  "  </Card>",
  '  <Card title="Portland">',
  '    <Stat id="portland-temp" label="Temperature" value={14} unit="°C" delta={-0.5} hint="Compared with yesterday" />',
  "  </Card>",
  "</Row>",
  "",
  "Both cities are shown side by side.",
].join("\n");

const bagelScaling = [
  "Use the slider to scale the bagel recipe. The base ratio is 60 g of flour per bagel.",
  "",
  "```logic",
  "function flourGrams(bagels) {",
  "  return round(bagels * 60);",
  "}",
  "```",
  "",
  '<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />',
  "",
  '<Text size="lg" weight="semibold">Flour needed: {flourGrams(state.bagels)} g</Text>',
  "",
  '<Text tone="muted">Change the slider and the flour amount updates immediately.</Text>',
].join("\n");

const fiveKChart = [
  "Your last eight 5K runs are trending faster.",
  "",
  '<Chart id="paces" type="line" title="5K pace" xLabel="Run" yLabel="Pace (min/km)" data={[5.42, 5.31, 5.25, 5.18, 5.12, 5.08, 4.99, 4.95]} emptyText="No run data yet." />',
  "",
  "The line moves down as your pace improves.",
].join("\n");

const quizForm = [
  "Answer the quick quiz question below.",
  "",
  "```logic",
  "function submitAnswer() {",
  '  set("submitted", true);',
  "}",
  "```",
  "",
  '<Select bind="topic" initial="math" label="Topic" options={[{ value: "math", label: "Math" }, { value: "science", label: "Science" }]} />',
  "",
  '<Input bind="name" initial="" label="Your name" placeholder="Ada" />',
  "",
  '<Checkbox bind="agree" initial={false} label="I agree to the quiz rules" />',
  "",
  '<Button label="Submit" tone="primary" onPress={() => submitAnswer()} />',
  "",
  '<Text>{state.submitted ? "Submitted! Thanks for answering." : "Answer the questions above."}</Text>',
].join("\n");

const formulaMath = [
  "The mass-energy relation is $E = mc^2$.",
  "",
  "$$",
  "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
  "$$",
  "",
  "These formulas should render as math, not as components.",
].join("\n");

const markdownTable = [
  "## Weather table",
  "",
  "| City | Temperature |",
  "| --- | --- |",
  "| Seattle | 12°C |",
  "| Portland | 14°C |",
  "",
  "The table is plain Markdown.",
].join("\n");

const chitChat = [
  "Hello! I'm happy to help. What would you like to work on today?",
  "",
  "I can explain concepts, compare options, or sketch a quick plan.",
].join("\n");

const primitivesCanvas = [
  "```logic",
  "function drawBars(w, h) {",
  '  clear("background");',
  '  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });',
  '  rect(12, h - 40, 24, 40, { fill: "chart-1", radius: 4 });',
  '  circle(72, 24, 12, { fill: "chart-2", stroke: "border", strokeWidth: 1 });',
  '  text(12, 16, "Bars", { fill: "foreground", size: "sm", weight: "semibold" });',
  "}",
  "```",
  "",
  '<Box direction="row" gap="md" pad="md" surface="card" border>',
  '  <Text size="lg" weight="semibold">Custom diagram</Text>',
  "</Box>",
  "",
  '<Canvas draw="drawBars" label="Custom diagram" height={160} />',
].join("\n");

const logicLoopHelper = [
  "```logic",
  "function sumTo(n) {",
  "  let total = 0;",
  "  for (let i = 1; i <= n; i += 1) {",
  "    total += i;",
  "  }",
  "  return total;",
  "}",
  "function scaled(n) {",
  "  return sumTo(n) * 2;",
  "}",
  "```",
  "",
  "<Text>Sum: {scaled(4)}</Text>",
  "",
  "A helper function and a bounded loop compute the value.",
].join("\n");

const sourceBound = [
  '<Stat id="temp-stat" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" />',
  "",
  '<Chart id="pace-chart" type="line" title="Pace" source="pace.history" />',
  "",
  '<Image id="eiffel-img" alt="Eiffel Tower" source="image.search" args={{ query: "eiffel" }} />',
  "",
  "Source-bound components carry unique ids.",
].join("\n");

const nestedComposition = [
  '<Box direction="column" gap="md" pad="md" surface="card" border>',
  '  <Card title="Overview" subtitle="Nested composition">',
  "    <Row columns={2} gap={12}>",
  '      <Box direction="column" gap="sm" pad="sm" surface="muted">',
  '        <Text size="lg" weight="semibold">Revenue</Text>',
  '        <Stat label="This week" value={1250} unit="USD" />',
  "      </Box>",
  '      <Box direction="column" gap="sm" pad="sm" surface="muted">',
  '        <Text size="lg" weight="semibold">Goal</Text>',
  '        <Stat label="Target" value={1500} unit="USD" />',
  "      </Box>",
  "    </Row>",
  "  </Card>",
  "</Box>",
].join("\n");

const progressDiffImage = [
  "## Progress, diff and image",
  "",
  '<Progress id="goal-progress" label="Goal" value={7} max={10} showValue />',
  "",
  '<Diff id="draft-diff" before="Draft one" after="Draft two" mode="unified" />',
  "",
  '<Image id="example-image" alt="Example picture" src="http://127.0.0.1:1/picture.png" aspect={16 / 9} fit="cover" />',
].join("\n");

const switchCheckboxInput = [
  '<Switch bind="notifications" initial={false} label="Notifications" hint="Only important updates." />',
  "",
  '<Checkbox bind="terms" initial={false} label="Accept terms" />',
  "",
  '<Input bind="note" initial="" label="Note" placeholder="Write a note" multiline />',
  "",
  '<Select bind="plan" initial="free" label="Plan" options={[{ value: "free", label: "Free" }, { value: "pro", label: "Pro" }]} />',
  "",
  '<Button label="Save settings" tone="primary" onPress={() => set("saved", true)} />',
  "",
  '<Text>{state.saved ? "Settings saved." : "Review your settings."}</Text>',
].join("\n");

const logicCounter = [
  "```logic",
  "function bump() {",
  "  state.clicks = (state.clicks ? state.clicks : 0) + 1;",
  "  return state.clicks;",
  "}",
  "```",
  "",
  "<Text>Clicks: {state.clicks ? state.clicks : 0}</Text>",
  "",
  '<Button label="Bump" tone="primary" onPress={() => bump()} />',
].join("\n");

const chartFence = [
  "Quarterly sales are shown below.",
  "",
  "```chart",
  '{"type":"bar","title":"Sales","xLabel":"Quarter","yLabel":"Revenue","data":[{"label":"Q1","value":12},{"label":"Q2","value":18}]}',
  "```",
  "",
  "The chart block is equivalent to a Chart component.",
].join("\n");

export const VALID_FIXTURES: ScenarioFixture[] = [
  {
    id: "valid-weather-compare",
    category: "valid",
    title: "Two-city weather comparison",
    markdown: weatherCompare,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Seattle", "Portland", "Temperature", "12", "14"],
      codes: [],
    },
  },
  {
    id: "valid-bagel-scaling",
    category: "valid",
    title: "Bagel recipe scaling",
    markdown: bagelScaling,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: [
        "Flour needed: 180 g",
        "Change the slider and the flour amount updates immediately.",
      ],
      codes: [],
    },
  },
  {
    id: "valid-5k-chart",
    category: "valid",
    title: "Last eight 5K paces chart",
    markdown: fiveKChart,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["trending faster", "The line moves down as your pace improves."],
      codes: [],
    },
  },
  {
    id: "valid-quiz-form",
    category: "valid",
    title: "Quiz form with controls and action",
    markdown: quizForm,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: [
        "Answer the quick quiz question below.",
        "Answer the questions above.",
      ],
      codes: [],
      pressLabel: "Submit",
      afterPressCodes: [],
      afterPressTextIncludes: ["Submitted! Thanks for answering."],
    },
  },
  {
    id: "valid-formula-math",
    category: "valid",
    title: "Inline and display math formulas",
    markdown: formulaMath,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: [
        "The mass-energy relation is",
        "These formulas should render as math, not as components.",
      ],
      codes: [],
    },
  },
  {
    id: "valid-markdown-table",
    category: "valid",
    title: "Plain Markdown table",
    markdown: markdownTable,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Weather table", "Seattle", "Portland", "The table is plain Markdown."],
      codes: [],
    },
  },
  {
    id: "valid-chit-chat",
    category: "valid",
    title: "Plain chit-chat Markdown",
    markdown: chitChat,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["I'm happy to help", "I can explain concepts"],
      codes: [],
    },
  },
  {
    id: "valid-primitives-canvas",
    category: "valid",
    title: "Box, Text and Canvas with logic draw",
    markdown: primitivesCanvas,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Custom diagram"],
      codes: [],
    },
  },
  {
    id: "valid-logic-loop-helper",
    category: "valid",
    title: "Logic helper with for loop and pure inline call",
    markdown: logicLoopHelper,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Sum: 20"],
      codes: [],
    },
  },
  {
    id: "valid-source-bound",
    category: "valid",
    title: "Source-bound Stat, Chart and Image with ids",
    markdown: sourceBound,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Temperature", "Loading…"],
      codes: [],
    },
  },
  {
    id: "valid-nested-composition",
    category: "valid",
    title: "Nested Box, Card, Row, Text and Stat composition",
    markdown: nestedComposition,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Overview", "Nested composition", "Revenue", "1250", "1500"],
      codes: [],
    },
  },
  {
    id: "valid-progress-diff-image",
    category: "valid",
    title: "Progress, Diff and Image components",
    markdown: progressDiffImage,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Progress, diff and image", "Goal", "Draft one", "Draft two"],
      codes: [],
    },
  },
  {
    id: "valid-switch-checkbox-input",
    category: "valid",
    title: "Switch, Checkbox, Input, Select and Button",
    markdown: switchCheckboxInput,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Notifications", "Accept terms", "Note", "Plan", "Review your settings."],
      codes: [],
      pressLabel: "Save settings",
      afterPressCodes: [],
      afterPressTextIncludes: ["Settings saved."],
    },
  },
  {
    id: "valid-logic-counter",
    category: "valid",
    title: "Transactional logic counter triggered by Button",
    markdown: logicCounter,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Clicks: 0"],
      codes: [],
      pressLabel: "Bump",
      afterPressCodes: [],
      afterPressTextIncludes: ["Clicks: 1"],
    },
  },
  {
    id: "valid-chart-fence",
    category: "valid",
    title: "Valid chart fenced block JSON",
    markdown: chartFence,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: [
        "Quarterly sales are shown below.",
        "The chart block is equivalent to a Chart component.",
      ],
      codes: [],
    },
  },
];
