import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);
// Loopback sample PNG (served by the manual verification gateway on 8795;
// any loopback http URL is accepted by the lab image allowlist).
const SAMPLE_IMAGE_URL = "http://127.0.0.1:8795/lab/sample-image.png";

const ANSWER_HEAD =
  '# Eiffel Tower\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />\n\n';
const ANSWER_TAIL =
  "The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris. It was completed in 1889 for the World's Fair. Standing 330 metres tall, it was the tallest man-made structure in the world for over four decades. Today it is one of the most recognizable landmarks in the world and attracts millions of visitors each year.";

function frameLine(frame: Frame): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(frame)}\n\n`);
}

function sseTimedResponse(
  parts: Array<{ delayMs: number; frame?: Frame; done?: boolean }>,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let cancelled = false;
      const timers: Array<ReturnType<typeof setTimeout>> = [];
      const enqueue = (frame: Frame): void => {
        if (cancelled) return;
        try {
          controller.enqueue(frameLine(frame));
        } catch {
          cancelled = true;
        }
      };
      for (const part of parts) {
        const timer = setTimeout(() => {
          if (cancelled) return;
          if (part.frame !== undefined) enqueue(part.frame);
          if (part.done === true) {
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          }
        }, part.delayMs);
        timers.push(timer);
      }
      // Cancellation is driven by the test app disposal; timers are bounded.
      void timers;
    },
    cancel() {
      // The manual clock stops with the app.
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

const TRACE_ENTRIES = [
  { t: 0, type: "answer.meta", protocol: "iui/1", id: "img-trace-1", model: "image-model" },
  { t: 0, type: "answer.delta", text: ANSWER_HEAD },
  {
    t: 120,
    type: "answer.patch",
    key: "eiffel",
    data: {
      src: SAMPLE_IMAGE_URL,
      url: SAMPLE_IMAGE_URL,
      alt: "Eiffel Tower",
    },
  },
  { t: 240, type: "answer.delta", text: ANSWER_TAIL },
  { t: 360, type: "answer.done", finishReason: "stop" },
  {
    t: 360,
    type: "trace.diagnostics",
    diagnostics: [
      { code: "W_UNKNOWN_PROP", severity: "warning", message: "demo trace warning" },
    ],
    stats: {
      valid: true,
      chars: ANSWER_HEAD.length + ANSWER_TAIL.length,
      tags: 1,
      nodes: 1,
      plans: 1,
      logicBlocks: 0,
      logicFunctions: 0,
      diagnostics: { total: 1, retained: 1, suppressed: 0, error: 0, warning: 1, info: 0 },
    },
  },
];

const fetchImpl: FetchLike = async (input, init) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    return new Response(
      JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    void init;
    return sseTimedResponse([
      {
        delayMs: 0,
        frame: { type: "answer.meta", protocol: "iui/1", id: "img-trace-1", model: "image-model" },
      },
      { delayMs: 0, frame: { type: "answer.delta", text: ANSWER_HEAD } },
      {
        delayMs: 120,
        frame: {
          type: "answer.patch",
          key: "eiffel",
          data: {
            src: SAMPLE_IMAGE_URL,
            url: SAMPLE_IMAGE_URL,
            alt: "Eiffel Tower",
          },
        },
      },
      { delayMs: 240, frame: { type: "answer.delta", text: ANSWER_TAIL } },
      { delayMs: 360, frame: { type: "answer.done", finishReason: "stop" }, done: true },
    ]);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "image-model", prompt: "image", mode: "live" },
        entries: TRACE_ENTRIES,
        frames: TRACE_ENTRIES.filter((entry) => entry.type !== "trace.diagnostics"),
        diagnostics: [
          { code: "W_UNKNOWN_PROP", severity: "warning", message: "demo trace warning" },
        ],
        stats: {
          valid: true,
          chars: ANSWER_HEAD.length + ANSWER_TAIL.length,
          tags: 1,
          nodes: 1,
          plans: 1,
          logicBlocks: 0,
          logicFunctions: 0,
          diagnostics: { total: 1, retained: 1, suppressed: 0, error: 0, warning: 1, info: 0 },
        },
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
