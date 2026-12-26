import { mount, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { defineAnswerTheme } from "nsh-intelligent-ui/theme";
import { callAction } from "nsh-intelligent-ui/ui";

const SOURCE = `<Button label="Tap" bogus="drop-me" onPress={() => set("tapped", true)} />

<Text>{state.tapped ? "Tapped via adapter" : "Not tapped"}</Text>`;

const diagnostics = signal<string[]>([]);

function ThemedButton(props: Record<string, any>) {
  const label = (): string =>
    typeof props.label === "string" && props.label.length > 0
      ? props.label
      : "Button";
  return (
    <BaseButton
      accessibilityLabel={`Themed ${label()}`}
      class="min-h-11 rounded-(--radius) bg-primary px-3"
      onPress={() => callAction(props, "onPress")}
    >
      <Text class="text-primary-foreground">{`Themed ${label()}`}</Text>
    </BaseButton>
  );
}

const adapter = defineAnswerTheme({
  id: "test-ecosystem",
  label: "Test Ecosystem",
  tokenMap: { primary: "brand", card: "--surface" },
  components: { Button: ThemedButton },
});

export function App() {
  return (
    <View class="flex-1 gap-2 p-3">
      <IntelligentAnswer
        source={SOURCE}
        themeAdapter={adapter}
        onDiagnostic={(diagnostic) => {
          diagnostics.update((list) =>
            list.indexOf(diagnostic.code) >= 0 ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text>{`Diagnostics: ${diagnostics().join(",")}`}</Text>
    </View>
  );
}

mount(App);
