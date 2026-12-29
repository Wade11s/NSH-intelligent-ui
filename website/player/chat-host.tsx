/**
 * Chat-interface showcase host — mirrors lab/app/chat-screen.tsx and
 * lab/app/message-row.tsx inside the NSH Web player:
 * - Right-aligned primary user bubbles; card assistant rows with AnswerStore.
 * - `<IntelligentAnswer source={store.text} streaming={store.streaming()} store={store} />`.
 * - Real `reasoning.delta` ingested into `store.reasoning()` (never in answer text),
 *   collapsible Reasoning panel.
 * - Stop (`store.finish("abort")`), per-turn Retry (fresh store, earlier turns keep
 *   their interactive widget state), `<List initialScrollAtEnd>` auto-scroll.
 * - AnswerStores and playback timers are owned by `ChatHost` controllers (not by
 *   List row views) so row virtualization/recycling never resets an answer.
 */

import { cleanup, host, signal, List, Text, View, type Component, type JSX } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { AnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";
import { SCENARIO_SHORT_PROMPTS } from "../shared/catalog";
import { REPLAY_TRACES } from "../shared/replay-traces";
import { ChromeButton } from "./chrome";
import { CUSTOM_HOST_COMPONENTS } from "./custom-components";
import { buildReplaySteps, type ReplayStep } from "./demos-scenarios";
import { planLocalReply } from "../shared/chat-planner";
import { LOCAL_TOOLS, SHOWCASE_IMAGE_HOSTS } from "./local-tools";

export interface ChatSeed {
  traceKey?: string;
  customSource?: string;
  customReasoning?: string;
}

export interface ChatTurn {
  id: string;
  userText: string;
  traceKey?: string;
  customSource?: string;
  customReasoning?: string;
  sourceLabel: string;
}

type ChatStep = ReplayStep | { kind: "reasoning"; text: string };

interface TurnController {
  readonly turn: ChatTurn;
  readonly version: () => number;
  getStore: () => AnswerStore;
  stop: () => void;
  retry: () => void;
  dispose: () => void;
}

function seedToTurn(id: string, userText: string, seed: ChatSeed): ChatTurn {
  if (seed.traceKey !== undefined) {
    const trace = REPLAY_TRACES[seed.traceKey];
    return {
      id,
      userText,
      traceKey: seed.traceKey,
      customReasoning: trace?.reasoning,
      sourceLabel: trace ? trace.model : "trace",
    };
  }
  return {
    id,
    userText,
    customSource: seed.customSource ?? "<Text>Empty demo</Text>",
    customReasoning: seed.customReasoning ?? "",
    sourceLabel: "offline planner",
  };
}

function buildTurnSteps(turn: ChatTurn): ChatStep[] {
  const steps: ChatStep[] = [];
  const reasoningText = turn.traceKey !== undefined
    ? (REPLAY_TRACES[turn.traceKey]?.reasoning ?? "")
    : (turn.customReasoning ?? "");
  if (reasoningText.length > 0) {
    const chunkSize = Math.max(20, Math.ceil(reasoningText.length / 40));
    for (let i = 0; i < reasoningText.length; i += chunkSize) {
      steps.push({ kind: "reasoning", text: reasoningText.slice(i, i + chunkSize) });
    }
  }
  if (turn.traceKey !== undefined && REPLAY_TRACES[turn.traceKey]) {
    steps.push(...buildReplaySteps(REPLAY_TRACES[turn.traceKey].frames, 150));
  } else {
    const text = turn.customSource ?? "";
    const chunkSize = Math.max(12, Math.ceil(text.length / 90));
    for (let i = 0; i < text.length; i += chunkSize) {
      steps.push({ kind: "delta", text: text.slice(i, i + chunkSize) });
    }
    steps.push({ kind: "done", finishReason: "stop" });
  }
  return steps;
}

function createTurnController(turn: ChatTurn): TurnController {
  let store = new AnswerStore();
  let steps = buildTurnSteps(turn);
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  const version = signal(0);

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const applyStep = (step: ChatStep) => {
    if (step.kind === "reasoning") {
      store.ingest({ type: "reasoning.delta", text: step.text });
    } else if (step.kind === "delta") {
      store.ingest({ type: "answer.delta", text: step.text });
    } else if (step.kind === "patch") {
      store.ingest({ type: "answer.patch", key: step.key, data: step.data });
    } else {
      store.ingest({ type: "answer.done", finishReason: step.finishReason });
    }
  };

  const tick = () => {
    if (!alive) return;
    if (store.finishReason() !== undefined) return;
    if (index >= steps.length) return;
    applyStep(steps[index]);
    index += 1;
    if (index >= steps.length) return;
    const current = steps[index];
    const baseMs =
      current.kind === "reasoning" ? 12 : current.kind === "patch" ? 70 : current.kind === "done" ? 10 : 18;
    timer = setTimeout(tick, baseMs);
  };

  const start = () => {
    clearTimer();
    timer = setTimeout(tick, 160);
  };

  start();

  return {
    turn,
    version,
    getStore: () => store,
    stop: () => {
      clearTimer();
      if (!store.finishReason()) store.finish("abort");
    },
    retry: () => {
      if (!alive) return;
      clearTimer();
      store.dispose();
      store = new AnswerStore();
      index = 0;
      steps = buildTurnSteps(turn);
      version.set(version() + 1);
      start();
    },
    dispose: () => {
      if (!alive) return;
      alive = false;
      clearTimer();
      store.dispose();
    },
  };
}

function ReasoningPanel(props: {
  expanded: () => boolean;
  reasoning: () => string;
  onToggle: () => void;
}): JSX.Element {
  return (
    <View class="w-full">
      {props.reasoning().length > 0 ? (
        <View class="w-full gap-1">
          <View class="w-full flex-row flex-wrap items-center gap-2">
            <ChromeButton
              label={props.expanded() ? "Hide reasoning" : "Reasoning"}
              tone="ghost"
              selected={props.expanded()}
              accessibilityLabel="Toggle reasoning"
              onPress={props.onToggle}
            />
            <Text class="text-xs text-muted-foreground">
              {`${props.reasoning().length} chars (not part of the answer)`}
            </Text>
          </View>
          {props.expanded() ? (
            <View class="w-full rounded-(--radius) border border-border bg-muted p-2">
              <Text class="text-xs text-muted-foreground">{props.reasoning()}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Pure view bound to a controller-owned AnswerStore (survives List row recycling). */
function AssistantBoundRow(props: {
  turn: ChatTurn;
  controller: TurnController;
}): JSX.Element {
  const store = props.controller.getStore();
  const reasoningOpen = signal(false);
  const statusLabel = (): string => {
    if (store.streaming()) return "Streaming…";
    if (store.error() !== undefined) return "Error";
    const reason = store.finishReason();
    if (reason === "abort") return "Aborted";
    if (reason === "error") return "Error";
    if (reason === "length") return "Truncated";
    return "Done";
  };

  return (
    <View class="w-full gap-2 rounded-(--radius) border border-border bg-card p-3 shadow-sm">
      <View class="w-full flex-row flex-wrap items-center justify-between gap-2">
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-sm font-medium text-card-foreground">Assistant</Text>
          <Text class="text-xs text-muted-foreground">{statusLabel()}</Text>
        </View>
        <View class="flex-row items-center gap-1.5">
          {store.streaming() ? (
            <ChromeButton
              label="Stop"
              tone="secondary"
              accessibilityLabel={`Stop ${props.turn.id}`}
              onPress={props.controller.stop}
            />
          ) : (
            <ChromeButton
              label="Retry"
              tone="ghost"
              accessibilityLabel={`Retry ${props.turn.id}`}
              onPress={props.controller.retry}
            />
          )}
        </View>
      </View>

      <Text class="text-xs text-muted-foreground">{props.turn.sourceLabel}</Text>

      <ReasoningPanel
        expanded={() => reasoningOpen()}
        reasoning={store.reasoning}
        onToggle={() => reasoningOpen.set(!reasoningOpen())}
      />

      <View class="w-full">
        <IntelligentAnswer
          source={store.text}
          streaming={store.streaming()}
          store={store}
          tools={LOCAL_TOOLS}
          components={CUSTOM_HOST_COMPONENTS}
          allowedImageHosts={SHOWCASE_IMAGE_HOSTS}
          class="w-full"
        />
      </View>
    </View>
  );
}

function AssistantTurnCard(props: { turn: ChatTurn; controller: TurnController }): JSX.Element {
  return (
    <Each of={[{ v: props.controller.version() }]} key={(item: { v: number }) => item.v}>
      {() => <AssistantBoundRow turn={props.turn} controller={props.controller} />}
    </Each>
  );
}

function TurnView(props: { turn: () => ChatTurn; controller: TurnController }): JSX.Element {
  return (
    <View class="w-full gap-2 pb-1">
      <View class="w-full flex-row justify-end">
        <View class="rounded-(--radius) bg-primary px-3.5 py-2.5 shadow-sm" style={{ maxWidth: "85%" }}>
          <Text class="text-sm text-primary-foreground">{props.turn().userText}</Text>
        </View>
      </View>
      <AssistantTurnCard turn={props.turn()} controller={props.controller} />
    </View>
  );
}

const QUICK_CHIPS: ReadonlyArray<{ label: string; prompt: string; traceKey: string }> = [
  { label: "Weather", prompt: SCENARIO_SHORT_PROMPTS["weather-compare"], traceKey: "weather-compare" },
  { label: "Recipe", prompt: SCENARIO_SHORT_PROMPTS["bagel-scaling"], traceKey: "bagel-scaling" },
  { label: "Quiz form", prompt: SCENARIO_SHORT_PROMPTS["quiz-form"], traceKey: "quiz-form" },
  { label: "Sunset", prompt: SCENARIO_SHORT_PROMPTS["custom-primitive"], traceKey: "custom-primitive" },
];

export interface ChatHostProps {
  initialSeeds: Array<{ userText: string; seed: ChatSeed }>;
  subtitle?: string;
  listenForExternalPrompts?: boolean;
}

export function ChatHost(props: ChatHostProps): ReturnType<Component> {
  const initialTurns = props.initialSeeds.map((item, i) => seedToTurn(`t-init-${i}`, item.userText, item.seed));
  const turns = signal<ChatTurn[]>(initialTurns);
  const controllers = new Map<string, TurnController>();
  const draft = signal("");
  let nextId = initialTurns.length + 1;

  const controllerFor = (turn: ChatTurn): TurnController => {
    const existing = controllers.get(turn.id);
    if (existing) return existing;
    const created = createTurnController(turn);
    controllers.set(turn.id, created);
    return created;
  };

  const disposeAll = () => {
    for (const controller of controllers.values()) controller.dispose();
    controllers.clear();
  };

  cleanup(disposeAll);

  const appendTurn = (userText: string, seed: ChatSeed) => {
    const clean = userText.trim();
    if (clean.length === 0) return;
    const turn = seedToTurn(`t-${nextId}`, clean, seed);
    nextId += 1;
    turns.set([...turns(), turn]);
  };

  const sendText = (text: string) => {
    const clean = text.trim();
    if (clean.length === 0) return;
    appendTurn(clean, planLocalReply(clean));
  };

  if (props.listenForExternalPrompts !== false) {
    host.on<string>("iui-chat-send", (prompt) => {
      if (typeof prompt === "string") sendText(prompt);
    });
  }

  const sendDraft = () => {
    const value = draft().trim();
    if (value.length === 0) return;
    draft.set("");
    sendText(value);
  };

  const emptyState = (
    <View class="w-full items-center justify-center gap-3 p-8">
      <View class="size-10 items-center justify-center rounded-full bg-muted">
        <Text class="text-sm font-semibold text-muted-foreground">IU</Text>
      </View>
      <View class="items-center gap-1">
        <Text class="text-base font-semibold text-foreground">Start a conversation</Text>
        <Text class="text-xs text-muted-foreground">
          Pick a prompt below or type your own — answers render live IUI widgets inside chat bubbles.
        </Text>
      </View>
      <View class="flex-row flex-wrap items-center justify-center gap-2">
        <Each of={[...QUICK_CHIPS]} key={(chip) => chip.label}>
          {(chip) => (
            <ChromeButton
              label={chip().label}
              tone="secondary"
              accessibilityLabel={`Empty state ${chip().label}`}
              onPress={() => appendTurn(chip().prompt, { traceKey: chip().traceKey })}
            />
          )}
        </Each>
      </View>
    </View>
  );

  return (
    <View class="w-full flex-1 bg-background">
      <View class="w-full flex-row items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
        <View class="flex-row items-center gap-2">
          <View class="size-7 items-center justify-center rounded-(--radius) bg-primary">
            <Text class="text-xs font-bold text-primary-foreground">IU</Text>
          </View>
          <View class="gap-0.5">
            <Text class="text-sm font-semibold text-card-foreground">Intelligent UI Chat</Text>
            <Text class="text-xs text-muted-foreground">
              {props.subtitle ?? "iui/1 · AnswerStore per turn · Offline trace replay"}
            </Text>
          </View>
        </View>
        <ChromeButton
          label="New chat"
          tone="ghost"
          accessibilityLabel="Start a new chat"
          onPress={() => {
            disposeAll();
            turns.set([]);
          }}
        />
      </View>

      <List
        each={turns()}
        keyExtractor={(turn: ChatTurn) => turn.id}
        estimatedItemSize={220}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80 }}
        class="w-full flex-1"
        contentClass="w-full gap-3 p-3"
        empty={emptyState}
      >
        {(turn: () => ChatTurn) => (
          <Each of={[{ id: turn().id }]} key={(item: { id: string }) => item.id}>
            {() => {
              const snapshot = turn();
              return <TurnView turn={() => snapshot} controller={controllerFor(snapshot)} />;
            }}
          </Each>
        )}
      </List>

      <View class="w-full gap-2 border-t border-border bg-card px-3 py-2.5">
        <View class="w-full flex-row flex-wrap gap-1.5">
          <Each of={[...QUICK_CHIPS]} key={(chip) => chip.label}>
            {(chip) => (
              <ChromeButton
                label={chip().label}
                tone="secondary"
                accessibilityLabel={`Quick prompt ${chip().label}`}
                onPress={() => appendTurn(chip().prompt, { traceKey: chip().traceKey })}
              />
            )}
          </Each>
        </View>
        <View class="w-full flex-row items-center gap-2">
          <View class="flex-1">
            <BaseInput
              role="textbox"
              class="min-h-9 w-full rounded-(--radius) border border-input bg-background px-3 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
              accessibilityLabel="Chat message input"
              value={draft()}
              placeholder="Ask for weather, a form, an image, a chart…"
              multiline={false}
              submitBehavior="blurAndSubmit"
              onChange={(event) => draft.set(event.value)}
              onSubmit={sendDraft}
            />
          </View>
          <ChromeButton label="Send" tone="primary" accessibilityLabel="Send message" onPress={sendDraft} />
        </View>
      </View>
    </View>
  );
}
