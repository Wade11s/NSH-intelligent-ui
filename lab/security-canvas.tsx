/**
 * IU-041 Canvas attack harness (L2 hardened nsh test).
 *
 * Raw hex/rgb colors, 501-op overflow, 600-iteration loop, unknown draw
 * function, missing required label, read-only state write inside a draw
 * function, and unknown helper calls. Every failure must show the labeled
 * placeholder with the expected diagnostic and leave state untouched.
 */

import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

function AnswerSection(props: { prefix: string; source: string }) {
  const codes = signal<string[]>([]);
  return (
    <View class="gap-1">
      <IntelligentAnswer
        source={props.source}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text class="text-xs text-muted-foreground">
        {`${props.prefix} DIAG ${codes().join(" ")}`}
      </Text>
    </View>
  );
}

const RAW_HEX_SOURCE = `\`\`\`logic
function drawRaw(w, h) {
  rect(0, 0, 40, 40, { fill: "#ff0000" });
}
\`\`\`

<Canvas draw="drawRaw" label="Raw hex diagram" height={120} />`;

const RAW_RGB_SOURCE = `\`\`\`logic
function drawRgb(w, h) {
  clear("rgb(255, 0, 0)");
}
\`\`\`

<Canvas draw="drawRgb" label="Raw rgb diagram" height={120} />`;

const OPS_501_LINES = Array.from({ length: 501 }, () => '  clear("card");');
const OPS_501_SOURCE = [
  "```logic",
  "function drawMany(w, h) {",
  ...OPS_501_LINES,
  "}",
  "```",
  "",
  '<Canvas draw="drawMany" label="Too many shapes" height={140} />',
].join("\n");

const LOOP_600_SOURCE = `\`\`\`logic
function drawLoop(w, h) {
  let i = 0;
  while (i < 600) {
    rect(i, 0, 1, 1, { fill: "primary" });
    i += 1;
  }
}
\`\`\`

<Canvas draw="drawLoop" label="Loop 600 diagram" height={140} />`;

const UNKNOWN_DRAW_SOURCE = `<Canvas draw="missingFn" label="Unknown draw" height={140} />`;

const MISSING_LABEL_SOURCE = `\`\`\`logic
function drawOk(w, h) {
  rect(0, 0, 10, 10, { fill: "primary" });
}
\`\`\`

<Canvas draw="drawOk" />`;

const READONLY_DRAW_SOURCE = `\`\`\`logic
function drawWrite(w, h) {
  state.secret = "changed";
  rect(0, 0, 20, 20, { fill: "primary" });
}
\`\`\`

Secret: {state.secret ? state.secret : "none"}

<Canvas draw="drawWrite" label="Read only diagram" height={120} />`;

const UNKNOWN_HELPER_SOURCE = `\`\`\`logic
function drawHelper(w, h) {
  laterFn();
  rect(0, 0, 1, 1, { fill: "primary" });
}
\`\`\`

<Canvas draw="drawHelper" label="Unknown helper" height={120} />`;

export function App() {
  return (
    <View class="flex-1 gap-3 p-2">
      <AnswerSection prefix="RAWHEX" source={RAW_HEX_SOURCE} />
      <AnswerSection prefix="RAWRGB" source={RAW_RGB_SOURCE} />
      <AnswerSection prefix="OPS501" source={OPS_501_SOURCE} />
      <AnswerSection prefix="LOOP600" source={LOOP_600_SOURCE} />
      <AnswerSection prefix="UNKNOWN" source={UNKNOWN_DRAW_SOURCE} />
      <AnswerSection prefix="MISSINGLABEL" source={MISSING_LABEL_SOURCE} />
      <AnswerSection prefix="READONLYDRAW" source={READONLY_DRAW_SOURCE} />
      <AnswerSection prefix="UNKNOWNHELPER" source={UNKNOWN_HELPER_SOURCE} />
    </View>
  );
}

mount(App);
