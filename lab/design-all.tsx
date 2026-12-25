import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip } from "./input-shared";

const source = `# All built-ins

<Box id="all-box" direction="row" gap="md" pad="sm" surface="muted" border>
<Text id="all-text" size="lg" weight="semibold">Primitive text</Text>
<Text tone="muted">Box + Text primitives</Text>
</Box>

<Card id="all-card" title="Card title" subtitle="Card subtitle">
Card body with **markdown** and a nested control.

<Slider bind="radius" initial={4} min={1} max={12} label="Radius" />
</Card>

<Row id="all-row" columns={2} gap={12}>
<Stat id="all-stat" label="Temperature" value={21} unit="°C" delta={1.2} hint="Compared with yesterday" />
<Progress id="all-progress" label="Goal" value={6} max={10} showValue />
</Row>

<Chart id="all-chart" type="bar" title="Sales" data={[{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }]} height={160} />

<Diff id="all-diff" before="Draft one" after="Draft two" mode="unified" />

<Image id="all-image" alt="Loopback sample" src="http://127.0.0.1:8080/pic.png" />

<Switch bind="alerts" initial={true} label="Notifications" hint="Only important updates." />

<Checkbox bind="agree" initial={false} label="Agree to terms" />

<Input bind="name" initial="Ada" label="Name" placeholder="Your name" />

<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />

<Button label="Save" onPress={() => set('saved', true)} />

\`\`\`logic
function drawAll(w, h) {
  clear("background");
  rect(8, 8, w - 16, h - 16, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  rect(20, h - 44, 28, 28, { fill: "chart-1", radius: 4 });
  line(64, h - 30, w - 20, h - 30, { stroke: "border", strokeWidth: 2 });
  text(64, 32, "Canvas", { fill: "foreground", size: "base", weight: "semibold" });
}
\`\`\`

<Canvas id="all-canvas" draw="drawAll" label="Canvas sample" height={120} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer
        source={source}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
