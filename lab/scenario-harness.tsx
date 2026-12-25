/**
 * Shared replay harness for the IU-034 scenario verification tests.
 *
 * Replays a curated trace from `lab/scenario-traces-data.ts` into a real
 * `AnswerStore` on the NSH manual clock (same pattern as `lab/image-replay.tsx`),
 * and exposes phase/frame/patch/state/canvas debug lines for L2 assertions and
 * screenshot capture.
 */

import { cleanup, signal, Text, View, type JSX } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
  type Frame,
} from "nsh-intelligent-ui";
import { LAB_COMPONENTS } from "./app/domain-components";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./app/image-hosts";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";
import { SCENARIO_TRACE_DATA } from "./scenario-traces-data";
import { firstCompleteTag } from "../scripts/scenario-tag-scan";

export interface ScenarioReplayProps {
  traceId: string;
  canvasProbe?: boolean;
  startLabel?: string;
}

function fmt(value: unknown): string {
  return value === undefined || value === null || value === "" ? "-" : String(value);
}

export function ScenarioReplay(props: ScenarioReplayProps): JSX.Element {
  const trace = SCENARIO_TRACE_DATA[props.traceId];
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const phase = signal("idle");
  const frames = signal(0);
  const patches = signal<string[]>([]);
  const doneT = signal<number | null>(null);
  const codes = signal<string[]>([]);
  const canvasFrames = signal(0);
  const canvasOps = signal(0);
  const canvasOk = signal(true);
  const canvasTexts = signal("");
  const canvasMounts = signal(0);
  let timers: Array<ReturnType<typeof setTimeout>> = [];
  cleanup(() => {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
  });

  const onCanvasFrame = (frame: CanvasFrame): void => {
    canvasFrames.update((value) => value + 1);
    canvasOps.set(frame.commands.length);
    canvasOk.set(frame.ok);
    canvasTexts.set(
      frame.commands
        .filter((command) => command.op === "text")
        .map((command) => (command.op === "text" ? command.text : ""))
        .join("|"),
    );
  };

  const components = props.canvasProbe === true
    ? {
        ...canvasProbeComponents({
          onFrame: onCanvasFrame,
          onSurfaceMount: () => canvasMounts.update((value) => value + 1),
        }),
        ...LAB_COMPONENTS,
      }
    : LAB_COMPONENTS;

  const startReplay = (): void => {
    if (phase() !== "idle") return;
    phase.set("playing");
    const entries = trace?.entries ?? [];
    for (const entry of entries) {
      const type = entry.type;
      if (type === "trace.diagnostics" || type === "trace.header") continue;
      const delay =
        typeof entry.t === "number" && Number.isFinite(entry.t) && entry.t >= 0
          ? entry.t
          : 0;
      const { t, ...frameFields } = entry;
      const timer = setTimeout(() => {
        store.ingest(frameFields as unknown as Frame);
        frames.update((value) => value + 1);
        if (frameFields.type === "answer.patch") {
          const rawKey = (frameFields as Record<string, unknown>).key;
          const key = typeof rawKey === "string" ? rawKey : "";
          patches.update((list) => [...list, key]);
        }
        if (frameFields.type === "answer.done") {
          phase.set("done");
          doneT.set(typeof t === "number" ? t : null);
        }
      }, delay);
      timers.push(timer);
    }
  };

  const startLabel = props.startLabel ?? "Start replay";

  return (
    <View class="flex-1 gap-2 p-3">
      <View class="w-full flex-row flex-wrap items-center gap-2">
        <View
          accessibilityLabel={startLabel}
          onPress={startReplay}
          class="min-h-11 flex-row items-center rounded-(--radius) border border-border bg-secondary px-3 py-2"
        >
          <Text class="text-sm text-secondary-foreground">{startLabel}</Text>
        </View>
        <Text accessibilityLabel="scenario-status" class="text-xs text-muted-foreground">
          {`Phase: ${phase()} · Frames: ${frames()} · Patches: ${patches().join(",") || "none"} · Done: ${doneT() ?? "-"} · Codes: ${codes().join(",") || "none"}`}
        </Text>
      </View>
      <Text accessibilityLabel="scenario-state" class="text-xs text-muted-foreground">
        {`State: bagels=${fmt(store.get("bagels"))} submitted=${fmt(store.get("submitted"))} time=${fmt(store.get("time"))} topic=${fmt(store.get("topic"))} name=${fmt(store.get("name"))} agree=${fmt(store.get("agree"))}`}
      </Text>
      {props.canvasProbe === true ? (
        <Text accessibilityLabel="canvas-debug" class="text-xs text-muted-foreground">
          {`Canvas: frames=${canvasFrames()} ops=${canvasOps()} ok=${canvasOk() ? "yes" : "no"} texts=${canvasTexts()} mounts=${canvasMounts()}`}
        </Text>
      ) : null}
      <IntelligentAnswer
        source={store.text}
        streaming={store.streaming()}
        store={store}
        components={components}
        allowedImageHosts={LAB_ALLOWED_IMAGE_HOSTS}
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

export function traceEntriesFor(traceId: string): readonly { t: number; type: string; [key: string]: unknown }[] {
  return SCENARIO_TRACE_DATA[traceId]?.entries ?? [];
}

export function traceTextFor(traceId: string): string {
  let text = "";
  for (const entry of traceEntriesFor(traceId)) {
    if (entry.type === "answer.delta" && typeof entry.text === "string") {
      text += entry.text;
    }
  }
  return text;
}

export function traceMetricsFor(traceId: string): {
  ttftMs: number | null;
  firstTagMs: number | null;
  patches: Array<{ key: string; tMs: number; kind: "data" | "error" }>;
  doneMs: number | null;
  leadMs: number | null;
  patchBeforeDone: boolean;
} {
  const entries = traceEntriesFor(traceId);
  let ttftMs: number | null = null;
  let firstTagMs: number | null = null;
  let doneMs: number | null = null;
  const patches: Array<{ key: string; tMs: number; kind: "data" | "error" }> = [];
  let text = "";
  for (const entry of entries) {
    if (entry.type === "answer.delta") {
      if (ttftMs === null) ttftMs = entry.t;
      if (firstTagMs === null && typeof entry.text === "string") {
        text += entry.text;
        if (firstCompleteTag(text) !== null) firstTagMs = entry.t;
      }
    } else if (entry.type === "answer.patch") {
      patches.push({
        key: typeof entry.key === "string" ? entry.key : "",
        tMs: entry.t,
        kind: entry.error !== undefined ? "error" : "data",
      });
    } else if (entry.type === "answer.done") {
      doneMs = entry.t;
    }
  }
  const lastPatch = patches.length > 0 ? Math.max(...patches.map((p) => p.tMs)) : null;
  return {
    ttftMs,
    firstTagMs,
    patches,
    doneMs,
    leadMs: doneMs !== null && lastPatch !== null ? doneMs - lastPatch : null,
    patchBeforeDone:
      patches.length > 0 && doneMs !== null && patches.every((p) => p.tMs < doneMs),
  };
}
