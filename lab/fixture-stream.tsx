/**
 * Streaming L2 harness (IU-032): replays a subset of valid fixtures through
 * `<IntelligentAnswer>` in 3 chunks with `streaming` toggled off at the end.
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { fixtureById } from "../tests/fixtures";
import { fixtureComponents } from "./fixture-harness";

function splitChunks(markdown: string, count: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  for (let index = 1; index <= count; index += 1) {
    const end =
      index === count
        ? markdown.length
        : Math.floor((markdown.length * index) / count);
    chunks.push(markdown.slice(start, end));
    start = end;
  }
  return chunks;
}

const STREAM_IDS = [
  "valid-weather-compare",
  "valid-bagel-scaling",
  "valid-primitives-canvas",
];

const specs = STREAM_IDS.map((id) => {
  const fixture = fixtureById(id);
  if (fixture === undefined) {
    throw new Error(`missing streaming fixture ${id}`);
  }
  return {
    id,
    chunks: splitChunks(fixture.markdown, 3),
  };
});

export function App() {
  const step = signal(1);
  const entries = specs.map((spec) => ({
    spec,
    raw: signal(spec.chunks[0] ?? ""),
    streaming: signal(true),
    codes: signal<string[]>([]),
  }));

  const advance = () => {
    const next = Math.min(step() + 1, 3);
    step.set(next);
    for (const entry of entries) {
      entry.raw.set(entry.spec.chunks.slice(0, next).join(""));
    }
  };

  const finish = () => {
    for (const entry of entries) entry.streaming.set(false);
  };

  return (
    <View class="flex-1 gap-2 p-2">
      <View accessibilityLabel="StreamNext" onPress={advance}>
        <Text>Stream next chunk</Text>
      </View>
      <View accessibilityLabel="StreamFinish" onPress={finish}>
        <Text>Finish stream</Text>
      </View>
      {entries.map((entry) => (
        <View testID={`stream-${entry.spec.id}`} class="gap-1">
          <IntelligentAnswer
            source={() => entry.raw()}
            streaming={entry.streaming()}
            components={fixtureComponents}
            onDiagnostic={(diagnostic: Diagnostic) => {
              entry.codes.update((list) =>
                list.includes(diagnostic.code)
                  ? list
                  : [...list, diagnostic.code],
              );
            }}
          />
          <Text class="text-xs text-muted-foreground">
            {`DIAG stream-${entry.spec.id}: ${entry.codes().join(" ")}`}
          </Text>
        </View>
      ))}
    </View>
  );
}

mount(App);
