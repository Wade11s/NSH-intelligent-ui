import { mount, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

const SOURCE = [
  "Top inline: {1 + 2}",
  "",
  '<Card title="SlotCard" id="slotCard">',
  "",
  "Slot inline: {data ? data.v : 'NO_SLOT'}",
  "",
  '<Card title="InnerCard" id="innerCard">',
  "",
  "Inner inline: {data ? data.tag : 'INNER_MISSING'}",
  "",
  "</Card>",
  "",
  '<Text>Text child: {data ? data.v : "TEXT_MISS"}</Text>',
  "",
  "</Card>",
  "",
  '<Card title={data ? data.foo : "NO_TITLE"} id="withBoth" data={{foo: "LIT_FOO"}}>',
  "",
  "Both inline: {data ? data.foo : 'NO_INLINE'}",
  "",
  "</Card>",
  "",
  '<Card title="NoSlotCard" id="noSlot">',
  "",
  "NoSlot inline: {data ? data.v : 'CLEAN_NO_SLOT'}",
  "",
  "</Card>",
].join("\n");

export function App() {
  const store = createAnswerStore();
  store.patch("slotCard", { v: "PATCHED_INITIAL", tag: "OUTER_TAG" });
  store.patch("innerCard", { tag: "INNER_SLOT_TAG" });
  store.patch("withBoth", { foo: "SLOT_FOO" });
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="RepatchSlot"
        onPress={() => {
          store.patch("slotCard", { v: "PATCHED_NEXT", tag: "OUTER_TAG_2" });
        }}
      >
        <Text>RepatchSlot</Text>
      </View>
      <IntelligentAnswer source={SOURCE} store={store} />
    </View>
  );
}

mount(App);
