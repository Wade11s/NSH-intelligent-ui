/**
 * Harness: stream an answer with an Input in chunk 2 so tests can type into it
 * mid-stream and observe value/focus/caret survival through later chunks.
 */

import { cleanup, mount, signal, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { InputImpl, inputSpec, StatusStrip } from "./perf-fixtures";
import {
  startTimedReplay,
  timedChunks,
  type ReplayState,
} from "./perf-replay";

const PARTS = [
  "Contact form\n\n",
  '<Input id="name" bind="name" initial="" label="Name" placeholder="Type here" />\n\n',
  "Type while the answer is still streaming.\n\n",
  "Tail 1: later paragraph.\n\n",
  "Tail 2: later paragraph.\n\n",
  "Tail 3: later paragraph.\n\n",
  "Tail 4: later paragraph.\n\n",
  "Tail 5: later paragraph.\n\n",
  "Tail 6: later paragraph.\n\n",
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
          `name=${String(store.get("name") ?? "")}`,
          `focus=${String(store.get("focus.name") ?? false)}`,
          `sel=${String(store.get("sel.name") ?? "")}`,
          `mount.name=${String(store.get("mount.name") ?? 0)}`,
        ]}
      />
      <IntelligentAnswer
        source={() => replay().raw}
        streaming={replay().streaming}
        store={store}
        components={{ Input: { spec: inputSpec, impl: InputImpl } }}
      />
    </View>
  );
}

mount(App);
