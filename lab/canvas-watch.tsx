import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { ActionButtonImpl, actionButtonSpec } from "./answer-fixtures";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const source = `\`\`\`logic
function drawWatch(w, h) {
  const strap = state.strap ? state.strap : 22;
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 8 });
  const cx = w / 2;
  const cy = h / 2;
  rect(cx - 16, cy - 66, 32, 20, { fill: "chart-2", radius: 4 });
  rect(cx - 16, cy + 46, 32, 20, { fill: "chart-2", radius: 4 });
  circle(cx, cy, 44, { fill: "muted", stroke: "foreground", strokeWidth: 2 });
  circle(cx, cy, 36, { fill: "background", stroke: "border", strokeWidth: 1 });
  line(cx, cy, cx, cy - 26, { stroke: "foreground", strokeWidth: 2 });
  line(cx, cy, cx + 18, cy + 6, { stroke: "primary", strokeWidth: 3 });
  circle(cx, cy, 3, { fill: "destructive" });
  text(12, 18, "Case 42mm", { fill: "foreground", size: "sm", weight: "semibold" });
  text(12, h - 12, "Strap " + strap + "mm", { fill: "muted-foreground", size: "xs" });
  line(12, 28, 12 + (strap - 16) * 6, 28, { stroke: "chart-1", strokeWidth: 2, dash: [4, 2] });
}
function bumpStrap() {
  state.strap = (state.strap ? state.strap : 22) + 2;
}
\`\`\`

{'Strap: ' + (state.strap ? state.strap : 22)}

<Canvas draw="drawWatch" label="Watch dimensions" height={220} />

<ActionButton label="StrapUp" onPress={bumpStrap()} />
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
