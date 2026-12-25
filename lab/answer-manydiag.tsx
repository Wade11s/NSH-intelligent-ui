import { mount, signal, Text, View } from "nsh";
import {
  defineComponentSpec,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";

const manySpec = defineComponentSpec({
  name: "ManyProps",
  summary: "Host component with many props for diagnostics stress",
  props: {
    p1: { type: "number" },
    p2: { type: "number" },
    p3: { type: "number" },
    p4: { type: "number" },
    p5: { type: "number" },
    p6: { type: "number" },
    p7: { type: "number" },
    p8: { type: "number" },
    p9: { type: "number" },
    p10: { type: "number" },
    p11: { type: "number" },
    p12: { type: "number" },
  },
  children: "none",
});

function ManyPropsImpl() {
  return (
    <View class="p-1">
      <Text>Many node</Text>
    </View>
  );
}

const attrs = [
  "p1",
  "p2",
  "p3",
  "p4",
  "p5",
  "p6",
  "p7",
  "p8",
  "p9",
  "p10",
  "p11",
  "p12",
]
  .map((name) => `${name}={1 / 0}`)
  .join(" ");

const lines: string[] = [];
for (let i = 0; i < 10; i += 1) {
  lines.push(`<ManyProps ${attrs} />`);
}
const source = lines.join("\n\n");

export function App() {
  const count = signal(0);
  const last = signal("");
  const onDiagnostic = (diagnostic: Diagnostic) => {
    count.update((value) => value + 1);
    last.set(diagnostic.code);
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{ ManyProps: { spec: manySpec, impl: ManyPropsImpl } }}
        onDiagnostic={onDiagnostic}
      />
      <Text>{`Count: ${count()}`}</Text>
      <Text>{`Last: ${last()}`}</Text>
    </View>
  );
}

mount(App);
