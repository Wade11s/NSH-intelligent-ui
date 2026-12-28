import { mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer, W_UNKNOWN_TOOL, type ActionTool, type Diagnostic } from "nsh-intelligent-ui";

export function App() {
  const store = createAnswerStore();
  const missingCount = signal(0);
  const tools: Record<string, ActionTool> = {
    knownTool: async () => ({ temperature: 99 }),
  };
  return (
    <View class="flex-1 gap-2">
      <Text>{`SLOT:${JSON.stringify(store.getData("m1") ?? null)}`}</Text>
      <Text>{`UNKNOWN_DIAGS:${missingCount()}`}</Text>
      <IntelligentAnswer
        store={store}
        source='<Stat id="m1" label="MissingMetric" source="nope" />'
        tools={tools}
        onDiagnostic={(d: Diagnostic) => {
          if (d.code === W_UNKNOWN_TOOL) missingCount.update((n) => n + 1);
        }}
      />
    </View>
  );
}

mount(App);
