import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip, PlainImpl } from "./answer-fixtures";

const source = `{'Clicks: ' + (state.clicks ? state.clicks : 0)}

<Plain label="Plain component" text={state.clicks ? state.clicks : 0} onPress={inc('clicks', 1)} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{ Plain: PlainImpl }}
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
