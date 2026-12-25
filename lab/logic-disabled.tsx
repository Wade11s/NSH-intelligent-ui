import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  ActionButtonImpl,
  actionButtonSpec,
  DiagStrip,
} from "./answer-fixtures";

const source = `\`\`\`logic
function hiddenFn() {
  state.secret = "ran";
  return 42;
}
\`\`\`

{'Secret: ' + (state.secret ? state.secret : 'none')}

{'Later: ' + hiddenFn()}

<ActionButton label="HiddenBump" onPress={hiddenFn()} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        allowLogic={false}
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
