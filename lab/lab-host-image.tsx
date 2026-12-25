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
    let prompt = "";
    if (init !== undefined && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        const messages = Array.isArray(body.messages) ? body.messages : [];
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          if (messages[index].role === "user") {
            prompt = String(messages[index].content ?? "");
            break;
          }
        }
      } catch {
        prompt = "";
      }
    }
    const evil = prompt.toLowerCase().includes("evil");
    const frames: Frame[] = [
      { type: "answer.meta", protocol: "iui/1", id: `image-trace-${postCount()}`, model: "image-model" },
      {
        type: "answer.delta",
        text: evil
          ? 'Here is the blocked image.\n\n<Image id="eiffel" source="image.search" args={{ query: "Evil" }} alt="Evil image" />\n\nDone.'
          : 'I found the Eiffel Tower image.\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" />\n\nThat is the result.',
      },
      {
        type: "answer.patch",
        key: "eiffel",
        data: evil
          ? { src: "https://evil-unlisted.example.com/x.png", alt: "Evil image" }
          : {
              src: "https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower.jpg",
              alt: "Eiffel Tower",
            },
      },
      { type: "answer.done", finishReason: "stop" },
    ];
    return frameResponse(frames);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "image-model", prompt: "image", mode: "live" },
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
