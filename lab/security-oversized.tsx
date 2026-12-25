/**
 * IU-041 oversized answer harness (L2 hardened test).
 *
 * A 100KB+ answer is truncated at maxAnswerChars (100,000) with
 * E_ANSWER_TOO_LARGE; the diagnostic line is rendered above the answer so it
 * stays on screen while the truncated text renders.
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

const OVERSIZED_SOURCE =
  "A".repeat(100_000) + "TAIL_MARKER\n\n<Text>After oversized</Text>";

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-1 p-2">
      <Text>Still alive</Text>
      <Text class="text-xs text-muted-foreground">
        {`OVERSIZED DIAG ${codes().join(" ")}`}
      </Text>
      <IntelligentAnswer
        source={OVERSIZED_SOURCE}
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
