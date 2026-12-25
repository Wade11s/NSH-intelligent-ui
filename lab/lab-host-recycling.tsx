import { computed, mount, platform, Text, View } from "nsh";
import { ChatScreen, createLabSessionManager } from "./app/chat-screen";

const manager = createLabSessionManager({ getMode: () => "gateway" });

for (let index = 0; index < 50; index += 1) {
  const userId = manager.allocateId("u");
  manager.addUserMessage(userId, `Question ${index}`);
  const assistantId = manager.allocateId("a");
  manager.createAssistantMessage(assistantId);
  manager.appendDelta(assistantId, `Answer ${index} marker-${index}`);
  const store = manager.getStore(assistantId);
  if (store !== undefined) store.set("qty", index);
  manager.finishMessage(assistantId, "stop");
}

function Stats() {
  const text = computed(() => {
    manager.messages();
    manager.diagnosticVersion();
    return `Stats live=${manager.liveStoreCount()} disposed=${manager.disposedIds.size} messages=${manager.messages().length}`;
  });
  return (
    <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
      <Text class="text-xs text-muted-foreground">{text()}</Text>
      <Text class="text-xs text-muted-foreground">{`Platform: ${platform.os}`}</Text>
    </View>
  );
}

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen manager={manager} autoLoadModels={false} />
      <Stats />
    </View>
  );
}

mount(App);
