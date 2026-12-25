import { computed, mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { htmlEscapeComponent } from "nsh-intelligent-ui/html";
import { DiagStrip } from "./answer-fixtures";

const source = `<Html id="basic" html="<h2>Title</h2><p>Hello <strong>world</strong></p><script>globalThis.__pwned = 1;</script>" />

<Html id="alias" content="<p>Alias <em>content</em></p>" />

<Html id="iuiTag" html='<p>Safe HTML</p><Slider bind="x" label="EvilSlider" />' />

<Html id="empty" html="" />`;

export function App() {
  const tick = signal(0);
  const pwned = computed(() => {
    tick();
    const globals = globalThis as unknown as Record<string, unknown>;
    return typeof globals.__pwned;
  });
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1 gap-2">
      <View
        accessibilityLabel="RefreshPwned"
        onPress={() => tick.update((value) => value + 1)}
      >
        <Text>Refresh</Text>
      </View>
      <View accessibilityLabel="pwned-indicator">
        <Text>{`pwned: ${pwned()}`}</Text>
      </View>
      <IntelligentAnswer
        source={source}
        components={{ Html: htmlEscapeComponent }}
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
