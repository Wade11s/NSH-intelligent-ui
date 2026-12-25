import { mount, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";

const encoder = new TextEncoder();

function frameLine(frame: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(frame)}\n\n`);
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
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(frameLine({ type: "answer.meta", protocol: "iui/1", id: "slow-trace", model: "slow" }));
        controller.enqueue(frameLine({ type: "answer.delta", text: "Partial answer partial-marker before stop" }));
        if (signal !== undefined && signal !== null) {
          if (signal.aborted) {
            try {
              controller.error(new DOMException("Aborted", "AbortError"));
            } catch {
              // ignore
            }
          } else {
            signal.addEventListener(
              "abort",
              () => {
                try {
                  controller.error(new DOMException("Aborted", "AbortError"));
                } catch {
                  // ignore
                }
              },
              { once: true },
            );
          }
        }
      },
      cancel() {
        // The test aborts via the fetch signal.
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }
  if (url.includes("/traces/")) {
    return new Response(
      JSON.stringify({ ok: true, id: "slow-trace", entries: [], frames: [], diagnostics: [], stats: { valid: true, chars: 42, nodes: 1, plans: 1 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen fetchImpl={fetchImpl} initialScenarioId="chit-chat" />
    </View>
  );
}

mount(App);
