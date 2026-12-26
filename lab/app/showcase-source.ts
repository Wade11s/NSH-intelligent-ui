/**
 * Curated showcase answer rendered by the lab Showcase screen.
 *
 * It is a normal `iui/1` document: every demo below goes through the shared
 * StreamLexer, IU-Expr/IU-Logic interpreters and built-in component registry,
 * so the showcase doubles as a live gallery of the real library.
 */
export const SHOWCASE_SOURCE = `<Row columns={3} gap={12}>
  <Card title="16 built-ins" subtitle="Layout · inputs · data">
    <Stat label="Components" value={16} hint="All registered by default" />
  </Card>
  <Card title="3 primitives" subtitle="Box · Text · Canvas">
    <Stat label="Low-level" value={3} hint="Unanticipated layouts and diagrams" />
  </Card>
  <Card title="iui/1" subtitle="Safe by default">
    <Stat label="Runtime" value="AST" hint="No eval · bounded logic · budgets" />
  </Card>
</Row>

## Interactive controls

\`\`\`logic
function submitShowcase() {
  set("submitted", true);
}
function flourGrams(bagels) {
  return round(bagels * 60);
}
function waterGrams(bagels) {
  return round(bagels * 36);
}
function drawShowcaseSunset(w, h) {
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
function advanceShowcaseSunset() {
  state.time = ((state.time ? state.time : 40) + 15) % 100;
}
\`\`\`

<Row columns={2} gap={12}>
  <Card title="Quiz form" subtitle="Select · Input · Checkbox · Button">
    <Select bind="topic" initial="math" label="Topic" options={[{ value: "math", label: "Math" }, { value: "science", label: "Science" }]} />
    <Input bind="name" initial="" label="Your name" placeholder="Ada" />
    <Checkbox bind="agree" initial={false} label="I agree to the quiz rules" />
    <Button label="Submit" tone="primary" onPress={() => submitShowcase()} />
    <Text>{state.submitted ? "Submitted! Thanks for answering." : "Answer the questions above."}</Text>
  </Card>
  <Card title="Bagel scaling" subtitle="Logic · Slider · Switch · expressions">
    <Slider bind="bagels" initial={5} min={1} max={12} step={1} label="Bagels" />
    <Text size="lg" weight="semibold">Flour needed: {flourGrams(state.bagels)} g</Text>
    <Text tone="muted">Water: {waterGrams(state.bagels)} g</Text>
    <Switch bind="toppings" initial={true} label="Include toppings" hint="Sesame, poppy and everything blend" />
  </Card>
</Row>

## Data display

<Row columns={2} gap={12}>
  <Card title="Last eight 5K paces" subtitle="Chart · line">
    <Chart type="line" title="5K pace" xLabel="Run" yLabel="Pace (min/km)" height={200} data={[5.42, 5.31, 5.25, 5.18, 5.12, 5.08, 4.99, 4.95]} emptyText="No run data yet." />
  </Card>
  <Card title="Draft diff" subtitle="Diff · unified">
    <Diff before="We will ship the beta on Friday and gather feedback." after="We will ship the beta on Thursday, then gather feedback from design partners." mode="unified" />
  </Card>
</Row>

<Row columns={2} gap={12}>
  <Card title="Progress" subtitle="Determinate values">
    <Progress label="Spec coverage" value={7} max={7} showValue />
    <Progress label="Design QA" value={11} max={12} showValue tone="muted" />
  </Card>
  <Card title="WeatherCard" subtitle="Host domain component">
    <WeatherCard id="showcase-weather" city="Seattle" temperature={21} unit="°C" humidity={57} wind={11} condition="Partly cloudy" />
  </Card>
</Row>

## Primitives & Canvas

<Row columns={2} gap={12}>
  <Card title="Sunset simulator" subtitle="Box · Text · Canvas · logic">
    <Box direction="column" gap="sm" pad="sm" surface="muted" border>
      <Text size="lg" weight="semibold">Sunset at {state.time ? state.time : 40}%</Text>
      <Canvas draw="drawShowcaseSunset" label="Sunset showcase" height={200} />
      <Button label="Advance time" tone="secondary" onPress={() => advanceShowcaseSunset()} />
    </Box>
  </Card>
  <Card title="Composition" subtitle="Box + Text">
    <Box direction="column" gap="sm" pad="sm" surface="card" border>
      <Text size="xl" weight="semibold">Box & Text</Text>
      <Text tone="muted">Tokenized primitives compose unanticipated layouts without raw styles.</Text>
      <Box direction="row" gap="sm" wrap>
        <Text tone="primary">Primary tone</Text>
        <Text tone="muted">Muted tone</Text>
        <Text mono>mono token</Text>
      </Box>
    </Box>
  </Card>
</Row>
`;
