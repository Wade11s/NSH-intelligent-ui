import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# More charts

<Chart type="pie" title="Share" height={140} data={[{ label: "A", value: 3 }, { label: "B", value: 5 }, { label: "C", value: 2 }]} />

<Chart type="area" title="Trend" height={140} data={{ series: [1, 2, 3, 4] }} />

<Chart type="scatter" title="Points" height={140} data={[{ x: 1, y: 2 }, { x: 2, y: 4 }, { x: 3, y: 3 }]} />
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
