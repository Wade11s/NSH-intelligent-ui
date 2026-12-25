/**
 * Built-in golden few-shot examples for the IUI prompt (SPEC §7.4, IU-014).
 *
 * Each example is a complete answer document that passes `checkAnswer` with
 * the built-in specs (warnings may be acceptable for illustrative `source`
 * usage when no host tools are registered in the prompt).
 */

export interface PromptExample {
  /** Stable identifier used in tests and prompt snapshots. */
  id?: string;
  /** Short title shown in the prompt. */
  title?: string;
  /** One-line explanation of what the example demonstrates. */
  description?: string;
  /** Complete answer Markdown (may include logic fences and components). */
  markdown: string;
}

const WEATHER_COMPARE = `Here is the current comparison for **Seattle** and **Portland**.

<Row columns={2} gap={12}>
  <Card title="Seattle">
    <Stat id="seattle-temp" label="Temperature" source="weather.forecast" args={{ city: "Seattle", units: "metric" }} unit="°C" value={data.temperature} delta={data.delta} hint="Compared with yesterday" />
  </Card>
  <Card title="Portland">
    <Stat id="portland-temp" label="Temperature" source="weather.forecast" args={{ city: "Portland", units: "metric" }} unit="°C" value={data.temperature} delta={data.delta} hint="Compared with yesterday" />
  </Card>
</Row>

Both cities are shown side by side; the cards fill in as the tool results arrive.`;

const BAGEL_SCALING = `Use the slider to scale the bagel recipe. The base ratio is 60 g of flour per bagel.

\`\`\`logic
function flourGrams(bagels) {
  return round(bagels * 60);
}
\`\`\`

<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />

<Text size="lg" weight="semibold">Flour needed: {flourGrams(state.bagels)} g</Text>

<Text tone="muted">Change the slider and the flour amount updates immediately.</Text>`;

const FIVE_K_CHART = `Your last eight 5K runs are trending faster.

<Chart id="paces" type="line" title="5K pace" xLabel="Run" yLabel="Pace (min/km)" data={[5.42, 5.31, 5.25, 5.18, 5.12, 5.08, 4.99, 4.95]} emptyText="No run data yet." />

The line moves down as your pace improves.`;

const CHIT_CHAT = `Hello! I'm happy to help. What would you like to work on today?`;

const QUIZ_FORM = `Answer the quick quiz question below.

\`\`\`logic
function submitAnswer() {
  set("submitted", true);
}
\`\`\`

<Select bind="topic" initial="math" label="Topic" options={[{ value: "math", label: "Math" }, { value: "science", label: "Science" }]} />

<Input bind="name" initial="" label="Your name" placeholder="Ada" />

<Checkbox bind="agree" initial={false} label="I agree to the quiz rules" />

<Button label="Submit" tone="primary" onPress={() => submitAnswer()} />

<Text>{state.submitted ? "Submitted! Thanks for answering." : "Answer the questions above."}</Text>`;

/** Built-in golden examples (weather compare, bagel scaling, 5K chart, chit-chat, form). */
export const BUILTIN_EXAMPLES: readonly PromptExample[] = Object.freeze([
  Object.freeze({
    id: "weather-compare",
    title: "Two-city weather comparison",
    description:
      "Comparison layout with Row/Card/Stat and source early-trigger data (unique ids).",
    markdown: WEATHER_COMPARE,
  }),
  Object.freeze({
    id: "bagel-scaling",
    title: "Bagel recipe scaling",
    description:
      "Logic block before controls, bind slider, and inline expression interpolation.",
    markdown: BAGEL_SCALING,
  }),
  Object.freeze({
    id: "5k-chart",
    title: "Last eight 5K paces",
    description: "Chart widget with explicit data and axis labels.",
    markdown: FIVE_K_CHART,
  }),
  Object.freeze({
    id: "chit-chat",
    title: "Plain chit-chat",
    description: "Simple conversation stays plain Markdown with no components.",
    markdown: CHIT_CHAT,
  }),
  Object.freeze({
    id: "form",
    title: "Quiz form",
    description:
      "Logic block, Select/Input/Checkbox bound controls, Button action and state expression.",
    markdown: QUIZ_FORM,
  }),
]);
