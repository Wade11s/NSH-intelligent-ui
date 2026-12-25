/**
 * Harness: stream the ~4 KB benchmark answer in deterministic timed chunks.
 * A single minimal status line (chunk/streaming/done) is rendered above the
 * answer so the test can observe completion even though the tail is offscreen.
 */

import { cleanup, mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import {
  SliderImpl,
  sliderSpec,
  TrackedBlockImpl,
  trackedBlockSpec,
} from "./perf-fixtures";
import {
  startTimedReplay,
  timedChunksFromText,
  type ReplayState,
} from "./perf-replay";
import {
  BENCH_ANSWER,
  BENCH_CHUNK_COUNT,
  BENCH_DELAY_MS,
} from "./perf-bench-answer";

const CHUNKS = timedChunksFromText(BENCH_ANSWER, {
  chunkCount: BENCH_CHUNK_COUNT,
  delayMs: BENCH_DELAY_MS,
});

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
    <View class="flex-1 gap-1 p-2">
      <View accessibilityLabel="status">
        <Text class="text-xs text-muted-foreground">
          {`bench chunk=${replay().chunkIndex}/${replay().totalChunks} streaming=${String(replay().streaming)} done=${String(replay().done)}`}
        </Text>
      </View>
      <IntelligentAnswer
        source={() => replay().raw}
        streaming={replay().streaming}
        store={store}
        components={{
          Slider: { spec: sliderSpec, impl: SliderImpl },
          TrackedBlock: { spec: trackedBlockSpec, impl: TrackedBlockImpl },
        }}
      />
    </View>
  );
}

mount(App);
