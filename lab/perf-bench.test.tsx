import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";
import {
  BENCH_ANSWER,
  BENCH_CHUNK_COUNT,
  BENCH_DELAY_MS,
} from "./perf-bench-answer";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

test("perf bench: 4 KB answer streams in deterministic chunks with one closed mount", async () => {
  expect(BENCH_ANSWER.length).toBeGreaterThan(3900);
  expect(BENCH_ANSWER.length).toBeLessThanOrEqual(4096);

  const app = await open("./perf-bench.tsx", { clock: {} });
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");

  const before = app.workCounts();
  for (let index = 1; index < BENCH_CHUNK_COUNT; index += 1) {
    await clock.fastForward(BENCH_DELAY_MS);
  }
  await waitTextContains(app, "bench chunk=64/64 streaming=false done=true");
  const after = app.workCounts();

  // Every chunk commit advances the app, and the completed block mounts once.
  expect(after.commits).toBeGreaterThan(before.commits);
  await waitTextContains(app, "Bench #1");
  expect(app.texts().join("\n")).not.toContain("Bench #2");
  expect(app.texts().join("\n")).toContain("Bagels #1: 3");
});
