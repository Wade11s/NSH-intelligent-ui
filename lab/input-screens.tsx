import { cleanup, mount, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { inputComponents } from "../src/ui/specs-inputs";

const source = `# Preferences

<Slider bind="radius" initial={4} min={1} max={12} label="Bagel radius" />

<Slider bind="opacity" initial={0.5} min={0} max={1} step={0.05} label="Opacity" format="percent" />

<Switch bind="alerts" initial={true} label="Notifications" hint="Only important updates." />

<Checkbox bind="agree" initial={true} label="I agree to the terms" />

<Input bind="name" initial="Ada" label="Name" placeholder="Your name" />

<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }, { value: "vancouver", label: "Vancouver" }]} />

<Button label="Save" tone="primary" onPress={() => set('saved', true)} />

<Button label="Cancel" tone="secondary" onPress={() => set('cancelled', true)} />

<Button label="Delete" tone="destructive" onPress={() => set('deleted', true)} />

<Button label="Ghost" tone="ghost" onPress={() => set('ghost', true)} />

<Button label="Saving" tone="primary" busy onPress={() => set('saving', true)} />

<Button label="Disabled" tone="primary" disabled onPress={() => set('disabled', true)} />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  return (
    <View class="flex-1">
      <IntelligentAnswer source={source} store={store} components={inputComponents} />
    </View>
  );
}

mount(App);
