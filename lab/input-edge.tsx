import { cleanup, mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { ButtonImpl } from "../src/ui/button";
import { CheckboxImpl } from "../src/ui/checkbox";
import { InputImpl } from "../src/ui/input";
import { SelectImpl } from "../src/ui/select";
import { SliderImpl } from "../src/ui/slider";
import { inputComponents } from "../src/ui/specs-inputs";
import { SwitchImpl } from "../src/ui/switch";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `<Select bind="badOpts" label="Bad options" options="oops" placeholder="No choices" />

<Select bind="mixed" label="Mixed options" placeholder="Mixed" options={["alpha", { value: "beta" }, { value: "gamma", label: "Gamma" }, { label: "NoValue" }, 42]} />

<Slider min={0} max={10} />

<Select label="Missing options" />

<Button label="Missing action" />

`;

function ZeroProps() {
  return (
    <View class="gap-1">
      {SliderImpl({})}
      {SwitchImpl({})}
      {CheckboxImpl({})}
      {InputImpl({})}
      {SelectImpl({})}
      {SelectImpl({
        label: "Zero disabled select",
        options: [{ value: "a", label: "Alpha" }],
        value: "a",
        disabled: true,
      })}
      {ButtonImpl({})}
    </View>
  );
}

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [
          `badOpts=${String(store.get("badOpts") ?? "")}`,
          `mixed=${String(store.get("mixed") ?? "")}`,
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
      <ZeroProps />
    </View>
  );
}

mount(App);
