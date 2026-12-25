import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  CounterImpl,
  counterSpec,
  DiagStrip,
  LabelImpl,
  labelSpec,
} from "./answer-fixtures";

export function App() {
  const raw = signal("Alpha paragraph.\n\n<Counter />");
  const streaming = signal(true);
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="Append"
        onPress={() =>
          raw.update(
            (text) =>
              `${text}\n\nBeta paragraph <Label label="Appended" />`,
          )
        }
      >
        <Text>Append</Text>
      </View>
      <View accessibilityLabel="Finish" onPress={() => streaming.set(false)}>
        <Text>Finish</Text>
      </View>
      <IntelligentAnswer
        source={() => raw()}
        streaming={streaming()}
        components={{
          Label: { spec: labelSpec, impl: LabelImpl },
          Counter: { spec: counterSpec, impl: CounterImpl },
        }}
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
