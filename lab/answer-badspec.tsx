import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip, LabelImpl, labelSpec } from "./answer-fixtures";

const badSpec = {
  name: "Broken",
  summary: "invalid spec",
  props: null,
} as never;

const throwingSpec = {
  get name() {
    return "Throwing";
  },
  get summary() {
    return "throws on props";
  },
  get props() {
    throw new Error("spec props boom");
  },
} as never;

const source = `Before.

<Broken label="Fallback impl" />

<Throwing label="Throwing fallback" />

<NoImpl/>

<Label label="Good" />

After.
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          Broken: { spec: badSpec, impl: LabelImpl },
          Throwing: { spec: throwingSpec, impl: LabelImpl },
          NoImpl: { spec: badSpec },
          Label: { spec: labelSpec, impl: LabelImpl },
        }}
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
