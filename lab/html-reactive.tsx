import { mount, signal, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { htmlEscapeComponents } from "nsh-intelligent-ui/html";
import { DiagStrip } from "./answer-fixtures";

const OVERSIZE = `<p>${"A".repeat(33000)}TAIL_MARKER</p>`;

const source = `<Button label="UpdateHtml" onPress={() => set('html', state.second)} />

<Button label="OversizeHtml" onPress={() => set('html', state.oversize)} />

<Button label="EmptyHtml" onPress={() => set('html', "")} />

<Html id="live" html={state.html} />`;

export function App() {
  const store = createAnswerStore();
  store.set("html", "<p>First version</p>");
  store.set(
    "second",
    `<p>Second version</p><script>globalThis.__pwned2 = 1;</script>`,
  );
  store.set("oversize", OVERSIZE);
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2">
      <DiagStrip codes={() => codes()} />
      <IntelligentAnswer
        source={source}
        store={store}
        components={htmlEscapeComponents}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
    </View>
  );
}

mount(App);
