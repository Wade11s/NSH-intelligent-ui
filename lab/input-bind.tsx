import { cleanup, mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { inputComponents } from "../src/ui/specs-inputs";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `{'Bagels: ' + (state.bagels ? state.bagels : 0)}

<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />

<Switch bind="notifications" initial={false} label="Notifications" hint="Only important updates." />

<Checkbox bind="agree" initial={false} label="Agree to terms" />

<Input bind="name" initial="" label="Name" placeholder="Ada" submit={() => set('submitted', (state.submitted ? state.submitted : 0) + 1)} />

<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }, { value: "vancouver", label: "Vancouver" }]} />

<Button label="Save" onPress={() => set('pressed', (state.pressed ? state.pressed : 0) + 1)} />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [
          `bagels=${String(store.get("bagels") ?? "")}`,
          `notifications=${String(store.get("notifications") ?? "")}`,
          `agree=${String(store.get("agree") ?? "")}`,
          `name=${String(store.get("name") ?? "")}`,
          `city=${String(store.get("city") ?? "")}`,
          `pressed=${String(store.get("pressed") ?? "")}`,
          `submitted=${String(store.get("submitted") ?? "")}`,
        ]}
      />
      <IntelligentAnswer
        source={source}
        store={store}
        components={inputComponents}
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
