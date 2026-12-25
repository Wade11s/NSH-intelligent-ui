import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);
const traceRequests = signal(0);

const ANSWER =
  '# Eiffel Tower\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" />\n\nThe trace fetch fails fast so the panel must show trace unavailable.';

const FRAMES: Frame[] = [
  { type: "answer.meta", protocol: "iui/1", id: "img-trace-err", model: "image-model" },
  { type: "answer.delta", text: ANSWER },
  {
    type: "answer.patch",
    key: "eiffel",
    data: { src: "http://127.0.0.1:8795/lab/sample-image.png", alt: "Eiffel Tower" },
  },
  { type: "answer.done", finishReason: "stop" },
];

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
    return new Response(
      JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    return frameResponse(FRAMES);
  }
  if (url.includes("/traces/")) {
    traceRequests.update((value) => value + 1);
    return new Response(
      JSON.stringify({ ok: false, error: "trace_not_found", message: "Trace not found" }),
      { status: 404, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen
        fetchImpl={fetchImpl}
        initialScenarioId="image-search"
        initialModel="workbuddy/kimi-k3.2-flash"
      />
      <View accessibilityLabel="harness-stats" class="border-t border-border bg-muted px-3 py-1">
        <Text class="text-xs text-muted-foreground">{`POSTs: ${postCount()} TraceRequests: ${traceRequests()}`}</Text>
      </View>
    </View>
  );
}

mount(App);
