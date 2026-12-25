/**
 * IU-041 many-diagnostics harness (L2 hardened test).
 *
 * 500 unknown components emit 500 W_UNKNOWN_COMPONENT diagnostics; the store
 * caps retained diagnostics at 100 and ends with W_DIAGNOSTIC_LIMIT.
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

const MANY_UNKNOWN_SOURCE = Array.from(
  { length: 500 },
  (_, index) => `<Unknown${index} />`,
).join("\n");

export function App() {
  const count = signal(0);
  const last = signal("");
  return (
    <View class="flex-1 gap-1 p-2">
      <Text>Still alive</Text>
      <Text class="text-xs text-muted-foreground">{`MANYDIAG Count: ${count()}`}</Text>
      <Text class="text-xs text-muted-foreground">{`MANYDIAG Last: ${last()}`}</Text>
      <IntelligentAnswer
        source={MANY_UNKNOWN_SOURCE}
        onDiagnostic={(diagnostic: Diagnostic) => {
          count.update((value) => value + 1);
          last.set(diagnostic.code);
        }}
      />
    </View>
  );
}

mount(App);
