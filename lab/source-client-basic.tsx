import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type ActionTool } from "nsh-intelligent-ui";

export function App() {
  const calls = signal(0);
  const tools: Record<string, ActionTool> = {
    weather: async () => {
      calls.update((n) => n + 1);
      return { temperature: 21, city: "Seattle" };
    },
  };
  return (
    <View class="flex-1 gap-2">
      <Text>{`CALLS:${calls()}`}</Text>
      <IntelligentAnswer
        source='<Stat id="w1" label="Temp" source="weather" value={data ? data.temperature : -1} />'
        tools={tools}
      />
    </View>
  );
}

mount(App);
