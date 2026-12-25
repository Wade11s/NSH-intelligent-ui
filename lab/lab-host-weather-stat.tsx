import { mount, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";
import { scenarioById } from "./app/scenarios";

const encoder = new TextEncoder();
const demo = scenarioById("weather-compare")?.demoResponse ?? "";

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
    return frameResponse([
      { type: "answer.meta", protocol: "iui/1", id: "weather-stat-trace", model: "weather-model" },
      { type: "answer.delta", text: demo },
      {
        type: "answer.patch",
        key: "seattle-temp",
        data: {
          city: "Seattle",
          name: "Seattle",
          temperatureC: 7.2,
          temperatureF: 45,
          value: 7.2,
          windKmh: 12,
          humidity: 70,
          weatherCode: 3,
          highC: 10.1,
          lowC: 4.2,
          unit: "C",
        },
      },
      {
        type: "answer.patch",
        key: "portland-temp",
        data: {
          city: "Portland",
          name: "Portland",
          temperatureC: 15.5,
          temperatureF: 59.9,
          value: 15.5,
          windKmh: 8,
          humidity: 58,
          weatherCode: 0,
          unit: "C",
        },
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
        header: { model: "weather-model", prompt: "weather", mode: "live" },
        entries: [],
        frames: [],
        diagnostics: [],
        stats: { valid: true, chars: demo.length, nodes: 2, plans: 2 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} initialScenarioId="weather-compare" />
    </View>
  );
}

mount(App);
