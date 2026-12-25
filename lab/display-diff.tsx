import { cleanup, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { DiagStrip } from "./input-shared";

const source = `# Diffs

<Diff id="unifiedDiff" before={state.before} after={state.after} mode="unified" />

<Diff id="splitDiff" before={state.before} after={state.after} mode="split" />

<Diff id="literalDiff" before="Hello" after="Hello world" />

<Diff id="sourceDiff" source="draft" before={data.before} after={data.after} />

<Diff id="pureDiff" source="draft" />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  store.set("before", "Draft one\nSecond line\nKeep");
  store.set("after", "Draft two\nSecond line\nKeep\nAdded line");
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <View
        accessibilityLabel="Update diff"
        onPress={() =>
          store.set("after", "Draft three\nSecond line\nKeep\nAdded line")
        }
      >
        <Text>Update diff</Text>
      </View>
      <View
        accessibilityLabel="Patch diff"
        onPress={() =>
          store.patch("sourceDiff", { before: "Old value", after: "New value" })
        }
      >
        <Text>Patch diff</Text>
      </View>
      <View
        accessibilityLabel="Error diff"
        onPress={() => store.patchError("sourceDiff", "draft failed")}
      >
        <Text>Error diff</Text>
      </View>
      <View
        accessibilityLabel="Patch pure diff"
        onPress={() =>
          store.patch("pureDiff", { before: "Alpha draft", after: "Beta draft" })
        }
      >
        <Text>Patch pure diff</Text>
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
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
