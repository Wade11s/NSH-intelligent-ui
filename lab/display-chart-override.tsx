import { mount, Text, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { chartSpec, displayComponents } from "../src/ui/specs-display";

function OverrideChart(props: Record<string, any>) {
  const raw = typeof props.data === "function" ? props.data() : props.data;
  const count = Array.isArray(raw) ? raw.length : 0;
  return (
    <View testID="override-chart" class="rounded-(--radius) border border-border bg-card p-3">
      <Text>{`Override ${String(props.type ?? "")} ${String(props.title ?? "")} ${count}`}</Text>
    </View>
  );
}

const source = `<Chart id="direct" type="bar" title="Direct" data={[1, 2]} />

\`\`\`chart
{"type":"bar","title":"Direct","data":[1,2]}
\`\`\`
`;

export function App() {
  return (
    <View class="flex-1 gap-2 p-2">
      <IntelligentAnswer
        source={source}
        components={{
          ...displayComponents,
          Chart: { spec: chartSpec, impl: OverrideChart },
        }}
      />
    </View>
  );
}

mount(App);
