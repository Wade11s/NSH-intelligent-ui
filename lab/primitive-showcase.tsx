import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { DiagStrip } from "./answer-fixtures";

const source = `<Box direction="column" gap="md" pad="md" surface="card" border width="full">
<Box direction="row" justify="between" align="center" gap="md">
<Text size="xl" weight="semibold">Weekly Overview</Text>
<Text size="sm" tone="muted">Updated just now</Text>
</Box>
<Text tone="muted">Composed only with the Box and Text primitives: tokenized layout, surfaces and typography.</Text>
<Box direction="row" justify="between" width="full">
<Box width="half" pad="sm" surface="muted" border gap="xs">
<Text size="sm" tone="muted">Revenue</Text>
<Text size="2xl" weight="bold">$12,480</Text>
<Text size="xs" tone="primary">+8.2% vs last week</Text>
</Box>
<Box width="half" pad="sm" surface="muted" border gap="xs">
<Text size="sm" tone="muted">Orders</Text>
<Text size="2xl" weight="bold">1,284</Text>
<Text size="xs" tone="destructive">-1.4% vs last week</Text>
</Box>
</Box>
<Box direction="row" justify="between" align="center" pad="sm" surface="primary">
<Text weight="semibold">Total: {2 + 3} items</Text>
<Text size="sm" mono>SUM-2025</Text>
</Box>
<Text align="center" tone="destructive" weight="medium">Review the flagged entries before exporting.</Text>
</Box>`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 bg-background">
      <IntelligentAnswer
        source={source}
        components={boxTextComponents}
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
