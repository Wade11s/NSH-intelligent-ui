import { mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import {
  ActionButtonImpl,
  actionButtonSpec,
  DiagStrip,
} from "./answer-fixtures";

const source = `<ActionButton label="CallMissing" onPress={call('missing', {})} />`;

export function App() {
  const store = createAnswerStore();
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        store={store}
        components={{
          ActionButton: { spec: actionButtonSpec, impl: ActionButtonImpl },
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
