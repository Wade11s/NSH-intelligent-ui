import { mount, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import { ClientSourceScheduler } from "./app/client-sources";
import { labComponentSpecs } from "./app/specs";
import { SessionManager } from "./app/session-manager";

// Direct mode with NO client `image.search` tool registered: source nodes hit
// W_UNKNOWN_TOOL and patch an error slot without crashing.
const manager = new SessionManager({
  toolsByMode: { direct: {} },
  sourceSchedulerFactory: (_id, mode) =>
    mode === "direct"
      ? new ClientSourceScheduler({ tools: {}, specs: labComponentSpecs() })
      : undefined,
});

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen
        manager={manager}
        initialMode="direct"
        initialScenarioId="image-search"
        autoLoadModels={false}
      />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">Direct image harness (no tool)</Text>
      </View>
    </View>
  );
}

mount(App);
