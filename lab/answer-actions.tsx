import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  ActionButtonImpl,
  actionButtonSpec,
  ActionInputImpl,
  actionInputSpec,
  DiagStrip,
  LabelImpl,
  labelSpec,
} from "./answer-fixtures";

const source = `{'Clicks: ' + (state.clicks ? state.clicks : 0)}

{'Name: ' + (state.name ? state.name : 'none')}

<ActionButton label="Bump" onPress={inc('clicks', 1)} />

<ActionInput label="SetName" onChange={(v) => set('name', v)} />

<Label label="Count" count={state.clicks ? state.clicks : 0} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          ActionButton: { spec: actionButtonSpec, impl: ActionButtonImpl },
          ActionInput: { spec: actionInputSpec, impl: ActionInputImpl },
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
