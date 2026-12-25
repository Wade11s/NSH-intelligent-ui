import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Display metrics

<Row columns={2} gap={12}>
<Stat label="Temperature" value={21} unit="°C" delta={1.2} hint="Compared with yesterday" />
<Stat label="Budget" value={1250} unit="USD" delta="-3.5" hint="This month" tone="primary" />
</Row>

<Row columns={2} gap={12}>
<Progress label="Goal" value={6} max={10} showValue />
<Progress label="Storage" value={0.72} max={1} showValue tone="destructive" />
</Row>

<Chart type="line" title="Pace" xLabel="Week" yLabel="Minutes" height={140} data={[{ label: "W1", value: 12 }, { label: "W2", value: 18 }, { label: "W3", value: 15 }]} />

<Chart type="bar" title="Sales" xLabel="Quarter" yLabel="Revenue" height={140} data={[{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }]} />
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
