import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { canvasProbeComponents } from "./canvas-fixtures";

const plainSource = `No logic or Canvas in this answer.`;

const firstSource = `\`\`\`logic
function drawFirst(w, h) {
  clear("background");
  rect(0, 0, 20, 20, { fill: "chart-1" });
}
\`\`\`

<Canvas draw="drawFirst" label="First diagram" height={100} />
`;

const secondSource = `\`\`\`logic
function drawSecond(w, h) {
  clear("background");
  rect(0, 0, 30, 30, { fill: "chart-2" });
}
\`\`\`

<Canvas draw="drawSecond" label="Second diagram" height={100} />
`;

export function App() {
  const codes = signal<string[]>([]);
  const onDiagnostic = (diagnostic: Diagnostic) => {
    codes.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer source={plainSource} components={canvasProbeComponents()} />
      <IntelligentAnswer
        source={firstSource}
        components={canvasProbeComponents()}
        onDiagnostic={onDiagnostic}
      />
      <IntelligentAnswer
        source={secondSource}
        components={canvasProbeComponents()}
        onDiagnostic={onDiagnostic}
      />
      <Text accessibilityLabel="multi-diags">{codes().join(",")}</Text>
    </View>
  );
}

mount(App);
