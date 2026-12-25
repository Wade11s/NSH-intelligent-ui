import { cleanup, mount, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { StatusStrip } from "./input-shared";

const source = `# Preferences

<Card title="Profile" subtitle="Edit your preferences">
<Slider bind="radius" initial={4} min={1} max={12} label="Bagel radius" />

<Slider bind="opacity" initial={0.5} min={0} max={1} step={0.05} label="Opacity" format="percent" />

<Switch bind="alerts" initial={false} label="Notifications" hint="Only important updates." />

<Checkbox bind="agree" initial={false} label="Agree to terms" />

<Input bind="name" initial="Ada" label="Name" placeholder="Your name" />

<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }, { value: "vancouver", label: "Vancouver" }]} />

<Row gap={8} align="center" wrap>
<Button label="Save" tone="primary" onPress={() => set('pressed', (state.pressed ? state.pressed : 0) + 1)} />
<Button label="Cancel" tone="secondary" onPress={() => set('cancelled', true)} />
<Button label="Delete" tone="destructive" onPress={() => set('deleted', true)} />
<Button label="Ghost" tone="ghost" onPress={() => set('ghost', true)} />
</Row>
</Card>
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  return (
    <View class="flex-1 gap-2 bg-background p-2">
      <StatusStrip
        lines={() => [
          `radius=${String(store.get("radius") ?? "")}`,
          `opacity=${String(store.get("opacity") ?? "")}`,
          `alerts=${String(store.get("alerts") ?? "")}`,
          `agree=${String(store.get("agree") ?? "")}`,
          `name=${String(store.get("name") ?? "")}`,
          `city=${String(store.get("city") ?? "")}`,
          `pressed=${String(store.get("pressed") ?? "")}`,
        ]}
      />
      <IntelligentAnswer source={source} store={store} />
    </View>
  );
}

mount(App);
