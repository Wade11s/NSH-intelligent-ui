/**
 * Harness: stream a bagel-scaling answer in 10 timed chunks. The Slider tag
 * completes in chunk 2, so after 3/10 chunks (30%) the slider is mounted and
 * interactive while 7 later chunks are still pending.
 */

import { cleanup, mount, signal, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { StatusStrip, SliderImpl, sliderSpec } from "./perf-fixtures";
import {
  startTimedReplay,
  timedChunks,
  type ReplayState,
} from "./perf-replay";

const PARTS = [
  "Bagel recipe scaling\n\n",
  '<Slider id="bagels" bind="bagels" min={3} max={12} initial={3} label="Bagels" />\n\n',
  "Drag the slider while the answer is still streaming.\n\n",
  "Tail 1: flour, water, yeast and salt.\n\n",
  "Tail 2: mix the dough and rest it.\n\n",
  "Tail 3: shape the bagels and boil them.\n\n",
  "Tail 4: bake until golden.\n\n",
  "Tail 5: cool and serve.\n\n",
  "Tail 6: notes on proofing.\n\n",
  "Tail 7: end of the answer.",
];

const CHUNKS = timedChunks(PARTS, 1000);

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());

  const replay = signal<ReplayState>({
    raw: "",
    chunkIndex: 0,
    totalChunks: CHUNKS.length,
    streaming: true,
    done: false,
  });
  const stop = startTimedReplay(CHUNKS, (state) => replay.set(state));
  cleanup(stop);

  return (
    <View class="flex-1 gap-2 p-2">
      <StatusStrip
        lines={() => [
          `status streaming=${String(replay().streaming)} chunk=${replay().chunkIndex}/${replay().totalChunks} done=${String(replay().done)}`,
          `bagels=${String(store.get("bagels") ?? "")}`,
          `mount.bagels=${String(store.get("mount.bagels") ?? 0)}`,
        ]}
      />
      <IntelligentAnswer
        source={() => replay().raw}
        streaming={replay().streaming}
        store={store}
        components={{ Slider: { spec: sliderSpec, impl: SliderImpl } }}
      />
    </View>
  );
}

mount(App);
