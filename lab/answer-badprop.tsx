import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip, LabelImpl, labelSpec } from "./answer-fixtures";

const source = `Before.

<Label label="Bad props" bogus="nope" class="bg-destructive" count="not-a-number" />

<Label label="Expr bad" count={1 / 0} />

After.
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{ Label: { spec: labelSpec, impl: LabelImpl } }}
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
