/**
 * Extract compact, replayable frame sequences from `tests/traces/scenario-*.jsonl`
 * into pure TS data shared by the showcase player and tests.
 *
 * Only public answer frames are kept (answer.delta, answer.patch, answer.done);
 * reasoning text, trace diagnostics and timing internals are omitted.
 *
 * Usage:
 *   bun website/scripts/generate-replay-traces.ts
 *   bun website/scripts/generate-replay-traces.ts --check
 */

import fs from "node:fs";
import path from "node:path";

export interface ReplayFrame {
  type: "answer.delta" | "answer.patch" | "answer.done";
  text?: string;
  key?: string;
  data?: unknown;
  finishReason?: string;
}

export interface ReplayTrace {
  traceKey: string;
  prompt: string;
  model: string;
  reasoning: string;
  frames: ReplayFrame[];
}

export const SCENARIO_TRACE_FILES: ReadonlyArray<readonly [string, string]> = [
  ["weather-compare", "scenario-1-weather-compare.jsonl"],
  ["bagel-scaling", "scenario-2-bagel-scaling.jsonl"],
  ["pace-5k", "scenario-3-pace-5k.jsonl"],
  ["draft-diff", "scenario-4-draft-diff.jsonl"],
  ["quiz-form", "scenario-5a-quiz-form.jsonl"],
  ["chit-chat", "scenario-5b-chit-chat.jsonl"],
  ["image-search", "scenario-6-image-search.jsonl"],
  ["custom-primitive", "scenario-7-custom-primitive.jsonl"],
];

export function extractReplayTraces(repoRoot: string): Record<string, ReplayTrace> {
  const out: Record<string, ReplayTrace> = {};
  for (const [traceKey, file] of SCENARIO_TRACE_FILES) {
    const raw = fs.readFileSync(path.join(repoRoot, "tests/traces", file), "utf8");
    const lines = raw.split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l));
    const header = lines.find((l) => l.type === "trace.header");
    if (!header) throw new Error(`Missing trace.header in ${file}`);
    const frames: ReplayFrame[] = [];
    for (const entry of lines) {
      if (entry.type === "answer.delta" && typeof entry.text === "string") {
        frames.push({ type: "answer.delta", text: entry.text });
      } else if (entry.type === "answer.patch" && typeof entry.key === "string") {
        if (entry.data !== undefined) {
          frames.push({ type: "answer.patch", key: entry.key, data: entry.data });
        } else if (typeof entry.error === "string") {
          frames.push({ type: "answer.patch", key: entry.key, data: { error: entry.error } });
        }
      } else if (entry.type === "answer.done") {
        frames.push({
          type: "answer.done",
          finishReason: typeof entry.finishReason === "string" ? entry.finishReason : "stop",
        });
      }
    }
    if (!frames.some((f) => f.type === "answer.done")) {
      frames.push({ type: "answer.done", finishReason: "stop" });
    }
    const reasoning = lines
      .filter((l) => l.type === "reasoning.delta" && typeof l.text === "string")
      .map((l) => String(l.text))
      .join("");
    out[traceKey] = {
      traceKey,
      prompt: typeof header.prompt === "string" ? header.prompt : "",
      model: typeof header.model === "string" ? header.model : "unknown",
      reasoning,
      frames,
    };
  }
  return out;
}

export function renderReplayModule(traces: Record<string, ReplayTrace>): string {
  return `/**
 * GENERATED FILE — do not edit by hand.
 * Source: tests/traces/scenario-*.jsonl
 * Regenerate: bun website/scripts/generate-replay-traces.ts
 */

export interface ReplayFrame {
  type: "answer.delta" | "answer.patch" | "answer.done";
  text?: string;
  key?: string;
  data?: unknown;
  finishReason?: string;
}

export interface ReplayTrace {
  traceKey: string;
  prompt: string;
  model: string;
  reasoning: string;
  frames: ReplayFrame[];
}

export const REPLAY_TRACES: Record<string, ReplayTrace> = ${JSON.stringify(traces, null, 2)};
`;
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "../..");
  const target = path.join(root, "website/shared/replay-traces.ts");
  const content = renderReplayModule(extractReplayTraces(root));
  if (process.argv.includes("--check")) {
    const existing = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
    if (existing !== content) {
      console.error("replay-traces.ts is stale; run bun website/scripts/generate-replay-traces.ts");
      process.exit(1);
    }
    console.log("replay-traces.ts is up to date");
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    console.log(`Wrote ${path.relative(root, target)}`);
  }
}
