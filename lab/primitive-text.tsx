import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { ActionButtonImpl, actionButtonSpec, DiagStrip } from "./answer-fixtures";

const source = `<Text id="base-text">Base text</Text>

<Text id="expr-text">Total: {state.count ? state.count : 0}</Text>

<Text id="md-text">Hello **bold** and \`code\`</Text>

<Text id="xs-text" size="xs">Size xs</Text>

<Text id="sm-text" size="sm">Size sm</Text>

<Text id="base-size" size="base">Size base</Text>

<Text id="lg-text" size="lg">Size lg</Text>

<Text id="xl-text" size="xl">Size xl</Text>

<Text id="xxl-text" size="2xl">Size 2xl</Text>

<Text id="muted-text" tone="muted">Tone muted</Text>

<Text id="primary-text" tone="primary">Tone primary</Text>

<Text id="destructive-text" tone="destructive">Tone destructive</Text>

<Text id="weight-text" weight="semibold">Weight semibold</Text>

<Text id="mono-text" mono>Mono text</Text>

<Box id="center-box" width="full">
<Text id="center-text" align="center">Center text</Text>
</Box>

<Text id="muted-expr" tone="muted">Muted total: {2 + 3}</Text>

<Text id="plain-muted" tone="muted">Plain muted</Text>

<Box id="muted-box" surface="muted" pad="md">
<Text id="primary-expr" tone="primary">Primary total: {2 + 3}</Text>
</Box>

<Box id="primary-single" surface="primary" pad="md">
<Text id="single-primary">Single paragraph.</Text>
</Box>

<Box id="primary-multi" surface="primary" pad="md">
<Text id="multi-primary" size="lg" weight="semibold">
# Heading

Second paragraph.
</Text>
</Box>

<Box id="primary-multi-toned" surface="primary" pad="md">
<Text id="multi-toned" tone="muted" size="sm" weight="bold">
# Toned heading

Toned paragraph.
</Text>
</Box>

<Text id="bad-text" class="bg-destructive" style="color: #ff0000" color="#fff" size="huge" tone="loud">Bad props</Text>

<ActionButton label="Bump" onPress={inc('count', 1)} />`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          ...boxTextComponents,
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
