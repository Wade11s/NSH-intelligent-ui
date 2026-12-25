import { mount, signal, Text, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";
import type { FetchLike } from "./app/transport";
import type { Frame } from "nsh-intelligent-ui";

const encoder = new TextEncoder();
const postCount = signal(0);

const HEAD =
  '# Eiffel Tower\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />\n\n';

function frameLine(frame: Frame): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(frame)}\n\n`);
}

// Paused stream: sends meta + tag delta immediately, then a late patch/done
// 1000 ms later on the manual clock. Pressing Stop must abort before the late
// frames and never deliver a post-done patch.
function pausedResponse(signal?: AbortSignal): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
      const enqueue = (frame: Frame): void => {
        if (closed) return;
        try {
          controller.enqueue(frameLine(frame));
        } catch {
          closed = true;
        }
      };
      enqueue({
        type: "answer.meta",
        protocol: "iui/1",
        id: `img-stop-trace-${postCount()}`,
        model: "image-model",
      });
      enqueue({ type: "answer.delta", text: HEAD });
      const timer = setTimeout(() => {
        enqueue({
          type: "answer.patch",
          key: "eiffel",
          data: {
            src: "http://127.0.0.1:8795/lab/sample-image.png",
            alt: "Eiffel Tower",
          },
        });
        enqueue({
          type: "answer.delta",
          text: "LATE-FRAME after the stop should never appear.",
        });
        enqueue({ type: "answer.done", finishReason: "stop" });
        close();
      }, 1000);
      if (signal !== undefined) {
        if (signal.aborted) {
          clearTimeout(timer);
          close();
        } else {
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              close();
            },
            { once: true },
          );
        }
      }
    },
    cancel() {
      // Abort clears the timer via the signal listener.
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
    return new Response(
      JSON.stringify({ data: [{ id: "workbuddy/kimi-k3.2-flash" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.endsWith("/answer")) {
    postCount.update((value) => value + 1);
    return pausedResponse(init?.signal ?? undefined);
  }
  if (url.includes("/traces/")) {
    const id = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    return new Response(
      JSON.stringify({
        ok: true,
        id,
        header: { model: "image-model", prompt: "stop", mode: "live" },
        entries: [],
        frames: [],
        diagnostics: [],
        stats: { valid: true, chars: 10, tags: 1, nodes: 1, plans: 1 },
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
