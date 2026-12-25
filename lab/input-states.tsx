import { cleanup, mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { inputComponents } from "../src/ui/specs-inputs";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `<Slider bind="disSlider" initial={5} min={0} max={10} label="Disabled slider" disabled />

<Switch bind="disSwitch" initial={true} label="Disabled switch" disabled />

<Checkbox bind="disCheck" initial={false} label="Disabled checkbox" disabled />

<Button label="Disabled button" disabled onPress={() => set('disabledPressed', true)} />

<Button label="Busy button" busy onPress={() => set('busyPressed', true)} />

<Button label="Toggle busy" tone="ghost" onPress={() => set('busyOn', true)} />

<Button label="Now busy" tone="destructive" busy={state.busyOn ? true : false} onPress={() => set('latePressed', true)} />

<Button label="Expr disabled" tone="secondary" disabled={state.busyOn ? true : false} onPress={() => set('exprPressed', true)} />

<Button label="Secondary" tone="secondary" onPress={() => set('secondaryPressed', true)} />

<Button label="Ghost" tone="ghost" onPress={() => set('ghostPressed', true)} />

<Button label="Danger" tone="destructive" onPress={() => set('dangerPressed', true)} />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [
          `disSlider=${String(store.get("disSlider") ?? "")}`,
          `disSwitch=${String(store.get("disSwitch") ?? "")}`,
          `disCheck=${String(store.get("disCheck") ?? "")}`,
          `disabledPressed=${String(store.get("disabledPressed") ?? "")}`,
          `busyPressed=${String(store.get("busyPressed") ?? "")}`,
          `busyOn=${String(store.get("busyOn") ?? "")}`,
          `latePressed=${String(store.get("latePressed") ?? "")}`,
          `exprPressed=${String(store.get("exprPressed") ?? "")}`,
          `secondaryPressed=${String(store.get("secondaryPressed") ?? "")}`,
          `ghostPressed=${String(store.get("ghostPressed") ?? "")}`,
          `dangerPressed=${String(store.get("dangerPressed") ?? "")}`,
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
