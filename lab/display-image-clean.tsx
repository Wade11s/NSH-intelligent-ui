import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { DiagStrip } from "./input-shared";

const source = `<Image id="cleanImg" alt="Clean image" src="http://127.0.0.1:8080/clean.png" />

<Image id="cdnImg" alt="Clean cdn" src="https://cdn.example.com/clean.png" />

<Image id="emptyClean" alt="Empty clean" src="" />`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <IntelligentAnswer
        source={source}
        components={displayComponents}
        allowedImageHosts={["cdn.example.com"]}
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
