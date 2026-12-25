import { cleanup, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { ProgressImpl } from "../src/ui/progress";
import { StatImpl } from "../src/ui/stat";
import { DiagStrip, StatusStrip } from "./input-shared";

const source = `# Display metrics

<Stat id="temp" label="Temperature" value={62} unit="°F" delta={-3.5} hint="Compared with yesterday" tone="default" />

<Stat id="budget" label="Budget" value={1250} unit="USD" delta="+12%" hint="This month" tone="primary" />

<Stat id="mutedStat" label="Muted metric" value="steady" tone="muted" />

<Stat id="destructiveStat" label="Risk" value={7} tone="destructive" />

<Stat id="sourceStat" label="Source temperature" value={data.temperature} unit="°C" delta={data.delta} hint="From source tool" />

<Stat id="badStat" label="Invalid metric" value={state.bad} hint="Never crashes" />

<Stat id="pureStat" label="Pure source metric" source="weather" />

<Progress id="goal" label="Goal" value={4} max={10} showValue />

<Progress id="fraction" label="Fraction" value={0.5} max={1} showValue />

<Progress id="clampedHigh" label="Clamped high" value={25} max={10} showValue />

<Progress id="clampedLow" label="Clamped low" value={-5} max={10} showValue />

<Progress id="zeroMax" label="Zero max" value={3} max={0} showValue />

<Progress id="hiddenValue" label="Hidden value" value={7} max={10} showValue={false} />

<Progress id="sourceProgress" label="Source progress" value={data.progress} max={10} showValue />

<Progress id="toneDestructive" label="Tone" value={6} max={10} tone="destructive" />

<Progress id="pureProgress" label="Pure progress" source="job" />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [`bad=${String(store.get("bad") ?? "")}`]}
      />
      <View accessibilityLabel="Patch source" onPress={() => store.patch("sourceStat", { temperature: 21.5, delta: 1.2 })}>
        <Text>Patch source</Text>
      </View>
      <View accessibilityLabel="Error source" onPress={() => store.patchError("sourceStat", "weather failed")}>
        <Text>Error source</Text>
      </View>
      <View accessibilityLabel="Patch progress" onPress={() => store.patch("sourceProgress", { progress: 6 })}>
        <Text>Patch progress</Text>
      </View>
      <View
        accessibilityLabel="Patch pure stat"
        onPress={() =>
          store.ingest({
            type: "answer.patch",
            key: "pureStat",
            data: { value: 21 },
          })
        }
      >
        <Text>Patch pure stat</Text>
      </View>
      <View
        accessibilityLabel="Patch pure progress"
        onPress={() => store.patch("pureProgress", 0.5)}
      >
        <Text>Patch pure progress</Text>
      </View>
      <View accessibilityLabel="Set bad object" onPress={() => store.set("bad", { nested: true })}>
        <Text>Set bad object</Text>
      </View>
      <View accessibilityLabel="Set bad number" onPress={() => store.set("bad", Number.NaN)}>
        <Text>Set bad number</Text>
      </View>
      <IntelligentAnswer
        source={source}
        store={store}
        components={displayComponents}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <ProgressImpl id="directNaN" label="Direct NaN" value={Number.NaN} max={10} showValue />
      <ProgressImpl id="directObjectProgress" label="Direct object progress" value={{ bad: 1 }} max={10} showValue />
      <StatImpl id="directNaNStat" label="Direct NaN metric" value={Number.NaN} />
      <StatImpl id="directObjectStat" label="Direct object metric" value={{ nested: true }} />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
