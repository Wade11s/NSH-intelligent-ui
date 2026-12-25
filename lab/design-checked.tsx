import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Checked states

<Card title="Checked and enabled">
<Switch bind="alerts" initial={true} label="Notifications" hint="On and enabled" />

<Checkbox bind="agree" initial={true} label="Agree to terms" />
</Card>

<Card title="Checked and disabled">
<Switch bind="lockedAlerts" initial={true} label="Locked notifications" disabled />

<Checkbox bind="lockedAgree" initial={true} label="Locked agreement" disabled />
</Card>
`;

export function App() {
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} />
    </View>
  );
}

mount(App);
