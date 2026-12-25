import { mount, Text, View } from "nsh";
import { IntelligentAnswer, PROTOCOL_VERSION } from "nsh-intelligent-ui";

const source = `# Intelligent UI Lab

<Card title="Built-in showcase" subtitle="Rendered with the default built-in registry">
<Text tone="muted">Every component below renders without a host components map.</Text>

<Row columns={2} gap={12}>
<Stat label="Revenue" value={12480} unit="USD" delta={8.2} hint="Compared with last week" />
<Progress label="Goal" value={82} max={100} showValue />
</Row>

<Slider bind="radius" initial={4} min={1} max={12} label="Bagel radius" />

<Row gap={8} align="center" wrap>
<Button label="Save" tone="primary" onPress={() => set('saved', true)} />
<Button label="Secondary" tone="secondary" onPress={() => set('secondary', true)} />
</Row>
</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <Text class="text-sm text-muted-foreground">{`Protocol ${PROTOCOL_VERSION}`}</Text>
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
