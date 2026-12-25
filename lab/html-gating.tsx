import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { htmlEscapeComponents } from "nsh-intelligent-ui/html";
import { DiagStrip } from "./answer-fixtures";

const source = `<Html id="gated" mode="webview" html="<p>Gated webview request</p>" allowWebview="true" baseUrl="https://evil.example/" />`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={htmlEscapeComponents}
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
