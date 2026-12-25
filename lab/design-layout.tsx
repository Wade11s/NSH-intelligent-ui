import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Weekly weather

<Row id="weather-row" columns={2} gap={12}>
<Card id="card-sea" title="Seattle" subtitle="Today">
Partly cloudy, **18°C**. Light breeze from the west.

<Row columns={2} gap={8}>
<Stat label="High" value={21} unit="°C" />
<Stat label="Low" value={12} unit="°C" />
</Row>
</Card>

<Card id="card-pdx" title="Portland" subtitle="Today" tone="muted">
Light rain, **15°C**. Carry a jacket for the evening.

<Row columns={2} gap={8}>
<Stat label="High" value={17} unit="°C" />
<Stat label="Low" value={10} unit="°C" />
</Row>
</Card>
</Row>

<Card title="Air quality" subtitle="Allergies">
<Progress label="Pollen" value={0.6} max={1} showValue />
</Card>

<Card title="Primary tone" tone="primary">A highlighted surface using the primary foreground token.</Card>

<Card title="Destructive tone" tone="destructive">Review the flagged entries before exporting.</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
