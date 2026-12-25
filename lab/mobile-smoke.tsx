import { cleanup, mount, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { StatusStrip } from "./input-shared";

// Compact mobile smoke screen: only default built-ins, sized to fit a phone
// viewport so every control is reachable without scrolling.
const source = `# Mobile Smoke

<Slider bind="radius" initial={4} min={1} max={12} label="Radius" />

<Switch bind="alerts" initial={false} label="Alerts" />

<Button label="Save" tone="primary" onPress={() => set('pressed', (state.pressed ? state.pressed : 0) + 1)} />

<Input bind="name" initial="" label="Name" placeholder="Name" />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  return (
    <View class="flex-1 gap-2 bg-background p-2">
      <StatusStrip
        lines={() => [
          `radius=${String(store.get("radius") ?? "")}`,
          `alerts=${String(store.get("alerts") ?? "")}`,
          `pressed=${String(store.get("pressed") ?? "")}`,
          `name=${String(store.get("name") ?? "")}`,
        ]}
      />
      <IntelligentAnswer source={source} store={store} />
    </View>
  );
}

mount(App);
