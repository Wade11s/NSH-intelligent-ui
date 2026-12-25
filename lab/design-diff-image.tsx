import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Changes and images

<Diff id="diff-unified" before="Draft one" after="Draft two" mode="unified" />

<Diff id="diff-split" before="Hello world" after="Hello there" mode="split" />

<Row columns={2} gap={12}>
<Image alt="Loopback sample" src="http://127.0.0.1:8080/pic.png" aspect={16 / 9} />
<Image alt="Blocked host" src="https://blocked.example/x.png" aspect={16 / 9} />
<Image alt="Loading image" src={state.missing} aspect={16 / 9} />
<Image alt="Empty image" src="" aspect={16 / 9} />
</Row>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} allowedImageHosts={["cdn.example.com"]} />
    </View>
  );
}

mount(App);
