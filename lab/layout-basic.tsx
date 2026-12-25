import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { layoutComponents } from "../src/ui/specs-layout";
import { inputComponents } from "../src/ui/specs-inputs";
import { ActionButtonImpl, actionButtonSpec, DiagStrip } from "./answer-fixtures";

const source = `<Row id="row-cols" columns={2} gap={16}>
<Card id="card-left" title="Left Card" subtitle="Column one">
Left body text.
</Card>

<Card id="card-right" title="Right Card" subtitle="Column two">
Right body text.
</Card>
</Row>

<Row id="row-cols3" columns={3} gap={12}>
<Card id="col3-a" title="A">Alpha</Card>

<Card id="col3-b" title="B">Beta</Card>

<Card id="col3-c" title="C">Gamma</Card>
</Row>

<Row id="row-grid4" columns={2} gap={16}>
<Card id="g4-a" title="Grid A">A1</Card>

<Card id="g4-b" title="Grid B">B1</Card>

<Card id="g4-c" title="Grid C">C1</Card>

<Card id="g4-d" title="Grid D">D1</Card>
</Row>

<Box id="narrow-box" width="half">
<Row id="row-narrow" columns={2} gap={12}>
<Card id="narrow-a" title="Narrow A">NA</Card>

<Card id="narrow-b" title="Narrow B">NB</Card>
</Row>
</Box>

<Row id="row-gap" columns={2} gap={32}>
<Card id="gap-a" title="Gap A">One</Card>

<Card id="gap-b" title="Gap B">Two</Card>
</Row>

<Row id="row-flex" gap={8}>
<Text id="flex-a">Flex A</Text>
<Text id="flex-b">Flex B</Text>
<Text id="flex-c">Flex C</Text>
</Row>

<Row id="row-align" gap={8} align="center">
<Text id="align-tall" size="2xl">Tall</Text>
<Text id="align-short">Short</Text>
</Row>

<Row id="row-wrap" gap={8} wrap>
<Box id="wrap-a" width="two-thirds"><Text>Wrap A</Text></Box>
<Box id="wrap-b" width="two-thirds"><Text>Wrap B</Text></Box>
</Row>

<Row id="row-invalid" columns="two" gap={-5}>
<Text id="inv-a">Inv A</Text>
<Text id="inv-b">Inv B</Text>
</Row>

<Row id="row-columns-one" columns={1} gap={0}>
<Text id="one-a">One A</Text>
<Text id="one-b">One B</Text>
</Row>

<Row id="row-zero">Zero content</Row>

<Row></Row>

<Card id="card-default" title="Default Card" subtitle="Default subtitle">
Default body **bold** and {2 + 3}.
</Card>

<Card id="card-muted" title="Muted Card" subtitle="Muted subtitle" tone="muted">
Muted body.
</Card>

<Card id="card-primary" title="Primary Card" subtitle="Primary subtitle" tone="primary">
Primary body.
</Card>

<Card id="card-destructive" title="Destructive Card" subtitle="Destructive subtitle" tone="destructive">
Destructive body.
</Card>

<Card id="card-controls" title="Controls Card" subtitle="Nested runtime">
<Box id="inner-box" direction="row" gap="sm">
<Text id="inner-a">Inner A</Text>
<Text id="inner-b">Inner B</Text>
</Box>

<Button label="Bump" tone="primary" onPress={() => set('clicks', (state.clicks ? state.clicks : 0) + 1)} />

<Text id="clicks-text">Pressed: {state.clicks ? state.clicks : 0}</Text>

<ActionButton label="Custom" onPress={() => set('custom', (state.custom ? state.custom : 0) + 1)} />

<Text id="custom-text">Custom: {state.custom ? state.custom : 0}</Text>
</Card>

<Card id="card-primary-nested" title="Primary Nested" tone="primary">
<Text id="primary-nested-text">Nested primary text</Text>
</Card>

<Card id="card-empty"></Card>

<Card id="card-title-only" title="Title only" />

<Card id="card-bad" title={42} subtitle={true} tone="loud" class="bg-destructive" bogus="x">
<Text>Still here</Text>
</Card>`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-4 bg-background p-4">
      <IntelligentAnswer
        source={source}
        components={{
          ...boxTextComponents,
          ...layoutComponents,
          ...inputComponents,
          ActionButton: { spec: actionButtonSpec, impl: ActionButtonImpl },
        }}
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
