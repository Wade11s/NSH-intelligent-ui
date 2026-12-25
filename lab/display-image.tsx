import { cleanup, mount, signal, Text, View } from "nsh";
import {
  createAnswerStore,
  IntelligentAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { displayComponents } from "../src/ui/specs-display";
import { DiagStrip } from "./input-shared";

const source = `# Images

<Image id="loopbackImg" alt="Allowed loopback" src="http://127.0.0.1:8080/pic.png" aspect={16 / 9} fit="cover" />


<Image id="blockedImg" alt="Blocked host" src="https://evil.example.net/x.png" />

<Image id="jsImg" alt="JS scheme" src={"javascript:alert(1)"} />

<Image id="dataImg" alt="Data scheme" src={"data:image/png;base64,AAAA"} />

<Image id="emptyImg" alt="Empty source" src="" />

<Image id="sourceImg" alt="Eiffel" source="image.search" />

<Image id="dataAltImg" alt="" source="image.alt" />
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2 p-2">
      <View
        accessibilityLabel="Patch image"
        onPress={() =>
          store.patch("sourceImg", {
            src: "http://127.0.0.1:8081/eiffel.png",
            alt: "Eiffel Tower",
          })
        }
      >
        <Text>Patch image</Text>
      </View>
      <View
        accessibilityLabel="Error image"
        onPress={() => store.patchError("sourceImg", "search failed")}
      >
        <Text>Error image</Text>
      </View>
      <View
        accessibilityLabel="Clear image"
        onPress={() => store.patch("sourceImg", {})}
      >
        <Text>Clear image</Text>
      </View>
      <View
        accessibilityLabel="Patch data alt"
        onPress={() =>
          store.patch("dataAltImg", {
            src: "http://127.0.0.1:8082/alt.png",
            alt: "Data alt label",
          })
        }
      >
        <Text>Patch data alt</Text>
      </View>
      <IntelligentAnswer
        source={source}
        store={store}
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
