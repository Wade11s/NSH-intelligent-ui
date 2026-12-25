import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { DiagStrip } from "./answer-fixtures";

const source = `<Box/>

<Box></Box>

<Text></Text>

<Box id="bad-box" direction="diagonal" gap="huge" pad="giant" class="bg-destructive" style="color: #fff" color="#fff">
<Text id="inside-bad-box">Still visible</Text>
<Text id="inside-bad-box-2">Also visible</Text>
</Box>

<Text id="bad-inline" size={42} tone="loud" align="justify" weight="heavy" class="bg-primary" color="#00ff00">Invalid attrs</Text>`;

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
