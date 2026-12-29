/**
 * Pure offline prompt planner for the chat showcase (no `nsh` imports, so Bun
 * tests can exercise routing and verify all generated IUI with `checkAnswer`).
 */

import { REPLAY_TRACES } from "./replay-traces";

export interface PlannedReply {
  traceKey?: string;
  customSource?: string;
  customReasoning: string;
  sourceLabel: string;
}

/** Strip markup metacharacters from user text before interpolating into IUI strings. */
export function sanitizePromptForIui(text: string): string {
  return text
    .replace(/[<>]/g, "")
    .replace(/[{}`]/g, "")
    .trim()
    .slice(0, 140);
}

const CUSTOM_CONTROLS_SOURCE = `Here's a small settings panel bound to live answer state.

<Card title="Panel controls" subtitle="Slider, switch and derived progress">
  <Slider bind="level" initial={40} min={0} max={100} label="Intensity" />
  <Switch bind="enabled" initial={true} label="Enabled" />
  <Progress label="Effective intensity" value={state.enabled === false ? 0 : (state.level ? state.level : 40)} max={100} />
</Card>
<Text size="sm" tone="muted">{state.enabled === false ? "Paused" : "Active"} · intensity {state.enabled === false ? 0 : (state.level ? state.level : 40)}%</Text>`;

/** Deterministic offline prompt planner: routes intent to recorded traces or small templates. */
export function planLocalReply(rawPrompt: string): PlannedReply {
  const prompt = rawPrompt.toLowerCase();
  const traceByIntent: Array<[RegExp, string]> = [
    [/image|picture|photo|eiffel|paris/, "image-search"],
    [/weather|seattle|portland|forecast|temperature/, "weather-compare"],
    [/bagel|flour|recipe|bread|dough|ingredient/, "bagel-scaling"],
    [/pace|5k|run|running|trend|line chart/, "pace-5k"],
    [/diff|draft|before.*after|edit text/, "draft-diff"],
    [/quiz|form|survey|questionnaire/, "quiz-form"],
    [/sunset|canvas|draw|drawing|primitive|simulator/, "custom-primitive"],
    [/^(hi|hello|hey)\b|chit.?chat|just chat/, "chit-chat"],
  ];
  for (const [pattern, traceKey] of traceByIntent) {
    if (pattern.test(prompt)) {
      const trace = REPLAY_TRACES[traceKey];
      return {
        traceKey,
        customReasoning: trace?.reasoning ?? "",
        sourceLabel: trace?.model ?? "recorded trace",
      };
    }
  }
  if (/slider|switch|toggle|progress|setting|control/.test(prompt)) {
    return {
      customSource: CUSTOM_CONTROLS_SOURCE,
      customReasoning: "Matched control keywords in the offline planner; emitted a bound Slider + Switch + Progress snippet.",
      sourceLabel: "offline planner",
    };
  }
  const clean = sanitizePromptForIui(rawPrompt) || "your request";
  const source = `Here is a small interactive plan for **"${clean}"**, composed offline without calling a model.

<Card title="Plan breakdown" subtitle="Rendered from deterministic offline IUI">
  <Text size="sm">Pick a priority and press the button — state stays live inside this chat bubble.</Text>
  <Select bind="planPriority" initial="balanced" label="Priority" options={[{ value: "speed", label: "Speed first" }, { value: "balanced", label: "Balanced" }, { value: "quality", label: "Quality first" }]} />
  <Slider bind="planItems" initial={3} min={1} max={10} label="Items" />
  <Button label="Confirm plan" tone="primary" onPress={() => set("planConfirmed", true)} />
</Card>
<Text tone="primary">{state.planConfirmed ? "Plan confirmed · priority " + (state.planPriority ? state.planPriority : "balanced") + " · items " + (state.planItems ? state.planItems : 3) : "Awaiting confirmation — try changing the controls first."}</Text>`;
  return {
    customSource: source,
    customReasoning:
      "Offline showcase planner: no recorded trace matched the keywords, so it emitted a template IUI card with sanitized prompt text. For real model answers, run `nsh run lab` against the local gateway.",
    sourceLabel: "offline planner",
  };
}
