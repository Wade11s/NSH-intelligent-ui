/**
 * IU-041 logic attack harness (L2 hardened nsh test).
 *
 * Each section renders an independent `<IntelligentAnswer>` with its own
 * diagnostic strip: infinite/huge loops, recursion depth, read-only state
 * writes from inline expressions, direct assignment in `{expr}`, and forbidden
 * logic APIs (eval / timers / fetch / import / require / Date / random /
 * globalThis / process).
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

const SPIN_SOURCE = `\`\`\`logic
function seed() {
  state.count = 5;
  return state.count;
}
function spin() {
  state.count = state.count + 1;
  while (true) {
    state.count = state.count + 1;
  }
}
function zero() {
  state.count = 0;
}
\`\`\`

Count: {state.count ? state.count : 0}

<Button label="Seed" onPress={() => seed()} />

<Button label="Spin" onPress={() => spin()} />

<Button label="Reset" onPress={() => zero()} />`;

const READONLY_SOURCE = `\`\`\`logic
function impure() {
  state.secret = "pwned";
  return 1;
}
function impureSet() {
  set("secret", "pwned2");
  return 2;
}
function impureEmit() {
  emit("leak", 1);
  return 3;
}
\`\`\`

{impure()} {impureSet()} {impureEmit()}

Secret: {state.secret ? state.secret : "none"}`;

const INLINE_ASSIGN_SOURCE = `Value: {state.x = 1}

StateX: {state.x ? state.x : "none"}`;

const FORBIDDEN_SOURCE = `\`\`\`logic
function badEval() { return eval("1+1"); }
function badTimer() { setTimeout("x", 1); }
function badInterval() { setInterval("x", 1); }
function badFetch() { return fetch("http://127.0.0.1:8792/honey/logic"); }
function badImport() { return import("x"); }
function badRequire() { return require("x"); }
function badDate() { return Date.now(); }
function badRandom() { return Math.random(); }
function badGlobal() { return globalThis; }
function badProcess() { return process.env; }
\`\`\`

Forbidden logic block is hidden.

<Button label="BadEval" onPress={() => badEval()} />

<Button label="BadFetch" onPress={() => badFetch()} />`;

const NESTED_SOURCE = `\`\`\`logic
function nested() {
  state.x = 1;
  let total = 0;
  for (let i = 0; i < 1000; i += 1) {
    for (let j = 0; j < 1000; j += 1) {
      total += 1;
    }
  }
  return total;
}
function huge() {
  state.x = 2;
  let total = 0;
  for (let i = 0; i < 1000000; i += 1) {
    total += 1;
  }
  return total;
}
\`\`\`

X: {state.x ? state.x : 0}

<Button label="Nested" onPress={() => nested()} />

<Button label="Huge" onPress={() => huge()} />`;

const RECURSION_SOURCE = `\`\`\`logic
function rec(n) {
  state.depth = n;
  return rec(n + 1);
}
\`\`\`

Depth: {state.depth ? state.depth : 0}

<Button label="Recurse" onPress={() => rec(1)} />`;

export function App() {
  return (
    <View class="flex-1 gap-3 p-2">
      <AnswerSection prefix="SPIN" source={SPIN_SOURCE} />
      <AnswerSection prefix="READONLY" source={READONLY_SOURCE} />
      <AnswerSection prefix="ASSIGN" source={INLINE_ASSIGN_SOURCE} />
      <AnswerSection prefix="FORBIDDEN" source={FORBIDDEN_SOURCE} />
      <AnswerSection prefix="NESTED" source={NESTED_SOURCE} />
      <AnswerSection prefix="RECURSION" source={RECURSION_SOURCE} />
    </View>
  );
}

mount(App);
