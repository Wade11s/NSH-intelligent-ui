import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const source = `\`\`\`logic
function drawHidden(w, h) {
  rect(0, 0, 40, 40, { fill: "primary" });
  text(4, 12, "SHOULD_NOT_DRAW", { fill: "foreground" });
}
\`\`\`

<Canvas draw="drawHidden" label="Disabled diagram" height={120} />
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
        allowLogic={false}
        components={canvasProbeComponents({
          onFrame,
          onSurfaceMount: () => mounts.update((value) => value + 1),
        })}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text accessibilityLabel="canvas-debug">
        {`Frames=${frames()} Ops=${lastOps()} Ok=${lastOk()} Texts=${lastTexts()} Mounts=${mounts()} Codes=${codes().join(",")}`}
      </Text>
    </View>
  );
}

mount(App);
