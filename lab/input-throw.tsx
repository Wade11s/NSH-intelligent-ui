import { cleanup, mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { buttonSpec, inputComponents } from "../src/ui/specs-inputs";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `Before boom.

<Button label="Boom" onPress={() => set('boom', true)} />

<Slider bind="ok" initial={4} min={0} max={10} label="Alive" />

After boom.
`;

const throwingButton = {
  spec: buttonSpec,
  impl: () => {
    throw new Error("boom from control override");
  },
};

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip lines={() => [`ok=${String(store.get("ok") ?? "")}`]} />
      <IntelligentAnswer
        source={source}
        store={store}
        components={{ ...inputComponents, Button: throwingButton }}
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
