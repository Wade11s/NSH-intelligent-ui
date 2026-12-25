import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function allText(app: App): string {
  return app.texts().join("\n");
}

function escapeKey(key: string): string {
  return key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readNumber(app: App, key: string): number {
  const match = allText(app).match(
    new RegExp(`(?:^|[ |])${escapeKey(key)}=(\\d+)`),
  );
  if (match === null) throw new Error(`missing ${key} in ${allText(app)}`);
  return Number(match[1]);
}

function readField(app: App, key: string): string {
  const match = allText(app).match(
    new RegExp(`(?:^|[ |])${escapeKey(key)}=([^ |]+)`),
  );
  if (match === null) throw new Error(`missing ${key} in ${allText(app)}`);
  return match[1];
}

async function advance(app: App, chunks: number, delayMs = 1000): Promise<void> {
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");
  for (let index = 0; index < chunks; index += 1) {
    await clock.fastForward(delayMs);
  }
}

test("slider survives stream: drag mid-stream, later chunks keep value and one mount", async () => {
  const app = await open("./perf-slider.tsx", { clock: {} });
  await waitTextContains(app, "chunk=1/10");
  await waitTextContains(app, "streaming=true");
  expect(readNumber(app, "mount.bagels")).toBe(0);

  // Replay to 30% (3 of 10 chunks): Slider tag completed in chunk 2.
  await advance(app, 2);
  await waitTextContains(app, "chunk=3/10");
  await app.waitFor("label:Bagels");
  expect(readNumber(app, "mount.bagels")).toBe(1);
  expect(readNumber(app, "bagels")).toBe(3);

  // Drag while streaming is still true and 7 chunks are pending.
  await app.drag("label:Bagels", { x: 80 }, { hold: 0 });
  await app.waitUntil(() => readNumber(app, "bagels") !== 3);
  const dragged = readNumber(app, "bagels");
  expect(dragged).toBeGreaterThan(3);
  await waitTextContains(app, "streaming=true");
  await waitTextContains(app, "chunk=3/10");

  // Continue the remaining 70%.
  await advance(app, 7);
  await waitTextContains(app, "chunk=10/10");
  await waitTextContains(app, "streaming=false");
  await waitTextContains(app, "done=true");

  expect(readNumber(app, "bagels")).toBe(dragged);
  expect(readNumber(app, "mount.bagels")).toBe(1);
  await waitTextContains(app, `Bagels #1: ${dragged}`);
  await waitTextContains(app, "Tail 7: end of the answer.");
});

test("typing during stream: value, caret and focus survive later chunks", async () => {
  const app = await open("./perf-input.tsx", { clock: {} });
  await waitTextContains(app, "chunk=1/10");
  await advance(app, 2);
  await waitTextContains(app, "chunk=3/10");
  await waitTextContains(app, "streaming=true");
  await app.waitFor("label:Name");
  expect(readNumber(app, "mount.name")).toBe(1);

  await app.type("label:Name", "Ada");
  await waitTextContains(app, "name=Ada");
  expect(app.value("label:Name")).toBe("Ada");
  await waitTextContains(app, "focus=true");
  const selectionBefore = readField(app, "sel");
  expect(selectionBefore).toBe("3:3");

  // Later chunks arrive; the controlled input must keep text, caret and focus.
  await advance(app, 7);
  await waitTextContains(app, "chunk=10/10");
  await waitTextContains(app, "streaming=false");
  await waitTextContains(app, "done=true");

  expect(app.value("label:Name")).toBe("Ada");
  await waitTextContains(app, "name=Ada");
  await waitTextContains(app, "focus=true");
  expect(readField(app, "sel")).toBe("3:3");
  expect(readNumber(app, "mount.name")).toBe(1);
  await waitTextContains(app, "Tail 7: end of the answer.");
});

test("closed blocks do not remount as later deltas arrive", async () => {
  const app = await open("./perf-closed.tsx", { clock: {} });
  await waitTextContains(app, "chunk=1/10");
  await advance(app, 2);
  await waitTextContains(app, "chunk=3/10");
  await waitTextContains(app, "mount.closed=1");
  await waitTextContains(app, "mount.card=1");
  await waitTextContains(app, "Closed #1");
  await waitTextContains(app, "Card #1");

  for (let chunk = 4; chunk <= 10; chunk += 1) {
    await advance(app, 1);
    await waitTextContains(app, `chunk=${chunk}/10`);
    expect(readNumber(app, "mount.closed")).toBe(1);
    expect(readNumber(app, "mount.card")).toBe(1);
    await waitTextContains(app, "Closed #1");
    await waitTextContains(app, "Card #1");
  }
  await waitTextContains(app, "Tail 7: end of the answer.");
});

test("first interactive control is usable before the stream ends", async () => {
  const app = await open("./perf-slider.tsx", { clock: {} });
  await waitTextContains(app, "chunk=1/10");
  expect(app.shows("label:Bagels")).toBe(false);

  // Slider tag completes in chunk 2 of 10; 8 chunks are still pending.
  await advance(app, 1);
  await waitTextContains(app, "chunk=2/10");
  await waitTextContains(app, "streaming=true");
  await waitTextContains(app, "done=false");
  await app.waitFor("label:Bagels");
  expect(app.enabled("label:Bagels")).toBe(true);

  await app.drag("label:Bagels", { x: 60 }, { hold: 0 });
  await app.waitUntil(() => readNumber(app, "bagels") !== 3);
  const dragged = readNumber(app, "bagels");
  expect(dragged).toBeGreaterThan(3);
  await waitTextContains(app, "chunk=2/10");
  await waitTextContains(app, "streaming=true");

  await advance(app, 8);
  await waitTextContains(app, "chunk=10/10");
  await waitTextContains(app, "streaming=false");
  expect(readNumber(app, "bagels")).toBe(dragged);
  expect(readNumber(app, "mount.bagels")).toBe(1);
});
