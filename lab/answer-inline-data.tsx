import { mount, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

const SOURCE = [
  "Top inline: {1 + 2}",
  "",
  '<Card title="LiteralCard" id="c1" data={{foo: "INLINE_OK"}}>',
  "",
  "Literal inline: {data ? data.foo : 'DATA_MISSING'}",
  "",
  "</Card>",
  "",
  '<Card title="SlotCard" id="slotCard">',
  "",
  "Slot inline: {data ? data.v : 'NO_SLOT'}",
  "",
  '<Card title="InnerCard" id="innerCard" data={{tag: "INNER_TAG"}}>',
  "",
  "Inner inline: {data ? data.tag : 'INNER_MISSING'}",
  "",
  "</Card>",
  "",
  "</Card>",
].join("\n");

export function App() {
  const store = createAnswerStore();
  store.patch("slotCard", { v: "PATCHED_INITIAL" });
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="RepatchSlot"
        onPress={() => {
          store.patch("slotCard", { v: "PATCHED_NEXT" });
        }}
      >
        <Text>RepatchSlot</Text>
      </View>
      <IntelligentAnswer source={SOURCE} store={store} />
    </View>
  );
}

mount(App);
