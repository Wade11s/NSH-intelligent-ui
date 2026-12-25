import { mount, Text, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

function CustomButton(props: Record<string, any>) {
  const label = () => String(props.label ?? "");
  return (
    <View
      accessibilityLabel={`custom:${label()}`}
      class="min-h-11 flex-row items-center justify-center rounded-(--radius) border border-border bg-secondary px-4 py-2"
    >
      <Text class="text-sm font-medium text-secondary-foreground">
        {`Custom button: ${label()}`}
      </Text>
    </View>
  );
}

const source = `<Button label="Override button" onPress={() => set('pressed', true)} />

<Button label="Missing action" />

<Card title="Built-in card">Built-in body</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer
        source={source}
        components={{ Button: CustomButton }}
      />
    </View>
  );
}

mount(App);
