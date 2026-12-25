import { mount, signal, Text, View, type Signal } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const disabledSource = `\`\`\`logic
function drawShared(w, h) {
  clear("background");
  rect(0, 0, 999, 20, { fill: "chart-1" });
  text(4, 12, "SHOULD_NOT_DRAW", { fill: "foreground" });
}
\`\`\`

<Canvas draw="drawShared" label="Disabled isolation" height={100} />
`;

const enabledSource = `\`\`\`logic
function drawShared(w, h) {
  clear("background");
  rect(0, 0, 42, 20, { fill: "chart-2" });
  text(4, 12, "B42", { fill: "foreground" });
}
\`\`\`

<Canvas draw="drawShared" label="Enabled isolation" height={100} />
`;

interface DebugState {
  frames: number;
  ops: number;
  ok: boolean;
  texts: string;
  mounts: number;
  codes: string;
}

function makeDebug(signalBox: {
  frames: Signal<number>;
  ops: Signal<number>;
  ok: Signal<string>;
  texts: Signal<string>;
  mounts: Signal<number>;
  codes: Signal<string[]>;
}) {
  return (frame: CanvasFrame) => {
    signalBox.frames.update((value) => value + 1);
    signalBox.ops.set(frame.commands.length);
    signalBox.ok.set(frame.ok ? "yes" : "no");
    signalBox.texts.set(
      frame.commands
        .filter((command) => command.op === "text")
        .map((command) => (command.op === "text" ? command.text : ""))
        .join("|"),
    );
  };
}

export function App() {
  const aFrames = signal(0);
  const aOps = signal(0);
  const aOk = signal("yes");
  const aTexts = signal("");
  const aMounts = signal(0);
  const aCodes = signal<string[]>([]);
  const bFrames = signal(0);
  const bOps = signal(0);
  const bOk = signal("yes");
  const bTexts = signal("");
  const bMounts = signal(0);
  const bCodes = signal<string[]>([]);
  const aOnFrame = makeDebug({
    frames: aFrames,
    ops: aOps,
    ok: aOk,
    texts: aTexts,
    mounts: aMounts,
    codes: aCodes,
  });
  const bOnFrame = makeDebug({
    frames: bFrames,
    ops: bOps,
    ok: bOk,
    texts: bTexts,
    mounts: bMounts,
    codes: bCodes,
  });
  const collect = (box: Signal<string[]>, diagnostic: Diagnostic) => {
    box.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={disabledSource}
        allowLogic={false}
        components={canvasProbeComponents({
          onFrame: aOnFrame,
          onSurfaceMount: () => aMounts.update((value) => value + 1),
        })}
        onDiagnostic={(diagnostic) => collect(aCodes, diagnostic)}
      />
      <IntelligentAnswer
        source={enabledSource}
        allowLogic={true}
        components={canvasProbeComponents({
          onFrame: bOnFrame,
          onSurfaceMount: () => bMounts.update((value) => value + 1),
        })}
        onDiagnostic={(diagnostic) => collect(bCodes, diagnostic)}
      />
      <Text accessibilityLabel="debug-a">
        {`A:Frames=${aFrames()} Ops=${aOps()} Ok=${aOk()} Texts=${aTexts()} Mounts=${aMounts()} Codes=${aCodes().join(",")}`}
      </Text>
      <Text accessibilityLabel="debug-b">
        {`B:Frames=${bFrames()} Ops=${bOps()} Ok=${bOk()} Texts=${bTexts()} Mounts=${bMounts()} Codes=${bCodes().join(",")}`}
      </Text>
    </View>
  );
}

mount(App);
