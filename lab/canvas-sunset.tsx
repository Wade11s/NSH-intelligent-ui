import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { ActionButtonImpl, actionButtonSpec } from "./answer-fixtures";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const source = `\`\`\`logic
function drawSunset(w, h) {
  const t = state.time ? state.time : 40;
  const horizon = h * 0.62;
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  rect(8, 8, w - 16, horizon - 8, { fill: "chart-2", radius: 6 });
  rect(8, 8, w - 16, (horizon - 8) * 0.35, { fill: "chart-1", radius: 6 });
  const sunX = 20 + (w - 40) * (t / 100);
  const sunY = horizon - 10 - 40 * (1 - t / 100);
  circle(sunX, sunY, 22, { fill: "chart-4", stroke: "chart-3", strokeWidth: 2 });
  rect(8, horizon, w - 16, h - horizon - 8, { fill: "chart-5", radius: 6 });
  line(8, horizon, w - 8, horizon, { stroke: "foreground", strokeWidth: 2 });
  line(sunX - 18, horizon + 12, sunX + 18, horizon + 12, { stroke: "chart-3", strokeWidth: 2, dash: [4, 3] });
  line(sunX - 12, horizon + 24, sunX + 12, horizon + 24, { stroke: "chart-3", strokeWidth: 2, dash: [4, 3] });
  text(12, 22, "Sunset", { fill: "foreground", size: "sm", weight: "semibold" });
  text(12, h - 10, "Time " + t + "%", { fill: "muted-foreground", size: "xs" });
}
function advance() {
  state.time = ((state.time ? state.time : 40) + 15) % 100;
}
\`\`\`

{'Time: ' + (state.time ? state.time : 40)}

<Canvas draw="drawSunset" label="Sunset simulator" height={220} />

<ActionButton label="Later" onPress={advance()} />
`;

export function App() {
  const codes = signal<string[]>([]);
  const frames = signal(0);
  const lastOps = signal(0);
  const lastOk = signal("yes");
  const lastTexts = signal("");
  const mounts = signal(0);
  const onFrame = (frame: CanvasFrame) => {
    frames.update((value) => value + 1);
    lastOps.set(frame.commands.length);
    lastOk.set(frame.ok ? "yes" : "no");
    lastTexts.set(
      frame.commands
        .filter((command) => command.op === "text")
        .map((command) => (command.op === "text" ? command.text : ""))
        .join("|"),
    );
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          ActionButton: { spec: actionButtonSpec, impl: ActionButtonImpl },
          ...canvasProbeComponents({
            onFrame,
            onSurfaceMount: () => mounts.update((value) => value + 1),
          }),
        }}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <View accessibilityLabel="canvas-debug">
        <Text class="text-xs text-muted-foreground">
          {`Frames=${frames()} Ops=${lastOps()} Ok=${lastOk()} Texts=${lastTexts()} Mounts=${mounts()} Codes=${codes().join(",")}`}
        </Text>
      </View>
    </View>
  );
}

mount(App);
