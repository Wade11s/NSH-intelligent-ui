/**
 * Real-trace scenario replay demos and example-snippet runner.
 */

import { cleanup, signal, type Component } from "nsh";
import { AnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { SCENARIO_SHORT_PROMPTS } from "../shared/catalog";
import { REPLAY_TRACES, type ReplayFrame } from "../shared/replay-traces";
import { DemoFrame } from "./chrome";
import { CUSTOM_HOST_COMPONENTS } from "./custom-components";
import { LOCAL_TOOLS, SHOWCASE_IMAGE_HOSTS } from "./local-tools";

export type ReplayStep =
  | { kind: "delta"; text: string }
  | { kind: "patch"; key: string; data: unknown }
  | { kind: "done"; finishReason: string };

/** Splits trace deltas into small Unicode-safe chunks while preserving patch order. */
export function buildReplaySteps(
  frames: readonly ReplayFrame[],
  targetSteps = 180,
): ReplayStep[] {
  const totalChars = frames.reduce(
    (sum, f) => sum + (f.type === "answer.delta" ? (f.text?.length ?? 0) : 0),
    0,
  );
  const chunkSize = Math.max(10, Math.ceil(totalChars / Math.max(1, targetSteps)));
  const steps: ReplayStep[] = [];
  for (const frame of frames) {
    if (frame.type === "answer.delta" && frame.text !== undefined) {
      let buf = "";
      for (const ch of frame.text) {
        buf += ch;
        if (buf.length >= chunkSize) {
          steps.push({ kind: "delta", text: buf });
          buf = "";
        }
      }
      if (buf.length > 0) steps.push({ kind: "delta", text: buf });
    } else if (frame.type === "answer.patch" && frame.key !== undefined) {
      steps.push({ kind: "patch", key: frame.key, data: frame.data });
    } else if (frame.type === "answer.done") {
      steps.push({ kind: "done", finishReason: frame.finishReason ?? "stop" });
    }
  }
  if (!steps.some((s) => s.kind === "done")) {
    steps.push({ kind: "done", finishReason: "stop" });
  }
  return steps;
}

export function makeTraceReplayDemo(traceKey: string): Component {
  const trace = REPLAY_TRACES[traceKey];

  function TraceSession(props: {
    instant: () => boolean;
    speed: () => number;
    onProgress: (count: number, total: number, finished: boolean) => void;
  }) {
    const store = new AnswerStore();
    const steps = buildReplaySteps(trace?.frames ?? []);
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const applyStep = (step: ReplayStep) => {
      if (step.kind === "delta") {
        store.ingest({ type: "answer.delta", text: step.text });
      } else if (step.kind === "patch") {
        store.ingest({ type: "answer.patch", key: step.key, data: step.data });
      } else {
        store.ingest({ type: "answer.done", finishReason: step.finishReason });
      }
    };

    const finishAll = () => {
      if (timer !== undefined) clearTimeout(timer);
      let pendingDelta = "";
      while (index < steps.length) {
        const next = steps[index];
        if (next.kind === "delta") {
          pendingDelta += next.text;
        } else if (next.kind === "patch") {
          if (pendingDelta.length > 0) {
            store.ingest({ type: "answer.delta", text: pendingDelta });
            pendingDelta = "";
          }
          store.ingest({ type: "answer.patch", key: next.key, data: next.data });
        } else {
          store.ingest({ type: "answer.done", finishReason: next.finishReason });
        }
        index += 1;
      }
      if (pendingDelta.length > 0) store.ingest({ type: "answer.delta", text: pendingDelta });
      props.onProgress(steps.length, steps.length, true);
    };

    const tick = () => {
      if (disposed) return;
      if (props.instant()) {
        finishAll();
        return;
      }
      if (index >= steps.length) {
        props.onProgress(index, steps.length, true);
        return;
      }
      const current = steps[index];
      applyStep(current);
      index += 1;
      props.onProgress(index, steps.length, index >= steps.length);
      const baseMs = current.kind === "patch" ? 90 : current.kind === "done" ? 10 : 26;
      timer = setTimeout(tick, Math.round(baseMs / Math.max(1, props.speed())));
    };

    timer = setTimeout(tick, 120);
    cleanup(() => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      store.dispose();
    });

    return (
      <IntelligentAnswer
        source={store.text}
        streaming={store.streaming()}
        store={store}
        tools={LOCAL_TOOLS}
        components={CUSTOM_HOST_COMPONENTS}
        allowedImageHosts={SHOWCASE_IMAGE_HOSTS}
        class="w-full"
      />
    );
  }

  return function TraceReplayDemo() {
    const runId = signal(0);
    const speed = signal(1);
    const instant = signal(false);
    const done = signal(false);
    const progress = signal(0);
    const total = signal(1);

    return (
      <DemoFrame
        title={trace?.traceKey ?? traceKey}
        subtitle="Real model trace · replayed through AnswerStore"
        statusLabel={() =>
          done() ? "Done" : `${Math.min(100, Math.round((progress() / Math.max(1, total())) * 100))}%`
        }
        statusPrimary={() => done()}
        speedLabel={() => `${speed()}×`}
        onCycleSpeed={() => speed.set(speed() === 1 ? 2 : speed() === 2 ? 4 : 1)}
        instant={instant()}
        onToggleInstant={() => instant.set(!instant())}
        onReplay={() => {
          instant.set(false);
          done.set(false);
          runId.set(runId() + 1);
        }}
        promptText={SCENARIO_SHORT_PROMPTS[traceKey] ?? trace?.prompt}
        modelLabel={trace?.model}
      >
        <Each of={[{ run: runId() }]} key={(item: { run: number }) => item.run}>
          {() => (
            <TraceSession
              instant={() => instant()}
              speed={() => speed()}
              onProgress={(i, t, finished) => {
                progress.set(i);
                total.set(t);
                done.set(finished);
              }}
            />
          )}
        </Each>
      </DemoFrame>
    );
  };
}

/** Renders one specific Examples code snippet inside the live player. */
export function makeExampleSnippetDemo(title: string, code: string): Component {
  return function ExampleSnippetDemo() {
    const runId = signal(0);
    return (
      <DemoFrame
        title={`Example · ${title}`}
        subtitle="Exact snippet from the Examples card"
        bannerText="Use the toolbar's demo selector (or pick another page) to return to the full demo."
        onReplay={() => runId.set(runId() + 1)}
      >
        <Each of={[{ run: runId() }]} key={(item: { run: number }) => item.run}>
          {() => (
            <IntelligentAnswer
              source={code}
              tools={LOCAL_TOOLS}
              components={CUSTOM_HOST_COMPONENTS}
              allowedImageHosts={SHOWCASE_IMAGE_HOSTS}
              class="w-full"
            />
          )}
        </Each>
      </DemoFrame>
    );
  };
}
