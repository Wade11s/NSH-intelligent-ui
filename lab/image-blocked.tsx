import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);

const ANSWER =
  '# Blocked images\n\n' +
  '<Image id="blocked-evil" source="image.search" args={{ query: "Evil" }} alt="Evil image" />\n\n' +
  '<Image id="blocked-js" source="image.search" args={{ query: "JS" }} alt="JS image" />\n\n' +
  '<Image id="blocked-data" source="image.search" args={{ query: "Data" }} alt="Data image" />\n\n' +
  "These URLs are rejected by the host image allowlist and stay as stable placeholders.";

const FRAMES: Frame[] = [
  { type: "answer.meta", protocol: "iui/1", id: "img-blocked-1", model: "image-model" },
  { type: "answer.delta", text: ANSWER },
  {
    type: "answer.patch",
    key: "blocked-evil",
    data: { src: "https://evil-unlisted.example.org/pixel.png", alt: "Evil image" },
  },
  {
    type: "answer.patch",
    key: "blocked-js",
    data: { src: "javascript:alert(1)", alt: "JS image" },
  },
  {
    type: "answer.patch",
    key: "blocked-data",
    data: { src: "data:image/png;base64,AAAA", alt: "Data image" },
  },
  { type: "answer.done", finishReason: "stop" },
];

const TRACE_ENTRIES = [
  { t: 0, type: "answer.meta", protocol: "iui/1", id: "img-blocked-1", model: "image-model" },
  { t: 0, type: "answer.delta", text: ANSWER },
  {
    t: 20,
    type: "answer.patch",
    key: "blocked-evil",
    data: { src: "https://evil-unlisted.example.org/pixel.png", alt: "Evil image" },
  },
  { t: 40, type: "answer.done", finishReason: "stop" },
  {
    t: 40,
    type: "trace.diagnostics",
    diagnostics: [],
    stats: { valid: true, chars: ANSWER.length, tags: 3, nodes: 3, plans: 3, logicBlocks: 0, logicFunctions: 0 },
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
        header: { model: "image-model", prompt: "blocked", mode: "live" },
        entries: TRACE_ENTRIES,
        frames: TRACE_ENTRIES.filter((entry) => entry.type !== "trace.diagnostics"),
        diagnostics: [],
        stats: { valid: true, chars: ANSWER.length, tags: 3, nodes: 3, plans: 3, logicBlocks: 0, logicFunctions: 0 },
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
