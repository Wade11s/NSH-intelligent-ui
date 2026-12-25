import { mount, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen
        initialMode="direct"
        initialScenarioId="image-search"
        autoLoadModels={false}
      />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">Direct image harness</Text>
      </View>
    </View>
  );
}

mount(App);
