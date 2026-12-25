import { mount, Text, View } from "nsh";
import { defineComponentSpec, IntelligentAnswer } from "nsh-intelligent-ui";

const badgeSpec = defineComponentSpec({
  name: "Badge",
  summary: "Host-added badge",
  props: {
    label: { type: "string", required: true },
  },
  children: "none",
});

function BadgeImpl(props: Record<string, any>) {
  const label = () => String(props.label ?? "");
  return (
    <View
      accessibilityLabel={`Badge ${label()}`}
      class="self-start rounded-full border border-border bg-muted px-2 py-1"
    >
      <Text class="text-xs font-medium text-muted-foreground">
        {`Badge: ${label()}`}
      </Text>
    </View>
  );
}

const hostCardSpec = defineComponentSpec({
  name: "Card",
  summary: "Host Card override",
  props: {
    title: { type: "string", default: "Host Card" },
  },
  children: "blocks",
});

function HostCardImpl(props: Record<string, any>) {
  const title = () => String(props.title ?? "");
  return (
    <View
      accessibilityLabel="Host card"
      class="gap-2 rounded-(--radius) border border-border bg-card p-4"
    >
      <Text class="text-sm font-semibold text-card-foreground">
        {`Host card: ${title()}`}
      </Text>
      {props.children}
    </View>
  );
}

const source = `<Card title="Replaced">Host body</Card>

<Badge label="New" />

<Button label="Save" onPress={() => set('saved', true)} />
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer
        source={source}
        components={{
          Badge: { spec: badgeSpec, impl: BadgeImpl },
          Card: { spec: hostCardSpec, impl: HostCardImpl },
        }}
      />
    </View>
  );
}

mount(App);
