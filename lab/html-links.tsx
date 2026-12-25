import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { createHtmlComponents } from "nsh-intelligent-ui/html";
import { DiagStrip, OpenedStrip } from "./answer-fixtures";

const source = `<Html id="links" html='<p><a href="https://example.com/page">GoodLink</a> <a href="mailto:hi@example.com">MailLink</a> <a href="javascript:alert(1)">BadLink</a></p>' />`;

export function App() {
  const opened = signal<string[]>([]);
  const codes = signal<string[]>([]);
  const components = createHtmlComponents({
    onOpenUrl: (url) => opened.update((list) => [...list, url]),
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
      <OpenedStrip urls={() => opened()} />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
