/**
 * Scenario 7 (custom primitive) transactional budget harness: a logic block
 * with the sunset draw/advance functions plus an infinite-loop action that
 * writes state before the loop. Pressing it must record E_LOGIC_BUDGET, roll
 * back the state write, and keep the rest of the app responsive.
 */

import { cleanup, mount, signal, Text, View } from "nsh";
import { createAnswerStore, IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const source = `A sunset simulator with a budget guard.

\`\`\`logic
function drawSunset(w, h) {
  const t = state.time ? state.time : 40;
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });
  rect(0, 0, w, h * 0.6, { fill: "chart-2" });
  circle(w * (0.2 + 0.6 * (t / 100)), h * 0.55, 18, { fill: "chart-1" });
  line(0, h * 0.75, w, h * 0.75, { stroke: "foreground", strokeWidth: 2 });
  text(12, 20, "Time " + t, { fill: "foreground", size: "sm" });
}
function advanceSunset() {
  state.time = ((state.time ? state.time : 40) + 15) % 100;
}
function runaway() {
  state.blocked = true;
  let i = 0;
  while (true) {
    i += 1;
  }
  return i;
}
\`\`\`

<Box surface="card" border pad="md" gap="sm">
<Text size="lg" weight="semibold">Time: {state.time ? state.time : 40} / 100</Text>
<Canvas draw="drawSunset" label="Sunset simulator" height={220} />
<Button label="Advance time" tone="primary" onPress={() => advanceSunset()} />
<Button label="Trigger budget loop" tone="destructive" onPress={() => runaway()} />
<Text>{state.blocked ? "State write escaped" : "No state write committed"}</Text>
</Box>
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  const canvasFrames = signal(0);
  const canvasOps = signal(0);
  const canvasTexts = signal("");
  const canvasMounts = signal(0);
  const onFrame = (frame: CanvasFrame): void => {
    canvasFrames.update((value) => value + 1);
    canvasOps.set(frame.commands.length);
    canvasTexts.set(
      frame.commands
        .filter((command) => command.op === "text")
        .map((command) => (command.op === "text" ? command.text : ""))
        .join("|"),
    );
  };
  const components = {
    ...canvasProbeComponents({
      onFrame,
      onSurfaceMount: () => canvasMounts.update((value) => value + 1),
    }),
  };
  return (
    <View class="flex-1 gap-2 p-2">
      <Text accessibilityLabel="canvas-debug" class="text-xs text-muted-foreground">
        {`Canvas: frames=${canvasFrames()} ops=${canvasOps()} texts=${canvasTexts()} mounts=${canvasMounts()} Codes: ${codes().join(",") || "none"}`}
      </Text>
      <Text accessibilityLabel="budget-state" class="text-xs text-muted-foreground">
        {`State: blocked=${String(store.get("blocked") ?? "-")} time=${String(store.get("time") ?? "-")}`}
      </Text>
      <IntelligentAnswer
        source={source}
        store={store}
        components={components}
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
