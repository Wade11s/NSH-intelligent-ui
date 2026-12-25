/**
 * IU-041 maxNodes overflow harness (L2 hardened test).
 *
 * 600 leaf `<Text>` components exceed maxNodes=500: the first 500 render as
 * real components, the raw tail is kept as inert text with E_ANSWER_TOO_LARGE
 * (no internal markers, no ErrorBoundary fallback).
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

const MANY_TAGS_SOURCE = Array.from(
  { length: 600 },
  (_, index) => `<Text>item ${index}</Text>`,
).join("\n");

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-1 p-2">
      <Text>Still alive</Text>
      <Text class="text-xs text-muted-foreground">
        {`MANYTAGS DIAG ${codes().join(" ")}`}
      </Text>
      <IntelligentAnswer
        source={MANY_TAGS_SOURCE}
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
