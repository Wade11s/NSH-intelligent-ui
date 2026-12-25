import { mount, signal, Text, View } from "nsh";
import { ChatScreen, createLabSessionManager } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);

function frameResponse(frames: Frame[]): Response {
  const text = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  const bytes = encoder.encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const fetchImpl: FetchLike = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    const attempt = postCount();
    void init;
    return frameResponse([
      { type: "answer.meta", protocol: "iui/1", id: `trace-${attempt}`, model: "retry-model" },
      { type: "answer.delta", text: `Answer attempt ${attempt} attempt-marker-${attempt}` },
      { type: "answer.done", finishReason: "stop" },
    ]);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({ ok: true, id, entries: [], frames: [], diagnostics: [], stats: { valid: true, chars: 10, nodes: 0, plans: 0 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  const manager = createLabSessionManager({
    getMode: () => "gateway",
    fetchImpl,
  });
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} manager={manager} />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">
          {`POSTs: ${postCount()} Messages: ${manager.messages().length}`}
        </Text>
      </View>
    </View>
  );
}

mount(App);
