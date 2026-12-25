import { mount, platform, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen initialMode="direct" autoLoadModels={false} />
      <View accessibilityLabel="harness-platform" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">{`Platform: ${platform.os}`}</Text>
      </View>
    </View>
  );
}

mount(App);
