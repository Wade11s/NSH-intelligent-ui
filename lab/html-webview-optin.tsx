import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { createHtmlComponents } from "nsh-intelligent-ui/html";
import { DiagStrip } from "./answer-fixtures";

const source = `<Html id="wv" mode="webview" html="<h2>WebView Body</h2><p>Hello webview</p><script>globalThis.__wvpwned = 1;</script>" />`;

export function App() {
  const codes = signal<string[]>([]);
  const components = createHtmlComponents({
    allowWebview: true,
    allowedWebviewOrigins: ["https://example.com", "*.trusted.test"],
  });
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={components}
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
