import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip, LabelImpl, labelSpec } from "./answer-fixtures";

export function App() {
  const raw = signal("Start paragraph.\n\n<Lab");
  const streaming = signal(true);
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2">
      <View accessibilityLabel="Finish" onPress={() => streaming.set(false)}>
        <Text>Finish</Text>
      </View>
      <IntelligentAnswer
        source={() => raw()}
        streaming={streaming()}
        components={{ Label: { spec: labelSpec, impl: LabelImpl } }}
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
