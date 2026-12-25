import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { DiagStrip } from "./answer-fixtures";

const source = `<Box id="row" direction="row" gap="md" pad="md" surface="card" border>
<Text id="row-a">Left item</Text>
<Text id="row-b">Right item</Text>
</Box>

<Box id="col" direction="column" gap="lg" pad="sm">
<Text id="col-a">Top item</Text>
<Text id="col-b">Bottom item</Text>
</Box>

<Box id="row-gap-none" direction="row" gap="none">
<Text id="gn-a">GN A</Text>
<Text id="gn-b">GN B</Text>
</Box>

<Box id="row-gap-lg" direction="row" gap="lg">
<Text id="gl-a">GL A</Text>
<Text id="gl-b">GL B</Text>
</Box>

<Box id="row-between" direction="row" width="full" justify="between">
<Text id="jb-a">JB A</Text>
<Text id="jb-b">JB B</Text>
</Box>

<Box id="row-center" direction="row" align="center" pad="md" surface="muted">
<Text id="ct-a" size="2xl">Tall</Text>
<Text id="ct-b">Short</Text>
</Box>

<Box id="width-half" width="half" pad="sm" surface="primary">
<Text id="half-text">Half width</Text>
</Box>

<Box id="width-full" width="full" pad="sm" surface="destructive">
<Text id="full-text">Full width</Text>
</Box>

<Box id="align-row" direction="row" align="center" pad="md">
<Box id="align-tall">
<Text>Tall A</Text>
<Text>Tall B</Text>
</Box>
<Text id="align-short">Short</Text>
</Box>

<Box id="wrap-box" direction="row" wrap width="half" gap="sm">
<Text id="wrap-a">First long item content</Text>
<Text id="wrap-b">Second long item content</Text>
<Text id="wrap-c">Third long item content</Text>
</Box>

<Box id="plain">
<Text id="plain-text">Plain box</Text>
<Text id="plain-text-2">Second line</Text>
</Box>`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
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
