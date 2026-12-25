import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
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

const fetchImpl: FetchLike = async (input) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    return frameResponse([
      { type: "answer.meta", protocol: "iui/1", id: "call-tools-trace", model: "call-model" },
      {
        type: "answer.delta",
        text: '<Button label="Call local tool" tone="secondary" onPress={() => call(\'image.search\', { query: \'Eiffel Tower\' }, \'img\')} />\n\n<Text>{state.img ? "Local fake tool ran" : "No client tool in gateway"}</Text>',
      },
      { type: "answer.done", finishReason: "stop" },
    ]);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "call-model", prompt: "call", mode: "live" },
        entries: [],
        frames: [],
        diagnostics: [],
        stats: { valid: true, chars: 10, nodes: 1, plans: 1 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">{`POSTs: ${postCount()}`}</Text>
      </View>
    </View>
  );
}

mount(App);
