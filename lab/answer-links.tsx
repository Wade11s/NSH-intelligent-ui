import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip, OpenedStrip } from "./answer-fixtures";

const source = `[Good](https://example.com/page)

[Bad](javascript:alert(1))

[Mail](mailto:hi@example.com)

[Anchor](#section)

![Blocked image](javascript:alert(1))

![Blocked default https](https://cdn.example.com/pic.png)
`;

export function App() {
  const codes = signal<string[]>([]);
  const opened = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        onOpenUrl={(url) => opened.update((list) => [...list, url])}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <DiagStrip codes={() => codes()} />
      <OpenedStrip urls={() => opened()} />
    </View>
  );
}

mount(App);
