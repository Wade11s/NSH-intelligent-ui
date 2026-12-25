import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();

function sseText(frames: Frame[]): string {
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
}

function streamingResponse(frames: Frame[]): Response {
  const bytes = encoder.encode(sseText(frames));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Arbitrary byte boundaries (including inside multibyte UTF-8).
      for (let offset = 0; offset < bytes.length; offset += 29) {
        controller.enqueue(bytes.slice(offset, offset + 29));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const postCount = signal(0);
const lastModel = signal("none");

const ANSWER_FRAMES: Frame[] = [
  {
    type: "answer.meta",
    protocol: "iui/1",
    id: "trace-1",
    model: "workbuddy/kimi-k3.2-flash",
  },
  {
    type: "reasoning.delta",
    text: "Thinking... SECRET-REASONING-TOKEN",
  },
  {
    type: "answer.delta",
    text: "Here is the weather card.\n\n",
  },
  {
    type: "answer.delta",
    text: '<WeatherCard id="wc1" city="Seattle" unit="°C" source="weather.forecast" args={{ city: "Seattle" }} />\n\nUnique streamed marker: ALPHA-ONCE\n\n',
  },
  {
    type: "answer.delta",
    text: '<Button label="Tap me" tone="primary" onPress={() => set(\'tapped\', true)} />\n\n<Text>{state.tapped ? "Tapped now" : "Not tapped"}</Text>\n',
  },
  {
    type: "answer.patch",
    key: "wc1",
    data: {
      temperatureC: 21,
      value: 21,
      windKmh: 11,
      humidity: 57,
      weatherCode: 3,
      highC: 23,
      lowC: 15,
      unit: "C",
    },
  },
  { type: "answer.done", finishReason: "stop" },
];

const fetchImpl: FetchLike = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    return new Response(
      JSON.stringify({
        data: [
          { id: "workbuddy/kimi-k3.2-flash" },
          { id: "model-b" },
          { id: "model-c" },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    if (init !== undefined && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body) as { model?: unknown };
        if (typeof body.model === "string") lastModel.set(body.model);
      } catch {
        // Ignore malformed body in this test double.
      }
    }
    return streamingResponse(ANSWER_FRAMES);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "workbuddy/kimi-k3.2-flash", prompt: "test", mode: "live" },
        entries: [],
        frames: [],
        diagnostics: [
          {
            code: "W_UNKNOWN_PROP",
            severity: "warning",
            message: "server demo diagnostic",
          },
        ],
        stats: { valid: true, chars: 123, nodes: 2, plans: 2 },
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
        <Text class="text-xs text-muted-foreground">
          {`POSTs: ${postCount()} Model: ${lastModel()}`}
        </Text>
      </View>
    </View>
  );
}

mount(App);
