import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Disabled and busy controls

<Card title="Control states">
<Slider bind="disSlider" initial={5} min={0} max={10} label="Disabled slider" disabled />

<Switch bind="disSwitch" initial={true} label="Disabled switch" disabled />

<Checkbox bind="disCheck" initial={false} label="Disabled checkbox" disabled />

<Input bind="disInput" initial="Locked" label="Locked input" />

<Select bind="disCity" initial="seattle" label="Disabled city" disabled options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />

<Row gap={8} align="center" wrap>
<Button label="Disabled button" disabled onPress={() => set('disabledPressed', true)} />
<Button label="Busy button" busy onPress={() => set('busyPressed', true)} />
<Button label="Secondary" tone="secondary" onPress={() => set('secondaryPressed', true)} />
<Button label="Ghost" tone="ghost" onPress={() => set('ghostPressed', true)} />
</Row>
</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
