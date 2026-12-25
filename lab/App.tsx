import { mount, Text, View } from "nsh";
import { PROTOCOL_VERSION } from "nsh-intelligent-ui";

export function App() {
  return (
    <View class="flex-1 items-center justify-center gap-2 p-4">
      <Text class="text-lg font-semibold text-foreground">Intelligent UI Lab</Text>
      <Text class="text-sm text-muted-foreground">Protocol {PROTOCOL_VERSION}</Text>
    </View>
  );
}

mount(App);
