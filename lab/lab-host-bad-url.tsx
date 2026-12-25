import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";

const modelRequests = signal(0);

const fetchImpl: FetchLike = async () => {
  modelRequests.update((value) => value + 1);
  return new Response(JSON.stringify({ data: [] }), { status: 200 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen
        fetchImpl={fetchImpl}
        initialGatewayUrl="javascript:alert(1)"
      />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">{`ModelRequests: ${modelRequests()}`}</Text>
      </View>
    </View>
  );
}

mount(App);
