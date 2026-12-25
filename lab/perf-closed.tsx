/**
 * Harness: completed leaf + container components before a streaming tail. The
 * store tracks their mount counts so tests can prove later deltas do not
 * remount closed blocks.
 */

import { cleanup, mount, signal, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import {
  PerfCardImpl,
  perfCardSpec,
  StatusStrip,
  TrackedBlockImpl,
  trackedBlockSpec,
} from "./perf-fixtures";
import {
  startTimedReplay,
  timedChunks,
  type ReplayState,
} from "./perf-replay";

const PARTS = [
  "Closed blocks\n\n",
  '<TrackedBlock id="closed" label="Closed" />\n\n',
  '<PerfCard id="card" title="Card">Inside card body.</PerfCard>\n\n',
  "Tail 1: new paragraph.\n\n",
  "Tail 2: new paragraph.\n\n",
  "Tail 3: new paragraph.\n\n",
  "Tail 4: new paragraph.\n\n",
  "Tail 5: new paragraph.\n\n",
  "Tail 6: new paragraph.\n\n",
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
          `mount.closed=${String(store.get("mount.closed") ?? 0)}`,
          `mount.card=${String(store.get("mount.card") ?? 0)}`,
        ]}
      />
      <IntelligentAnswer
        source={() => replay().raw}
        streaming={replay().streaming}
        store={store}
        components={{
          TrackedBlock: { spec: trackedBlockSpec, impl: TrackedBlockImpl },
          PerfCard: { spec: perfCardSpec, impl: PerfCardImpl },
        }}
      />
    </View>
  );
}

mount(App);
