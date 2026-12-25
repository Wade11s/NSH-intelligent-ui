import { cleanup, mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { inputComponents } from "../src/ui/specs-inputs";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `{'Level: ' + (state.level ? state.level : 0)}

<Slider value={state.level} onChange={(v) => set('level', v)} min={0} max={10} step={1} label="Level" format="percent" />

<Switch value={state.dark} onChange={(v) => set('dark', v)} label="Dark mode" />

<Checkbox value={state.terms} onChange={(v) => set('terms', v)} label="Accept terms" />

<Input value={state.email} onChange={(v) => set('email', v)} label="Email" placeholder="you@example.com" keyboardType="email-address" submit={() => set('submitted', true)} />

<Select value={state.city} onChange={(v) => set('city', v)} label="City" placeholder="Pick a city" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />

<Button label="Run" tone="secondary" onPress={() => set('ran', true)} />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [
          `level=${String(store.get("level") ?? "")}`,
          `dark=${String(store.get("dark") ?? "")}`,
          `terms=${String(store.get("terms") ?? "")}`,
          `email=${String(store.get("email") ?? "")}`,
          `city=${String(store.get("city") ?? "")}`,
          `submitted=${String(store.get("submitted") ?? "")}`,
          `ran=${String(store.get("ran") ?? "")}`,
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
