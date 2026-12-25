import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  ActionButtonImpl,
  actionButtonSpec,
  DiagStrip,
} from "./answer-fixtures";

const source = `\`\`\`logic
function double(x) {
  return x * 2;
}
function bump() {
  state.clicks = (state.clicks ? state.clicks : 0) + 1;
  return state.clicks;
}
// LOGIC_SOURCE_SHOULD_NOT_RENDER
\`\`\`

{'Double: ' + double(21)}

{'Clicks: ' + (state.clicks ? state.clicks : 0)}

{'Later: ' + laterFn()}

<ActionButton label="LogicBump" onPress={bump()} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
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
