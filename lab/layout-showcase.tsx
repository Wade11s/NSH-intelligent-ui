import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { layoutComponents } from "../src/ui/specs-layout";
import { inputComponents } from "../src/ui/specs-inputs";

const source = `# Weekly Overview

<Row columns={2} gap={16}>
<Card id="card-sea" title="Seattle" subtitle="Today">
Partly cloudy, **18°C**. Light breeze from the west.
</Card>

<Card id="card-pdx" title="Portland" subtitle="Today">
Light rain, **15°C**. Carry a jacket for the evening.
</Card>
</Row>

<Row columns={3} gap={12}>
<Card id="card-rev" tone="muted" title="Revenue" subtitle="This week">
**$12,480**
</Card>

<Card tone="muted" title="Orders" subtitle="This week">
**1,284**
</Card>

<Card tone="primary" title="Goal" subtitle="Progress">
**82%** complete
</Card>
</Row>

<Card title="Quick actions" subtitle="Shared dispatcher inside Card">
<Row gap={12} align="center" wrap>
<Button label="Refresh" tone="primary" onPress={() => set('refreshed', true)} />
<Button label="Export" tone="secondary" onPress={() => set('exported', true)} />
<Text size="sm" tone="muted">State: {state.refreshed ? "refreshed" : "idle"}</Text>
</Row>
</Card>

<Card tone="destructive" title="Review needed" subtitle="Before exporting">
Two flagged entries need attention.
</Card>`;

export function App() {
  return (
    <View class="flex-1 gap-4 bg-background p-4">
      <IntelligentAnswer
        source={source}
        components={{ ...layoutComponents, ...inputComponents }}
      />
    </View>
  );
}

mount(App);
