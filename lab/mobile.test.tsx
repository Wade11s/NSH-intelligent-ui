import { expect, open, test } from "nsh/test";
import type { App, LayoutTreeNode } from "nsh/test";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function readField(app: App, key: string): string {
  const text = app.texts().find((entry) => entry.includes(`${key}=`)) ?? "";
  const match = text.match(new RegExp(`(?:^|[ |])${key}=([^ |]*)`));
  return match === null ? "" : match[1];
}

function isUnsupportedLayout(error: unknown): boolean {
  const coded = error as { code?: string; message?: string } | null;
  if (coded?.code === "ERR_NSH_TEST_UNSUPPORTED") return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("unsupported");
}

function hasContainerAt(
  nodes: readonly LayoutTreeNode[],
  x: number,
  y: number,
  minHeight: number,
  minWidth: number,
): boolean {
  for (const node of nodes) {
    const frame = node.frame;
    if (
      frame.height >= minHeight &&
      frame.width >= minWidth &&
      x >= frame.x &&
      x <= frame.x + frame.width &&
      y >= frame.y &&
      y <= frame.y + frame.height
    ) {
      return true;
    }
    if (hasContainerAt(node.children, x, y, minHeight, minWidth)) return true;
  }
  return false;
}

test("mobile smoke renders default built-ins with 44pt touch targets", async () => {
  const app = await open("./mobile-smoke.tsx");
  await app.waitFor("label:Radius");
  await waitTextContains(app, "radius=4");
  expect(readField(app, "alerts")).toBe("false");
  expect(readField(app, "pressed")).toBe("");
  expect(readField(app, "name")).toBe("");
  expect(app.texts()).toContain("Mobile Smoke");

  // Touch target geometry where the host exposes layout frames. Real mobile
  // hosts may not support layout queries; skip only that assertion there,
  // per control, so one unsupported query does not hide the others.
  // Android reports layout in points after rounding to device pixels: at
  // 420 dpi (2.625x) a 44dp box is 115.5px, rounded to 115px = 43.81pt.
  // Allow that half-pixel rounding while still enforcing the 44pt target.
  let measured = 0;
  let skipped = 0;
  const measureHeight = (label: string): void => {
    try {
      const frame = app.layout(`label:${label}`);
      expect(frame).not.toBeNull();
      expect(frame?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      measured += 1;
    } catch (error) {
      if (!isUnsupportedLayout(error)) throw error;
      skipped += 1;
    }
  };
  for (const label of ["Alerts", "Save", "Name"]) measureHeight(label);

  // Slider's label resolves to its 20pt thumb; the 44pt target is the track
  // container around the thumb.
  try {
    const thumb = app.layout("label:Radius");
    expect(thumb).not.toBeNull();
    const centerX = (thumb?.x ?? 0) + (thumb?.width ?? 0) / 2;
    const centerY = (thumb?.y ?? 0) + (thumb?.height ?? 0) / 2;
    expect(
      hasContainerAt(app.layoutTree(), centerX, centerY, 43.5, 200),
    ).toBe(true);
    measured += 1;
  } catch (error) {
    if (!isUnsupportedLayout(error)) throw error;
    skipped += 1;
  }
  expect(measured).toBeGreaterThan(0);
  expect(measured + skipped).toBe(4);
});

test("mobile smoke handles touch press, drag and text input", async () => {
  const app = await open("./mobile-smoke.tsx");
  await app.waitFor("label:Radius");
  await waitTextContains(app, "radius=4");

  await app.press("label:Alerts");
  await waitTextContains(app, "alerts=true");

  await app.press("label:Save");
  await waitTextContains(app, "pressed=1");
  await app.press("label:Save");
  await waitTextContains(app, "pressed=2");

  await app.drag("label:Radius", { x: 60 }, { hold: 0 });
  await app.waitUntil(() => readField(app, "radius") !== "4");
  expect(Number(readField(app, "radius"))).toBeGreaterThan(4);

  await app.type("label:Name", "Ada");
  await waitTextContains(app, "name=Ada");
  expect(app.value("label:Name")).toBe("Ada");
});
