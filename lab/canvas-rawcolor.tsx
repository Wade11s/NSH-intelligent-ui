import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip } from "./answer-fixtures";
import { canvasProbeComponents } from "./canvas-fixtures";

const source = `\`\`\`logic
function drawRaw(w, h) {
  rect(0, 0, 40, 40, { fill: "#ff0000" });
}
\`\`\`

<Canvas draw="drawRaw" label="Raw color diagram" height={120} />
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
