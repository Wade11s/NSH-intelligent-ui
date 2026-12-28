import { mount, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();

function sseBytes(frames: Frame[]): Uint8Array {
  const text = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  return encoder.encode(text);
}

const fetchImpl: FetchLike = async (url) => {
  if (url.includes("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "model-a" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.includes("/answer")) {
    const prefix = sseBytes([
      { type: "answer.meta", protocol: "iui/1", id: "trace-reset", model: "model-a" },
      { type: "answer.delta", text: "PARTIAL_BROKEN_ANSWER" },
    ]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(prefix);
        setTimeout(() => {
          try {
            controller.error(new Error("socket reset mid-stream"));
          } catch {
            // Ignore if stream already closed.
          }
        }, 15);
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} autoLoadModels={false} />
    </View>
  );
}

mount(App);
