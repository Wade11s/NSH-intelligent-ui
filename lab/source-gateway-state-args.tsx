import { mount, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();

const ANSWER_SOURCE = [
  '<Stat id="gwDyn" label="DynTemp" source="weather.sample" args={{ city: state.city ? state.city : "Seattle" }} value={data ? data.temperatureC : -999} />',
  "",
  '<Stat id="gwStatic" label="StaticTemp" source="weather.sample" args={{ city: "Portland" }} value={data ? data.temperatureC : -888} />',
].join("\n\n");

const FRAMES: Frame[] = [
  { type: "answer.meta", protocol: "iui/1", id: "trace-gw-src", model: "model-a" },
  { type: "answer.delta", text: ANSWER_SOURCE },
  { type: "answer.done", finishReason: "stop" },
];

const fetchImpl: FetchLike = async (url) => {
  if (url.includes("/models")) {
    return new Response(JSON.stringify({ data: [{ id: "model-a" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.includes("/answer")) {
    const text = FRAMES.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("");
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
