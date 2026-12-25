import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Primitives

<Box id="pr-box" direction="column" gap="md" pad="md" surface="card" border width="full">
<Box direction="row" justify="between" align="center" gap="md">
<Text size="xl" weight="semibold">Weekly overview</Text>
<Text size="sm" tone="muted">Updated just now</Text>
</Box>
<Text tone="muted">Composed with the Box and Text primitives only: tokenized layout, surfaces and typography.</Text>
<Box direction="row" gap="sm">
<Box width="half" pad="sm" surface="muted" border gap="xs">
<Text size="sm" tone="muted">Revenue</Text>
<Text size="2xl" weight="bold">$12,480</Text>
<Text size="xs" tone="primary">+8.2% vs last week</Text>
</Box>
<Box width="half" pad="sm" surface="muted" border gap="xs">
<Text size="sm" tone="muted">Orders</Text>
<Text size="2xl" weight="bold">1,284</Text>
<Text size="xs" tone="destructive">-1.4% vs last week</Text>
</Box>
</Box>
<Box direction="row" justify="between" align="center" pad="sm" surface="primary">
<Text weight="semibold">Total: {2 + 3} items</Text>
<Text size="sm" mono>SUM-2025</Text>
</Box>
</Box>

\`\`\`logic
function drawBars(w, h) {
  clear("background");
  rect(8, 8, w - 16, h - 16, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  const values = [0.35, 0.6, 0.5, 0.8];
  let x = 24;
  for (let i = 0; i < 4; i += 1) {
    const barHeight = (h - 48) * values[i];
    rect(x, h - 24 - barHeight, 26, barHeight, { fill: "chart-1", radius: 4 });
    x = x + 40;
  }
  text(24, 28, "Canvas bars", { fill: "foreground", size: "base", weight: "semibold" });
}
\`\`\`

<Canvas id="pr-canvas" draw="drawBars" label="Sales bars by quarter" height={180} />
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
