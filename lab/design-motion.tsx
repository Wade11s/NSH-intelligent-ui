import { mount, reduceMotion, Text, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Motion controls

<Card title="Motion controls">
<Switch bind="alerts" initial={false} label="Notifications" hint="Only important updates." />

<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />

<Button label="Save" onPress={() => set('saved', true)} />
</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <Text class="text-sm text-muted-foreground">
        {`Reduced motion: ${reduceMotion() ? "on" : "off"}`}
      </Text>
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
