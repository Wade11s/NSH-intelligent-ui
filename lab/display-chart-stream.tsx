import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { DiagStrip } from "./input-shared";

const initial = '```chart\n{"type":"bar","title":"Stream Chart","data":[1,\n```';

export function App() {
  const raw = signal(initial);
  const streaming = signal(true);
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <View
        accessibilityLabel="Complete chart"
        onPress={() => {
          raw.set('```chart\n{"type":"bar","title":"Stream Chart","data":[1,2,3]}\n```');
          streaming.set(false);
        }}
      >
        <Text>Complete chart</Text>
      </View>
      <View
        accessibilityLabel="Break chart"
        onPress={() => {
          raw.set("```chart\n{not json}\n```");
          streaming.set(false);
        }}
      >
        <Text>Break chart</Text>
      </View>
      <IntelligentAnswer
        source={() => raw()}
        streaming={streaming()}
        components={displayComponents}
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
