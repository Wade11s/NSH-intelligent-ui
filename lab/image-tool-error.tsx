import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);

const ANSWER =
  '# Eiffel Tower\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" />\n\nThe image tool failed cleanly and the placeholder keeps the answer readable.';

const FRAMES: Frame[] = [
  { type: "answer.meta", protocol: "iui/1", id: "img-error-1", model: "image-model" },
  { type: "answer.delta", text: ANSWER },
  { type: "answer.patch", key: "eiffel", error: "Source request failed" },
  { type: "answer.done", finishReason: "stop" },
];

const TRACE_ENTRIES = [
  { t: 0, type: "answer.meta", protocol: "iui/1", id: "img-error-1", model: "image-model" },
  { t: 0, type: "answer.delta", text: ANSWER },
  { t: 30, type: "answer.patch", key: "eiffel", error: "Source request failed" },
  { t: 60, type: "answer.done", finishReason: "stop" },
  {
    t: 60,
    type: "trace.diagnostics",
    diagnostics: [],
    stats: { valid: true, chars: ANSWER.length, tags: 1, nodes: 1, plans: 1, logicBlocks: 0, logicFunctions: 0 },
  },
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
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "image-model", prompt: "error", mode: "live" },
        entries: TRACE_ENTRIES,
        frames: TRACE_ENTRIES.filter((entry) => entry.type !== "trace.diagnostics"),
        diagnostics: [],
        stats: { valid: true, chars: ANSWER.length, tags: 1, nodes: 1, plans: 1, logicBlocks: 0, logicFunctions: 0 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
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
        <Text class="text-xs text-muted-foreground">{`POSTs: ${postCount()}`}</Text>
      </View>
    </View>
  );
}

mount(App);
