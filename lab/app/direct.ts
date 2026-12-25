/**
 * Deterministic Direct-mode (no-gateway) stream generator.
 *
 * Streams a scenario's demo answer as real `iui/1` Frames through timers so
 * the UI, AnswerStore, reasoning separation, abort handling and client source
 * scheduler all run end-to-end without any network or API key.
 */

import type { FinishReason, Frame } from "nsh-intelligent-ui";

export interface DirectStreamOptions {
  text: string;
  reasoning?: string;
  model?: string;
  /** Truncate at this many answer code points and finish with `abort`. */
  abortAt?: number;
  signal?: AbortSignal;
  chunkDelayMs?: number;
  chunkChars?: number;
  onFrame: (frame: Frame) => void;
}

export interface DirectStreamResult {
  finishReason: FinishReason;
  metaId: string;
  chunks: number;
  aborted: boolean;
  truncated: boolean;
}

let directSequence = 0;

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      try {
        signal?.removeEventListener("abort", onAbort);
      } catch {
        // Listener cleanup must never break streaming.
      }
      resolve(value);
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      finish(false);
    };
    const timer = setTimeout(() => finish(true), ms);
    try {
      signal?.addEventListener("abort", onAbort);
    } catch {
      // A signal without listener support still streams.
    }
  });
}

export async function streamDirectScenario(
  options: DirectStreamOptions,
): Promise<DirectStreamResult> {
  directSequence += 1;
  const metaId = `direct-demo-${directSequence}`;
  const chunkDelayMs =
    typeof options.chunkDelayMs === "number" && options.chunkDelayMs >= 0
      ? options.chunkDelayMs
      : 14;
  const chunkChars =
    typeof options.chunkChars === "number" && options.chunkChars > 0
      ? Math.floor(options.chunkChars)
      : 28;
  const signal = options.signal;

  const emit = (frame: Frame): void => {
    if (signal?.aborted) return;
    options.onFrame(frame);
  };

  emit({
    type: "answer.meta",
    protocol: "iui/1",
    id: metaId,
    model: options.model ?? "lab-direct-demo",
  });
  if (typeof options.reasoning === "string" && options.reasoning.length > 0) {
    emit({ type: "reasoning.delta", text: options.reasoning });
  }

  const allChars = Array.from(options.text ?? "");
  const truncated =
    typeof options.abortAt === "number" &&
    Number.isFinite(options.abortAt) &&
    options.abortAt >= 0 &&
    options.abortAt < allChars.length;
  const limit = truncated ? Math.floor(options.abortAt as number) : allChars.length;
  const emittedChars = allChars.slice(0, limit);

  let chunks = 0;
  for (let offset = 0; offset < emittedChars.length; offset += chunkChars) {
    const alive = await waitWithAbort(chunkDelayMs, signal);
    if (!alive) {
      return {
        finishReason: "abort",
        metaId,
        chunks,
        aborted: true,
        truncated,
      };
    }
    const chunk = emittedChars.slice(offset, offset + chunkChars).join("");
    emit({ type: "answer.delta", text: chunk });
    chunks += 1;
  }

  if (signal?.aborted) {
    return { finishReason: "abort", metaId, chunks, aborted: true, truncated };
  }
  const finishReason: FinishReason = truncated ? "abort" : "stop";
  emit({ type: "answer.done", finishReason });
  return { finishReason, metaId, chunks, aborted: false, truncated };
}
