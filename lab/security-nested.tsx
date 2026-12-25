/**
 * IU-041 deeply nested / many-tag harness (L2 hardened test).
 *
 * 520 nested `<Card>` tags exceed maxNodes (500); parsing stops with
 * E_ANSWER_TOO_LARGE and the app keeps rendering. The diagnostic line and
 * payload marker are placed before the nested block so they stay visible.
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

const NESTED_SOURCE =
  "Nested payload\n\n" +
  Array.from({ length: 520 }, () => "<Card>").join("") +
  "deep" +
  Array.from({ length: 520 }, () => "</Card>").join("") +
  "\n\nAfter nested";

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-1 p-2">
      <Text>Still alive</Text>
      <Text class="text-xs text-muted-foreground">
        {`NESTED DIAG ${codes().join(" ")}`}
      </Text>
      <IntelligentAnswer
        source={NESTED_SOURCE}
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
