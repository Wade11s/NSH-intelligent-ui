import { mount, signal, Text, View, type Signal } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { BoundControlImpl, boundControlSpec } from "./answer-fixtures";
import { canvasProbeComponents } from "./canvas-fixtures";
import type { CanvasFrame } from "../src/ui/canvas";

const sharedLogic = `\`\`\`logic
function drawValue(w, h) {
  const v = state.value ? state.value : 0;
  clear("background");
  rect(0, 0, v, 20, { fill: "chart-1" });
  text(4, 14, "V" + v, { fill: "foreground" });
}
\`\`\``;

const sourceA = `${sharedLogic}

<BoundControl bind="value" initial={10} label="ControlA" />

<Canvas draw="drawValue" label="Value A" height={100} />
`;

const sourceB = `${sharedLogic}

<BoundControl bind="value" initial={70} label="ControlB" />

<Canvas draw="drawValue" label="Value B" height={100} />
`;

function extractTexts(frame: CanvasFrame): string {
  return frame.commands
    .filter((command) => command.op === "text")
    .map((command) => (command.op === "text" ? command.text : ""))
    .join("|");
}

export function App() {
  const aFrames = signal(0);
  const aTexts = signal("");
  const aCodes = signal<string[]>([]);
  const bFrames = signal(0);
  const bTexts = signal("");
  const bCodes = signal<string[]>([]);
  const collect = (box: Signal<string[]>, diagnostic: Diagnostic) => {
    box.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={sourceA}
        components={{
          BoundControl: { spec: boundControlSpec, impl: BoundControlImpl },
          ...canvasProbeComponents({
            onFrame: (frame) => {
              aFrames.update((value) => value + 1);
              aTexts.set(extractTexts(frame));
            },
          }),
        }}
        onDiagnostic={(diagnostic) => collect(aCodes, diagnostic)}
      />
      <IntelligentAnswer
        source={sourceB}
        components={{
          BoundControl: { spec: boundControlSpec, impl: BoundControlImpl },
          ...canvasProbeComponents({
            onFrame: (frame) => {
              bFrames.update((value) => value + 1);
              bTexts.set(extractTexts(frame));
            },
          }),
        }}
        onDiagnostic={(diagnostic) => collect(bCodes, diagnostic)}
      />
      <Text accessibilityLabel="debug-a">
        {`A:Frames=${aFrames()} Texts=${aTexts()} Codes=${aCodes().join(",")}`}
      </Text>
      <Text accessibilityLabel="debug-b">
        {`B:Frames=${bFrames()} Texts=${bTexts()} Codes=${bCodes().join(",")}`}
      </Text>
    </View>
  );
}

mount(App);
