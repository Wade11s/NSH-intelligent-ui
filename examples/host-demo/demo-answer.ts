/** Example IUI answer Markdown used by App.tsx and the example tests. */
export const DEMO_ANSWER = `# Host Integration Demo

This answer combines the default built-ins with a host-registered
\`StockQuote\` component, a local \`quote.lookup\` tool, bounded IU-Logic,
low-level primitives, and the custom theme in \`nsh.json\`.

\`\`\`logic
function sharesFor(budget, price) {
  if (price <= 0) {
    return 0;
  }
  return floor(budget / price);
}

function drawBudget(w, h) {
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  const budget = state.budget ? state.budget : 5000;
  const share = clamp(budget / 20000, 0.05, 1);
  rect(8, h - 24, round((w - 16) * share), 16, { fill: "chart-1", radius: 4 });
  text(8, 8, "Budget allocation", { fill: "foreground", size: "sm", weight: "semibold" });
}
\`\`\`

<StockQuote id="quote" symbol="ACME" price={state.quote ? state.quote.price : 0} change={state.quote ? state.quote.changePercent : 0} currency="USD" note="Host-registered domain component using semantic theme tokens." />

<Box direction="row" gap="md" pad="md" surface="card" border wrap>
  <Box width="half" gap="sm" pad="sm">
    <Text size="sm" weight="semibold">Order size</Text>
    <Slider bind="budget" initial={5000} min={500} max={20000} step={500} label="Budget (USD)" />
    <Stat label="Shares you can buy" value={sharesFor(state.budget ? state.budget : 5000, state.quote ? state.quote.price : 128.4)} unit="shares" />
  </Box>
  <Box width="half" gap="sm" pad="sm">
    <Text size="sm" weight="semibold">Host tool</Text>
    <Button label="Refresh quote" tone="primary" onPress={call('quote.lookup', { symbol: 'ACME' }, 'quote')} />
    <Text size="sm" tone="muted">Runs the local mock quote.lookup tool and writes the result to state.quote.</Text>
  </Box>
</Box>

<Canvas draw="drawBudget" label="Budget allocation bar" height={96} />
`;
