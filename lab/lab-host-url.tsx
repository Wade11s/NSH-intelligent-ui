import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";

const modelRequests = signal(0);

const fetchImpl: FetchLike = async (input) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    modelRequests.update((value) => value + 1);
    return new Response(JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">{`ModelRequests: ${modelRequests()}`}</Text>
      </View>
    </View>
  );
}

mount(App);
