import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";

const source = `# Weekly Overview

<Stat id="showcaseTemp" label="Temperature" value={64} unit="°F" delta={-2.4} hint="Compared with yesterday" />

<Progress id="showcaseProgress" label="Goal progress" value={7} max={10} showValue />

<Chart id="showcaseChart" type="bar" title="Sales" xLabel="Quarter" yLabel="Revenue" data={[{ label: "Q1", value: 12 }, { label: "Q2", value: 18 }, { label: "Q3", value: 9 }]} />

<Chart id="showcasePie" type="pie" title="Share" data={[{ label: "A", value: 3 }, { label: "B", value: 5 }, { label: "C", value: 2 }]} />

<Diff id="showcaseDiff" before="Draft one" after="Draft two" mode="unified" />

<Image id="showcaseImg" alt="Allowed loopback" src="http://127.0.0.1:8080/pic.png" aspect={16 / 9} />
`;

export function App() {
  return (
    <View class="flex-1 gap-2 p-2">
      <IntelligentAnswer
        source={source}
        components={displayComponents}
        allowedImageHosts={["cdn.example.com"]}
      />
    </View>
  );
}

mount(App);
