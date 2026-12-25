import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  BoomImpl,
  boomSpec,
  DiagStrip,
  LabelImpl,
  labelSpec,
} from "./answer-fixtures";

const source = `# Before

<Boom/>

<Label label="Survivor" />

After throw.
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          Boom: { spec: boomSpec, impl: BoomImpl },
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
