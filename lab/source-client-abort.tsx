import { mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer, type ActionTool } from "nsh-intelligent-ui";

export function App() {
  const store = createAnswerStore();
  store.set("city", "A");
  const resolvers: Array<(value: unknown) => void> = [];
  const abortEvents = signal(0);
  const calls = signal(0);

  const tools: Record<string, ActionTool> = {
    weather: (_args, options) =>
      new Promise((resolve) => {
        resolvers.push(resolve);
        options.signal?.addEventListener("abort", () => {
          abortEvents.update((n) => n + 1);
        });
        calls.update((n) => n + 1);
      }),
  };

  return (
    <View class="flex-1 gap-2">
      <Text>{`CALLS:${calls()}`}</Text>
      <Text>{`ABORT_EVENTS:${abortEvents()}`}</Text>
      <Text>{`SLOT_CITY:${slotCityText(store)}`}</Text>
      <View
        accessibilityLabel="SetCityB"
        onPress={() => {
          store.set("city", "B");
        }}
      >
        <Text>SetCityB</Text>
      </View>
      <View
        accessibilityLabel="SetCityC"
        onPress={() => {
          store.set("city", "C");
        }}
      >
        <Text>SetCityC</Text>
      </View>
      <View
        accessibilityLabel="Resolve0"
        onPress={() => {
          resolvers[0]?.({ city: "STALE_FROM_0" });
        }}
      >
        <Text>Resolve0</Text>
      </View>
      <View
        accessibilityLabel="Resolve1"
        onPress={() => {
          resolvers[1]?.({ city: "FRESH_FROM_1" });
        }}
      >
        <Text>Resolve1</Text>
      </View>
      <View
        accessibilityLabel="ResetStore"
        onPress={() => {
          store.reset();
        }}
      >
        <Text>ResetStore</Text>
      </View>
      <View
        accessibilityLabel="ResolvePreReset"
        onPress={() => {
          resolvers[2]?.({ city: "STALE_AFTER_RESET" });
        }}
      >
        <Text>ResolvePreReset</Text>
      </View>
      <IntelligentAnswer
        store={store}
        tools={tools}
        source='<Stat id="w" label="CityTemp" source="weather" args={{ city: state.city }} value={data ? data.city : "none"} />'
      />
    </View>
  );
}

function slotCityText(store: ReturnType<typeof createAnswerStore>): string {
  store.lifecycleVersion();
  const slot = store.getData("w") as { city?: unknown } | undefined;
  return String(slot?.city ?? "none");
}

mount(App);
