import { cleanup, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { LAB_COMPONENTS } from "./app/domain-components";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./app/image-hosts";
import {
  computeImageMetrics,
  summarizeLocalDiagnostics,
} from "./app/image-trace";
import { IMAGE_TRACE_REPLAY } from "./image-replay-fixture";

const ALLOWED = LAB_ALLOWED_IMAGE_HOSTS;
const METRICS = computeImageMetrics(IMAGE_TRACE_REPLAY, {
  allowedHosts: ALLOWED,
});

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const phase = signal("idle");
  const frames = signal(0);
  const codes = signal<string[]>([]);
  let timers: Array<ReturnType<typeof setTimeout>> = [];
  cleanup(() => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  });

  const startReplay = (): void => {
    if (phase() !== "idle") return;
    phase.set("playing");
    for (const entry of IMAGE_TRACE_REPLAY) {
      const type = entry.type;
      if (
        type === undefined ||
        type === "trace.diagnostics" ||
        type === "trace.header"
      ) {
        continue;
      }
      const delay =
        typeof entry.t === "number" && Number.isFinite(entry.t) && entry.t >= 0
          ? entry.t
          : 0;
      const { t: _t, ...frameFields } = entry;
      void _t;
      const timer = setTimeout(() => {
        store.ingest(frameFields);
        frames.update((value) => value + 1);
        if (frameFields.type === "answer.done") phase.set("done");
      }, delay);
      timers.push(timer);
    }
  };

  const metricsLine = `Replay metrics: patchBeforeDone=${String(
    METRICS.patchBeforeDone,
  )} leadMs=${METRICS.leadMs ?? -1} imageState=${METRICS.imageState} tagClosed=${String(
    METRICS.tagClosed,
  )} tPatch=${METRICS.tPatchMs ?? -1} tDone=${METRICS.tDoneMs ?? -1}`;

  return (
    <View class="flex-1 gap-2 p-3">
      <View class="w-full flex-row flex-wrap items-center gap-2">
        <View
          accessibilityLabel="Start replay"
          onPress={startReplay}
          class="min-h-11 flex-row items-center rounded-(--radius) border border-border bg-secondary px-3 py-2"
        >
          <Text class="text-sm text-secondary-foreground">Start replay</Text>
        </View>
        <Text class="text-xs text-muted-foreground">{`Phase: ${phase()} · Frames: ${frames()}`}</Text>
      </View>
      <Text accessibilityLabel="replay-metrics" class="text-xs text-muted-foreground">
        {metricsLine}
      </Text>
      <Text class="text-xs text-muted-foreground">
        {`Replay validation: ${summarizeLocalDiagnostics(
          store.diagnostics().map((d: Diagnostic) => d),
        ).codes.join(", ") || "none"}`}
      </Text>
      <Text class="text-xs text-muted-foreground">
        {`Diagnostic codes: ${codes().join(", ") || "none"}`}
      </Text>
      <IntelligentAnswer
        source={store.text}
        streaming={store.streaming()}
        store={store}
        components={LAB_COMPONENTS}
        allowedImageHosts={ALLOWED}
        serverManaged
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
    </View>
  );
}

mount(App);
