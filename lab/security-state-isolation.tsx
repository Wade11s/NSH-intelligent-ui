/**
 * IU-041 state isolation + timer cleanup harness (L2 hardened test).
 *
 * Two sibling `<IntelligentAnswer>` instances use independent AnswerStores
 * with the same state key `x`; updating or disposing one must not affect the
 * other. A churn control creates/disposes 40 stores with scheduled timeouts
 * and cleanups, then verifies canceled timers never fire. An Input can be
 * unmounted mid-composition (manual clock) to exercise timer cleanup.
 */

import { cleanup, computed, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";

const SOURCE_A = `A value: {state.x ? state.x : "none"}

<Slider bind="x" initial={1} min={1} max={9} step={1} label="A slider" />

<Button label="A set 7" onPress={() => set('x', 7)} />

<Button label="A set 9" onPress={() => set('x', 9)} />`;

const SOURCE_B = `B value: {state.x ? state.x : "none"}

<Slider bind="x" initial={2} min={1} max={9} step={1} label="B slider" />

<Button label="B set 8" onPress={() => set('x', 8)} />

<Button label="B set 9" onPress={() => set('x', 9)} />`;

const INPUT_SOURCE = `<Input bind="composed" initial="" label="Composed" placeholder="Type here" />`;

export function App() {
  const storeA = createAnswerStore();
  const storeB = createAnswerStore();
  cleanup(() => {
    storeA.dispose();
    storeB.dispose();
  });
  const tick = signal(0);
  const churnState = signal("CHURN idle");
  const showInput = signal(true);
  const inputCodes = signal<string[]>([]);
  const codesA = signal<string[]>([]);
  const codesB = signal<string[]>([]);

  const status = computed(() => {
    tick();
    const a = storeA.get("x");
    const b = storeB.get("x");
    return `STATUS A=${a === undefined ? "none" : String(a)} B=${b === undefined ? "none" : String(b)} Adisposed=${storeA.isDisposed ? "yes" : "no"} Bdisposed=${storeB.isDisposed ? "yes" : "no"}`;
  });

  const churn = (): void => {
    let cleanups = 0;
    let fired = 0;
    for (let index = 0; index < 40; index += 1) {
      const store = createAnswerStore();
      store.registerCleanup(() => {
        cleanups += 1;
      });
      store.scheduleTimeout(() => {
        fired += 1;
      }, 25);
      store.dispose();
    }
    churnState.set(`CHURN created=40 cleanups=${cleanups} fired=${fired}`);
    setTimeout(() => {
      churnState.update((previous) => `${previous} laterFired=${fired}`);
    }, 80);
  };

  return (
    <View class="flex-1 gap-2 p-2">
      <Text class="text-xs text-muted-foreground">{status()}</Text>
      <View accessibilityLabel="DisposeA" onPress={() => {
        storeA.dispose();
        tick.update((value) => value + 1);
      }}>
        <Text>Dispose A</Text>
      </View>
      <View accessibilityLabel="DisposeB" onPress={() => {
        storeB.dispose();
        tick.update((value) => value + 1);
      }}>
        <Text>Dispose B</Text>
      </View>
      <View accessibilityLabel="Churn" onPress={churn}>
        <Text>Churn stores</Text>
      </View>
      <Text class="text-xs text-muted-foreground">{churnState()}</Text>

      <IntelligentAnswer
        source={SOURCE_A}
        store={storeA}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codesA.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text class="text-xs text-muted-foreground">{`A DIAG ${codesA().join(" ")}`}</Text>

      <IntelligentAnswer
        source={SOURCE_B}
        store={storeB}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codesB.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text class="text-xs text-muted-foreground">{`B DIAG ${codesB().join(" ")}`}</Text>

      <View accessibilityLabel="ToggleInput" onPress={() => showInput.update((value) => !value)}>
        <Text>Toggle input</Text>
      </View>
      <If when={showInput()}>
        <IntelligentAnswer
          source={INPUT_SOURCE}
          onDiagnostic={(diagnostic: Diagnostic) => {
            inputCodes.update((list) =>
              list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
            );
          }}
        />
      </If>
      <Text class="text-xs text-muted-foreground">{`INPUT DIAG ${inputCodes().join(" ")}`}</Text>
    </View>
  );
}

mount(App);
