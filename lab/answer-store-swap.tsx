import { mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

type Store = ReturnType<typeof createAnswerStore>;

export function App() {
  const s1: Store = createAnswerStore();
  const s2: Store = createAnswerStore();
  s1.set("v", "STORE_ONE");
  s2.set("v", "STORE_TWO");
  const which = signal<Store>(s1);
  const visible = signal(true);
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="SwapStore"
        onPress={() => {
          which.set(s2);
        }}
      >
        <Text>SwapStore</Text>
      </View>
      <View
        accessibilityLabel="ToggleAnswer"
        onPress={() => {
          visible.set(!visible());
        }}
      >
        <Text>ToggleAnswer</Text>
      </View>
      <Text>{`COUNTS ${s1.get("touched") ?? 0}:${s2.get("touched") ?? 0}`}</Text>
      <Text>{`DISPOSED ${s1.isDisposed ? 1 : 0}:${s2.isDisposed ? 1 : 0}`}</Text>
      {visible() ? (
        <IntelligentAnswer
          source="<Stat label='Val' value={state.v} />\n\n<Button label='DoWrite' onPress={set('touched', 1)} />"
          store={which()}
        />
      ) : null}
    </View>
  );
}

mount(App);
