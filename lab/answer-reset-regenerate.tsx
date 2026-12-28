import { mount, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

export function App() {
  const store = createAnswerStore();
  store.pushDelta("First body");
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="ResetOnly"
        onPress={() => {
          store.reset();
        }}
      >
        <Text>ResetOnly</Text>
      </View>
      <View
        accessibilityLabel="PushSecond"
        onPress={() => {
          store.pushDelta("Second body");
          store.finish("stop");
        }}
      >
        <Text>PushSecond</Text>
      </View>
      <IntelligentAnswer source={store.text} store={store} />
    </View>
  );
}

mount(App);
