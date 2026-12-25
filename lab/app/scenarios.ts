/**
 * Lab scenario catalog (SPEC §8.2, §8.3): the seven P0 acceptance scenarios,
 * plain chit-chat, a host domain component demo and deterministic failure
 * presets. Every scenario carries a high-quality `demoResponse` used by
 * Direct mode (offline deterministic streaming) and by the L1 catalog tests.
 */

import type { LabScenario } from "./types";

export const LAB_SCENARIOS: readonly LabScenario[] = Object.freeze([
  {
    id: "weather-compare",
    title: "Two-city weather comparison",
    category: "core",
    description:
      "Row + two Cards + Stat bound to the weather.forecast host source.",
    prompt: [
      "Compare the current weather in Seattle and Portland side by side.",
      "Use a Row with columns={2} and two Cards, each containing a Stat bound to source=\"weather.forecast\" with args city and unique ids (seattle-temp, portland-temp).",
      "Do not set value on the Stat: the weather.forecast data slot provides data.value and data.temperatureC (plus windKmh, humidity, weatherCode, highC, lowC, temperatureF).",
      "Show temperature with unit=\"°C\" and a short hint. Keep the surrounding explanation brief.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 two-city weather comparison scenario. Prefer Row columns={2} with two Cards and source-bound Stat nodes using unique ids and unit=\"°C\"; omit the Stat value prop so the data slot supplies data.value/data.temperatureC. weather.forecast also returns windKmh, humidity, weatherCode, highC and lowC.",
    demoReasoning:
      "The request compares two cities, so a Row with two Cards is clearer than duplicate blocks. I will bind each Stat to weather.sample so data arrives into the node slots.",
    demoResponse: `Here is the current comparison for **Seattle** and **Portland**.

<Row columns={2} gap={12}>
  <Card title="Seattle">
    <Stat id="seattle-temp" label="Temperature" source="weather.sample" args={{ city: "Seattle" }} unit="°C" hint="Current temperature" />
  </Card>
  <Card title="Portland">
    <Stat id="portland-temp" label="Temperature" source="weather.sample" args={{ city: "Portland" }} unit="°C" hint="Current temperature" />
  </Card>
</Row>

Both cities are shown side by side; the cards fill in as the tool results arrive.`,
  },
  {
    id: "bagel-scaling",
    title: "Bagel recipe scaling",
    category: "core",
    description:
      "Logic block + bind Slider + inline expressions scaling 3 to 7 bagels.",
    prompt: [
      "Scale a bagel recipe that uses 60 g flour and 36 g water per bagel.",
      "Use a logic block with flourGrams and waterGrams functions placed before the controls, a Slider with bind=\"bagels\" initial={3} min={1} max={12} label=\"Bagels\", and inline expression Text lines showing flour and water for the current bagels value.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 bagel recipe scaling scenario. Put the logic fence before the Slider and bind the slider with bind=\"bagels\".",
    demoReasoning:
      "A single bound slider drives both ingredient lines. The logic functions stay read-only and the inline expressions read state.bagels.",
    demoResponse: `Scale the bagel recipe with the slider. The base is 60 g flour and 36 g water per bagel.

\`\`\`logic
function flourGrams(bagels) {
  return round(bagels * 60);
}
function waterGrams(bagels) {
  return round(bagels * 36);
}
\`\`\`

<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />

<Text size="lg" weight="semibold">Flour needed: {flourGrams(state.bagels)} g</Text>

<Text tone="muted">Water: {waterGrams(state.bagels)} g · Drag the slider to scale from 3 to 7 bagels.</Text>`,
  },
  {
    id: "pace-5k",
    title: "Last eight 5K paces",
    category: "core",
    description: "Chart line preset over eight 5K pace samples.",
    prompt: [
      "Show my last eight 5K paces as a trend.",
      "Use a Chart with type=\"line\", title=\"5K pace\", xLabel=\"Run\", yLabel=\"Pace (min/km)\", the data [5.42, 5.31, 5.25, 5.18, 5.12, 5.08, 4.99, 4.95] and emptyText=\"No run data yet.\"",
      "Add one sentence explaining that lower pace is faster.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 last-eight-5K-paces scenario. Render a line Chart with explicit data and axis labels.",
    demoReasoning:
      "A line chart makes the downward trend obvious. The data is explicit, so no source override is needed.",
    demoResponse: `Your last eight 5K runs are trending faster.

<Chart id="paces" type="line" title="5K pace" xLabel="Run" yLabel="Pace (min/km)" data={[5.42, 5.31, 5.25, 5.18, 5.12, 5.08, 4.99, 4.95]} emptyText="No run data yet." />

The line moves down as your pace improves.`,
  },
  {
    id: "draft-diff",
    title: "What changed in this draft?",
    category: "core",
    description: "Unified Diff between two draft sentences.",
    prompt: [
      "Show what changed between these two drafts.",
      "Before: \"We will ship the beta on Friday and gather feedback.\"",
      "After: \"We will ship the beta on Thursday, then gather feedback from design partners.\"",
      "Use a Diff component with mode=\"unified\" and a short summary.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 draft diff scenario. Use Diff with before, after and mode=\"unified\".",
    demoReasoning:
      "The two drafts differ in two places; a unified Diff shows both edits compactly.",
    demoResponse: `Here is what changed between the two drafts.

<Diff id="draft-diff" before="We will ship the beta on Friday and gather feedback." after="We will ship the beta on Thursday, then gather feedback from design partners." mode="unified" />

The unified diff highlights the date change and the expanded audience.`,
  },
  {
    id: "quiz-form",
    title: "Quiz choice form",
    category: "form",
    description:
      "Select, Input, Checkbox and Button bound to state with a logic submit action.",
    prompt: [
      "Create a short quiz form.",
      "Use a logic block with a submitQuiz function that sets submitted=true, then a Select bound to topic with Math/Science options, an Input bound to name labeled \"Your name\", a Checkbox bound to agree labeled \"I agree to the quiz rules\", and a Button labeled \"Submit\" calling submitQuiz.",
      "Show whether the form was submitted with an inline expression.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 quiz/choice form scenario. Use bound controls and a logic function called from onPress.",
    demoReasoning:
      "The controls share answer-scoped state. A logic function handles submission so the action stays bounded.",
    demoResponse: `Answer the quick quiz question below.

\`\`\`logic
function submitQuiz() {
  set("submitted", true);
}
\`\`\`

<Select bind="topic" initial="math" label="Topic" options={[{ value: "math", label: "Math" }, { value: "science", label: "Science" }]} />

<Input bind="name" initial="" label="Your name" placeholder="Ada" />

<Checkbox bind="agree" initial={false} label="I agree to the quiz rules" />

<Button label="Submit" tone="primary" onPress={() => submitQuiz()} />

<Text>{state.submitted ? "Submitted! Thanks for answering." : "Answer the questions above."}</Text>`,
  },
  {
    id: "chit-chat",
    title: "Plain chit-chat",
    category: "conversation",
    description:
      "Conversation stays plain Markdown with zero component tags or diagnostics.",
    prompt:
      "Let's just chat for a moment — no interface components or visual widgets, plain Markdown only. Ask me how my day is going and offer a few ways you could help.",
    systemHint:
      "This is plain chit-chat: respond with Markdown prose only, no component tags, no charts and no UI widgets.",
    demoReasoning:
      "No comparison, form, diagram or data visualization is needed, so plain Markdown is the right output.",
    demoResponse: `Hello! I'm happy to help. What would you like to work on today? I can explain a topic, compare options, sketch a quick chart, or just chat.`,
  },
  {
    id: "image-search",
    title: "Image search early trigger",
    category: "core",
    description:
      "Image source component right after a heading with prose after it for early-trigger lead time.",
    prompt: [
      "Find an image of the Eiffel Tower for me.",
      "Start with a one-line heading, then IMMEDIATELY emit <Image id=\"eiffel\" source=\"image.search\" args={{ query: \"Eiffel Tower\" }} alt=\"Eiffel Tower\" aspect={16 / 9} fit=\"cover\" /> on its own line with NO paragraph before it.",
      "The args must be the simple query string (query, not q or a complex object) and the id must be explicit.",
      "After the tag, write 12–14 detailed sentences (roughly 200+ words) about the Eiffel Tower, covering its history, construction, engineering, visitors, and cultural significance, so the image search tool has time to return its patch before the answer finishes.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 image search early-trigger scenario. Put a one-line heading first, then IMMEDIATELY emit <Image id=\"eiffel\" source=\"image.search\" args={{ query: \"Eiffel Tower\" }} alt=\"Eiffel Tower\" aspect={16 / 9} fit=\"cover\" /> on its own line with NO paragraph before it. Use args={{ query: \"...\" }} (a simple query string, not q or a nested object) and an explicit id. After the tag, write 12–14 detailed sentences (roughly 200+ words) about the subject, covering its history, construction, engineering, visitors, and cultural significance, so the image search tool has time to return its patch before answer.done.",
    demoReasoning:
      "The image tag closes immediately after the heading, which lets the host source scheduler resolve it while several sentences of prose continue.",
    demoResponse: `# Eiffel Tower

<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />

The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris, France. It was designed by Gustave Eiffel's company and completed in 1889 as the entrance arch to the World's Fair. Standing 330 metres tall including its antennae, it was the tallest man-made structure in the world for over four decades. The tower has three levels for visitors, with restaurants on the first and second levels and a viewing platform at the top. Its iron framework weighs more than 7,000 tonnes and is repainted roughly every seven years. Today it is one of the most recognizable landmarks in the world and attracts millions of visitors each year. The image is loaded from the host search tool; if the URL is blocked, a placeholder keeps the layout stable. The tower was built from more than 18,000 iron pieces assembled with millions of rivets, and it was originally intended to stand for only twenty years. Its elevators and stairs carry visitors to three observation levels, while its upper floors host a restored apartment once used by Gustave Eiffel. At night the structure is illuminated by thousands of lights, and every hour the sparkle effect draws crowds along the Champ de Mars.`,
  },
  {
    id: "custom-primitive",
    title: "Sunset simulator primitives",
    category: "core",
    description:
      "Box/Text/Canvas + logic block drawing a sunset with token colors and state.",
    prompt: [
      "Build a sunset simulator with the low-level primitives.",
      "Emit a logic block with drawSunset(w, h) using only Canvas token colors (clear, rect, circle, line, text) and an advanceSunset() function that increments state.time by 15 modulo 100.",
      "Wrap a title Text, a Canvas draw=\"drawSunset\" label=\"Sunset simulator\" height={220}, and a Button labeled \"Advance time\" calling advanceSunset inside a Box surface=\"card\" border. Put the logic block before the controls.",
    ].join(" "),
    systemHint:
      "This is the SPEC §8.3 unanticipated interface scenario. Use a logic fence with drawSunset and advanceSunset, then Box + Text + Canvas + Button; Canvas colors are theme tokens only.",
    demoReasoning:
      "Canvas draw mode can only emit token-colored commands. A bounded logic function advances state.time and the canvas redraws reactively.",
    demoResponse: `A small sunset simulator built from the low-level primitives.

\`\`\`logic
function drawSunset(w, h) {
  const t = state.time ? state.time : 40;
  const horizon = h * 0.62;
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  rect(8, 8, w - 16, horizon - 8, { fill: "chart-2", radius: 6 });
  rect(8, 8, w - 16, (horizon - 8) * 0.35, { fill: "chart-1", radius: 6 });
  const sunX = 20 + (w - 40) * (t / 100);
  const sunY = horizon - 10 - 40 * (1 - t / 100);
  circle(sunX, sunY, 22, { fill: "chart-4", stroke: "chart-3", strokeWidth: 2 });
  rect(8, horizon, w - 16, h - horizon - 8, { fill: "chart-5", radius: 6 });
  line(8, horizon, w - 8, horizon, { stroke: "foreground", strokeWidth: 2 });
  line(sunX - 18, horizon + 12, sunX + 18, horizon + 12, { stroke: "chart-3", strokeWidth: 2, dash: [4, 3] });
  line(sunX - 12, horizon + 24, sunX + 12, horizon + 24, { stroke: "chart-3", strokeWidth: 2, dash: [4, 3] });
  text(12, 22, "Sunset", { fill: "foreground", size: "sm", weight: "semibold" });
  text(12, h - 10, "Time " + t + "%", { fill: "muted-foreground", size: "xs" });
}
function advanceSunset() {
  state.time = ((state.time ? state.time : 40) + 15) % 100;
}
\`\`\`

<Box direction="column" gap="sm" pad="sm" surface="card" border>
<Text size="lg" weight="semibold">Sunset at {state.time ? state.time : 40}%</Text>
<Canvas draw="drawSunset" label="Sunset simulator" height={220} />
<Button label="Advance time" tone="secondary" onPress={() => advanceSunset()} />
</Box>`,
  },
  {
    id: "domain-weather-card",
    title: "Host WeatherCard component",
    category: "domain",
    description:
      "Host-registered WeatherCard domain component reading source data.",
    prompt: [
      "Show the current weather for Seattle using the host WeatherCard component.",
      "Emit a WeatherCard with id=\"seattle-card\", city=\"Seattle\", unit=\"°C\", source=\"weather.forecast\" and args={{ city: \"Seattle\" }}, then one short sentence.",
    ].join(" "),
    systemHint:
      "This scenario demonstrates the host-registered WeatherCard component. Use <WeatherCard id=\"seattle-card\" city=\"Seattle\" unit=\"°C\" source=\"weather.forecast\" args={{ city: \"Seattle\" }} />.",
    demoReasoning:
      "WeatherCard is registered by the host and reads its data slot when literal temperature props are absent.",
    demoResponse: `The host domain component shows current conditions for Seattle.

<WeatherCard id="seattle-card" city="Seattle" unit="°C" source="weather.sample" args={{ city: "Seattle" }} />

It uses the same tokenized surfaces and data-slot fallback as the built-in widgets.`,
  },
  {
    id: "failure-logic-budget",
    title: "Failure: logic budget rollback",
    category: "failure",
    description:
      "Deterministic fixture: a long loop hits E_LOGIC_BUDGET and rolls back state.",
    prompt:
      "Create a button that runs a long counting loop and sets state.blocked when it finishes. (Failure preset: the loop intentionally exceeds the logic step budget to demonstrate transactional rollback.)",
    systemHint:
      "Failure preset: demonstrate E_LOGIC_BUDGET rollback with a bounded logic loop that exceeds maxLogicSteps and attempts a state write.",
    demoReasoning:
      "The loop is intentionally larger than maxLogicSteps so pressing the button exercises the transactional budget failure path.",
    demoResponse: `This failure preset runs a long loop when you press the button. The logic budget stops it and rolls back the state write.

\`\`\`logic
function runLongLoop() {
  let total = 0;
  let i = 0;
  while (i < 999999) {
    i += 1;
    total += i;
  }
  state.blocked = true;
  return total;
}
\`\`\`

<Button label="Run loop" tone="destructive" onPress={() => runLongLoop()} />

<Text>{state.blocked ? "State write escaped (unexpected)" : "No state write committed yet."}</Text>`,
  },
  {
    id: "failure-abort",
    title: "Failure: mid-stream abort",
    category: "failure",
    description:
      "Gateway fault abortAt=120 (clean) / Direct stream truncates at 120 chars.",
    prompt: [
      "Compare the current weather in Seattle and Portland side by side.",
      "Write two short introductory paragraphs, then a Row with two Cards and a Stat bound to source=\"weather.forecast\" with unique ids abort-seattle and abort-portland.",
    ].join(" "),
    systemHint:
      "Failure preset: the stream will be truncated mid-answer via abortAt=120.",
    fault: { abortAt: 120, abortMode: "clean" },
    demoReasoning:
      "This answer is long enough to be cut off mid-stream at 120 characters while preserving whatever arrived.",
    demoResponse: `Here is a careful comparison of Seattle and Portland for today. Seattle tends to be cooler and wetter, while Portland is often a few degrees warmer with lighter wind. The cards below summarize the expected conditions and the difference between the two cities.

<Row columns={2} gap={12}>
  <Card title="Seattle">
    <Stat id="abort-seattle" label="Temperature" source="weather.sample" args={{ city: "Seattle" }} unit="°C" hint="Current temperature" />
  </Card>
  <Card title="Portland">
    <Stat id="abort-portland" label="Temperature" source="weather.sample" args={{ city: "Portland" }} unit="°C" hint="Current temperature" />
  </Card>
</Row>

The comparison layout keeps both cities visible side by side as soon as the data arrives.`,
  },
  {
    id: "failure-degradation",
    title: "Failure: unknown/bad components",
    category: "failure",
    description:
      "Deterministic fixture: unknown component, bad prop and bad expression degrade per SPEC §3.8.",
    prompt:
      "Show a deterministic degradation demo with an unknown component, a bad prop and a bad expression. (Failure preset fixture.)",
    systemHint:
      "Failure preset: unknown component, unknown prop and expression parse error must degrade locally without blanking the answer.",
    demoReasoning:
      "These nodes intentionally trigger W_UNKNOWN_COMPONENT, W_UNKNOWN_PROP and E_EXPR_PARSE so the debug drawer shows real diagnostics.",
    demoResponse: `Here is a partially degraded answer. Unknown components and bad props fall back safely while valid content keeps rendering.

<UnknownWidget id="mystery" label="Mystery" />

<Stat id="bad-prop" label="Bad extra prop" value={42} bogus="drop me" />

<Stat id="bad-expr" label="Bad expression" value={1 + } />

<Text>After the degradation, valid content still renders.</Text>`,
    expectedDiagnosticCodes: ["W_UNKNOWN_COMPONENT", "W_UNKNOWN_PROP", "E_EXPR_PARSE"],
  },
]);

export function scenarioById(id: string | null | undefined): LabScenario | undefined {
  if (typeof id !== "string" || id.length === 0) return undefined;
  for (const scenario of LAB_SCENARIOS) {
    if (scenario.id === id) return scenario;
  }
  return undefined;
}

export const DEFAULT_MODEL_ID = "workbuddy/kimi-k3.2-flash";

export const DEFAULT_MODELS: readonly string[] = Object.freeze([
  DEFAULT_MODEL_ID,
  "workbuddy/kimi-k3.1-pro",
  "deepseek/v4.1-flash",
]);

export const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8788";
