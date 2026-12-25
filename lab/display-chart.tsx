import { cleanup, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { DiagStrip } from "./input-shared";

const source = `# Charts

<Chart id="lineChart" type="line" title="Line Chart" xLabel="Month" yLabel="Value" data={[{ month: "Jan", value: 10 }, { month: "Feb", value: 20 }, { month: "Mar", value: 15 }]} />

<Chart id="barChart" type="bar" title="Bar Chart" data={[5, 10, 7]} xLabel="Index" yLabel="Count" />

<Chart id="areaChart" type="area" title="Area Chart" data={{ series: [1, 2, 3, 4] }} />

<Chart id="pieChart" type="pie" title="Pie Chart" data={[{ label: "A", value: 3 }, { label: "B", value: 5 }, { label: "C", value: 2 }, { label: "D", value: 0 }]} />

<Chart id="scatterChart" type="scatter" title="Scatter Chart" data={[{ x: 1, y: 2 }, { x: 2, y: 4 }, { x: 3, y: 3 }]} />

<Chart id="seriesChart" type="line" title="Series Chart" data={{ series: [{ name: "Alpha", data: [2, 4, 6] }, { name: "Beta", data: [1, 3, 5] }] }} />

<Chart id="liveChart" type="line" title="Live Chart" source="weather" />

<Chart id="pureChart" source="pace" type="line" title="Pure Chart" />

<Chart id="emptyChart" type="bar" title="Empty Chart" data={[]} emptyText="Nothing here" />

<Chart id="invalidChart" type="bar" title="Invalid Chart" data={{ foo: "bar" }} />

<Chart id="tallChart" type="bar" title="Tall Chart" data={[1, 2]} height={2000} />

<Chart id="shortChart" type="line" title="Short Chart" data={[1, 2]} height={10} />

\`\`\`chart
{"type":"bar","title":"Fence Sales","data":[1,2,3],"xLabel":"Q","yLabel":"Rev"}
\`\`\`

\`\`\`chart
{not json}
\`\`\`
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <View accessibilityLabel="Patch live chart" onPress={() => store.patch("liveChart", [3, 6, 9])}>
        <Text>Patch live chart</Text>
      </View>
      <View accessibilityLabel="Error live chart" onPress={() => store.patchError("liveChart", "chart failed")}>
        <Text>Error live chart</Text>
      </View>
      <View accessibilityLabel="Patch pure chart" onPress={() => store.patch("pureChart", [2, 4, 6])}>
        <Text>Patch pure chart</Text>
      </View>
      <IntelligentAnswer
        source={source}
        store={store}
        components={displayComponents}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
