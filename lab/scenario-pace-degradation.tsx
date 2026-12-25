/**
 * Scenario 3 (last eight 5K paces) degradation harness: Chart empty data,
 * source patch data, empty patch, error patch and invalid chart JSON fence.
 */

import { cleanup, mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

const source = `# Pace chart states

<Chart id="empty-chart" type="line" title="Empty pace chart" data={[]} emptyText="No run data yet." />

<Chart id="degrade-chart" type="line" title="Pace history" source="pace.history" emptyText="No pace history yet." />

\`\`\`chart
{not json}
\`\`\`
`;

const PACE_PAYLOAD = {
  data: [
    { label: "Run 1", pace: 5.42, paceSec: 325, paceText: "5:25", distanceKm: 5 },
    { label: "Run 2", pace: 5.31, paceSec: 319, paceText: "5:19", distanceKm: 5 },
    { label: "Run 3", pace: 5.25, paceSec: 315, paceText: "5:15", distanceKm: 5 },
    { label: "Run 4", pace: 5.18, paceSec: 311, paceText: "5:11", distanceKm: 5 },
    { label: "Run 5", pace: 5.12, paceSec: 307, paceText: "5:07", distanceKm: 5 },
    { label: "Run 6", pace: 5.08, paceSec: 305, paceText: "5:05", distanceKm: 5 },
    { label: "Run 7", pace: 4.99, paceSec: 299, paceText: "4:59", distanceKm: 5 },
    { label: "Run 8", pace: 4.95, paceSec: 297, paceText: "4:57", distanceKm: 5 },
  ],
  count: 8,
  averagePace: 5.16,
  fastestPace: 4.95,
};

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <View class="flex-row flex-wrap gap-2">
        <View
          accessibilityLabel="Patch pace data"
          onPress={() => store.patch("degrade-chart", PACE_PAYLOAD)}
          class="min-h-11 rounded-(--radius) border border-border bg-secondary px-3 py-2"
        >
          <Text>Patch pace data</Text>
        </View>
        <View
          accessibilityLabel="Patch empty data"
          onPress={() => store.patch("degrade-chart", [])}
          class="min-h-11 rounded-(--radius) border border-border bg-secondary px-3 py-2"
        >
          <Text>Patch empty data</Text>
        </View>
        <View
          accessibilityLabel="Patch error"
          onPress={() => store.patchError("degrade-chart", "Source request failed")}
          class="min-h-11 rounded-(--radius) border border-border bg-secondary px-3 py-2"
        >
          <Text>Patch error</Text>
        </View>
      </View>
      <Text accessibilityLabel="diag-codes" class="text-xs text-muted-foreground">
        {`Codes: ${codes().join(",") || "none"}`}
      </Text>
      <IntelligentAnswer
        source={source}
        store={store}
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
