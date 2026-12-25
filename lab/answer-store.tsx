import { computed, mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

export function App() {
  const store = createAnswerStore();
  const visible = signal(true);
  const status = computed(() => {
    visible();
    return store.isDisposed ? "disposed" : "alive";
  });
  return (
    <View class="flex-1 gap-2">
      <View accessibilityLabel="Hide" onPress={() => visible.set(false)}>
        <Text>Hide</Text>
      </View>
      <If when={visible()}>
        <IntelligentAnswer source="Hello." store={store} />
      </If>
      <Text>{status()}</Text>
    </View>
  );
}

mount(App);
