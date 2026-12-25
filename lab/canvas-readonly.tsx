import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip } from "./answer-fixtures";
import { canvasProbeComponents } from "./canvas-fixtures";

const source = `\`\`\`logic
function drawWrite(w, h) {
  state.secret = "changed";
  rect(0, 0, 20, 20, { fill: "primary" });
}
\`\`\`

{'Secret: ' + (state.secret ? state.secret : 'none')}

<Canvas draw="drawWrite" label="Read only diagram" height={120} />
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={canvasProbeComponents()}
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
