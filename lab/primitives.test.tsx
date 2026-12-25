import { expect, open, test, type App } from "nsh/test";
import {
  BUILTIN_COMPONENT_NAMES,
  buildSystemPrompt,
  builtinSpecMap,
  builtinSpecs,
  checkAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import {
  boxSpec,
  boxTextComponents,
  boxTextRegistrations,
  textSpec,
} from "../src/ui/specs-primitives";

function layoutOf(app: App, selector: string) {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
}

function styleOf(app: App, selector: string) {
  const style = app.viewStyle(selector);
  if (style === null) throw new Error(`missing viewStyle for ${selector}`);
  return style;
}

function hasCode(diagnostics: readonly Diagnostic[], code: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.code === code);
}

function warningOrErrorCount(diagnostics: readonly Diagnostic[]): number {
  return diagnostics.filter(
    (diagnostic) =>
      diagnostic.severity === "error" || diagnostic.severity === "warning",
  ).length;
}

function gapBetween(
  left: { x: number; width: number },
  right: { x: number; width: number },
): number {
  return right.x - (left.x + left.width);
}

test("Box lays out row children horizontally and column children vertically", async () => {
  const app = await open("./primitive-box.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:Left item");
  await app.waitFor("text:Top item");

  const rowA = layoutOf(app, "id:row-a");
  const rowB = layoutOf(app, "id:row-b");
  expect(rowA.x).toBeLessThan(rowB.x);
  expect(Math.abs(rowA.y - rowB.y)).toBeLessThanOrEqual(2);

  const colA = layoutOf(app, "id:col-a");
  const colB = layoutOf(app, "id:col-b");
  expect(colA.y).toBeLessThan(colB.y);
  expect(Math.abs(colA.x - colB.x)).toBeLessThanOrEqual(2);

  // Default direction is column; default gap is the sm token.
  const plainA = layoutOf(app, "id:plain-text");
  const plainB = layoutOf(app, "id:plain-text-2");
  expect(plainA.y).toBeLessThan(plainB.y);
  expect(Math.abs(plainA.x - plainB.x)).toBeLessThanOrEqual(2);
  expect(plainB.y - (plainA.y + plainA.height)).toBeGreaterThan(0);
});

test("Box gap, pad, width, justify, align and wrap map to layout", async () => {
  const app = await open("./primitive-box.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:GN A");
  await app.waitFor("text:Short");

  // gap: none vs lg.
  const gapNone = gapBetween(
    layoutOf(app, "id:gn-a"),
    layoutOf(app, "id:gn-b"),
  );
  const gapLg = gapBetween(
    layoutOf(app, "id:gl-a"),
    layoutOf(app, "id:gl-b"),
  );
  expect(Math.abs(gapNone)).toBeLessThanOrEqual(1);
  expect(gapLg).toBeGreaterThan(15);
  expect(gapLg).toBeGreaterThan(gapNone + 10);

  // pad: md on the row Box, none on the plain Box.
  const row = layoutOf(app, "id:row");
  const rowA = layoutOf(app, "id:row-a");
  expect(rowA.x - row.x).toBeGreaterThanOrEqual(10);
  const plain = layoutOf(app, "id:plain");
  const plainA = layoutOf(app, "id:plain-text");
  expect(plainA.x - plain.x).toBeLessThanOrEqual(2);

  // width presets: half is half of full.
  const half = layoutOf(app, "id:width-half");
  const full = layoutOf(app, "id:width-full");
  expect(half.width).toBeLessThan(full.width * 0.6);
  expect(half.width).toBeGreaterThan(full.width * 0.4);

  // justify="between" pushes the second child to the right edge.
  const between = layoutOf(app, "id:row-between");
  const betweenA = layoutOf(app, "id:jb-a");
  const betweenB = layoutOf(app, "id:jb-b");
  expect(betweenB.x).toBeGreaterThan(betweenA.x + 300);
  expect(
    Math.abs(between.x + between.width - (betweenB.x + betweenB.width)),
  ).toBeLessThanOrEqual(4);

  // align="center" centers the shorter child against the taller one.
  const tall = layoutOf(app, "id:align-tall");
  const short = layoutOf(app, "id:align-short");
  const tallCenter = tall.y + tall.height / 2;
  const shortCenter = short.y + short.height / 2;
  expect(Math.abs(tallCenter - shortCenter)).toBeLessThanOrEqual(3);

  // wrap moves overflowing children onto a second line.
  const wrapA = layoutOf(app, "id:wrap-a");
  const wrapB = layoutOf(app, "id:wrap-b");
  const wrapC = layoutOf(app, "id:wrap-c");
  expect(wrapB.x).toBeGreaterThan(wrapA.x);
  expect(wrapC.y).toBeGreaterThan(wrapA.y + 10);
});

test("Box surface and border resolve to semantic theme tokens", async () => {
  const app = await open("./primitive-box.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:Half width");
  await app.waitFor("text:Full width");

  const card = styleOf(app, "id:row");
  expect(card.backgroundColor).toBeTruthy();
  expect(card.borderWidths).toBeDefined();
  expect(card.borderWidths?.[0]).toBeGreaterThan(0);
  expect(card.borderColors).toBeDefined();
  expect(card.cornerRadii).toBeDefined();

  const plain = styleOf(app, "id:plain");
  expect(plain.backgroundColor ?? null).toBeNull();
  expect(plain.borderWidths ?? null).toBeNull();

  const muted = styleOf(app, "id:row-center");
  const primary = styleOf(app, "id:width-half");
  const destructive = styleOf(app, "id:width-full");
  expect(muted.backgroundColor).toBeTruthy();
  expect(primary.backgroundColor).toBeTruthy();
  expect(destructive.backgroundColor).toBeTruthy();
  expect(card.backgroundColor).not.toBe(muted.backgroundColor);
  expect(primary.backgroundColor).not.toBe(destructive.backgroundColor);
  expect(primary.backgroundColor).not.toBe(card.backgroundColor);

  // Nested Text inherits the surface's foreground token.
  const onPrimary = app.spanStyle("text:Half width");
  const onCard = app.spanStyle("text:Left item");
  expect(onPrimary.color).not.toBe(onCard.color);
  expect(onPrimary.color.length).toBeGreaterThan(0);
});

test("Text renders inline Markdown, expressions and reactive state", async () => {
  const app = await open("./primitive-text.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:Base text");
  await app.waitFor("text:Hello bold and code");
  await app.waitFor("text:Total: 0");
  await app.press("label:Bump");
  await app.waitFor("text:Total: 1");
  await app.press("label:Bump");
  await app.waitFor("text:Total: 2");
});

test("Text size, weight, tone, mono and align tokens apply", async () => {
  const app = await open("./primitive-text.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:Size 2xl");
  await app.waitFor("text:Center text");

  const base = app.spanStyle("text:Base text");
  expect(base.fontSize).toBe(15);
  expect(base.lineHeight).toBe(25.5);
  expect(base.fontWeight).toBe(400);

  expect(app.spanStyle("text:Size xs").fontSize).toBe(12);
  expect(app.spanStyle("text:Size sm").fontSize).toBe(14);
  expect(app.spanStyle("text:Size base").fontSize).toBe(15);
  expect(app.spanStyle("text:Size lg").fontSize).toBe(18);
  expect(app.spanStyle("text:Size xl").fontSize).toBe(20);
  expect(app.spanStyle("text:Size 2xl").fontSize).toBe(24);

  expect(app.spanStyle("text:Weight semibold").fontWeight).toBe(600);

  const muted = app.spanStyle("text:Tone muted");
  const primary = app.spanStyle("text:Tone primary");
  const destructive = app.spanStyle("text:Tone destructive");
  expect(muted.color).not.toBe(base.color);
  expect(primary.color).not.toBe(base.color);
  expect(destructive.color).not.toBe(base.color);
  expect(primary.color).not.toBe(destructive.color);

  const mono = app.spanStyle("text:Mono text");
  expect(mono.fontFamily).toBeDefined();
  expect(String(mono.fontFamily).length).toBeGreaterThan(0);

  // align stretches the text block so text alignment has room to act.
  const centered = layoutOf(app, "id:center-text");
  expect(centered.width).toBeGreaterThan(500);
  expect(layoutOf(app, "id:base-text").width).toBeLessThan(200);
});

test("raw class, style and color props are dropped for Box and Text", async () => {
  const app = await open("./primitive-text.tsx", { width: 1000, height: 1600 });
  await app.waitFor("text:Bad props");
  const joined = app.texts().join("\n");
  expect(joined).toContain("W_UNKNOWN_PROP");
  expect(joined).toContain("W_PROP_TYPE");

  const base = app.spanStyle("text:Base text");
  const bad = app.spanStyle("text:Bad props");
  expect(bad.color).toBe(base.color);
  expect(bad.fontSize).toBe(15);
});

test("zero-prop and invalid primitive props degrade safely", async () => {
  const app = await open("./primitive-zero.tsx", { width: 1000, height: 900 });
  await app.waitFor("text:Still visible");
  const texts = app.texts();
  const joined = texts.join("\n");
  expect(joined).toContain("Also visible");
  expect(joined).toContain("Invalid attrs");
  expect(joined).toContain("W_UNKNOWN_PROP");
  expect(joined).toContain("W_PROP_TYPE");
  expect(joined).not.toContain("E_COMPONENT_THREW");

  const badBox = styleOf(app, "id:bad-box");
  expect(badBox.backgroundColor ?? null).toBeNull();
  expect(badBox.borderWidths ?? null).toBeNull();

  // Invalid direction falls back to the default column layout.
  const child1 = layoutOf(app, "id:inside-bad-box");
  const child2 = layoutOf(app, "id:inside-bad-box-2");
  expect(child1.y).toBeLessThan(child2.y);
  expect(Math.abs(child1.x - child2.x)).toBeLessThanOrEqual(2);

  const badSpan = app.spanStyle("text:Invalid attrs");
  expect(badSpan.color).not.toBe("#00ff00ff");
  expect(badSpan.fontSize).toBe(15);
  expect(badSpan.fontWeight).toBe(400);
});

test("builtin specs, prompt and checkAnswer cover Box and Text", () => {
  const map = builtinSpecMap();
  expect(boxSpec).toEqual(map.Box);
  expect(textSpec).toEqual(map.Text);
  expect(Object.keys(boxTextComponents).sort()).toEqual(["Box", "Text"]);
  expect(boxTextRegistrations).toBe(boxTextComponents);
  expect(BUILTIN_COMPONENT_NAMES).toContain("Box");
  expect(BUILTIN_COMPONENT_NAMES).toContain("Text");
  expect(boxSpec.children).toBe("blocks");
  expect(textSpec.children).toBe("inline");

  const good = checkAnswer(
    '<Box direction="row" gap="md"><Text size="lg">Hi</Text></Box>',
  );
  expect(warningOrErrorCount(good.diagnostics)).toBe(0);
  expect(good.stats.valid).toBe(true);

  const bad = checkAnswer(
    '<Box class="bg-red-500" style="color: red" direction="diagonal"><Text color="#fff" size="huge">Hi</Text></Box>',
  );
  expect(hasCode(bad.diagnostics, "W_UNKNOWN_PROP")).toBe(true);
  expect(hasCode(bad.diagnostics, "W_PROP_TYPE")).toBe(true);
  expect(warningOrErrorCount(bad.diagnostics)).toBeGreaterThanOrEqual(2);

  const prompt = buildSystemPrompt({ specs: builtinSpecs() });
  expect(prompt).toContain("Low-level flexbox container");
  expect(prompt).toContain("Low-level typography wrapper");
  expect(prompt).toContain("Box");
  expect(prompt).toContain("Text");
});

async function capture(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Headless runs draw nothing; screenshots need a real target (--target).
    if (message.includes("needs a real platform")) return;
    throw error;
  }
}

test("captures light/dark desktop and phone screenshots", async () => {
  const app = await open("./primitive-showcase.tsx", {
    width: 1000,
    height: 700,
  });
  await app.waitFor("text:Weekly Overview");

  await app.setColorScheme("light");
  await capture(app, "/tmp/iui-screenshots/iu15-showcase-light-desktop.png");
  await app.setColorScheme("dark");
  await capture(app, "/tmp/iui-screenshots/iu15-showcase-dark-desktop.png");

  await app.setViewport(390, 844);
  await app.setColorScheme("light");
  await capture(app, "/tmp/iui-screenshots/iu15-showcase-light-phone.png");
  await app.setColorScheme("dark");
  await capture(app, "/tmp/iui-screenshots/iu15-showcase-dark-phone.png");
});

test("Text tone applies to inline expressions and multi-block content", async () => {
  const app = await open("./primitive-text.tsx", { width: 1000, height: 2200 });
  await app.waitFor("text:Muted total: 5");
  await app.waitFor("text:Second paragraph.");
  await app.waitFor("text:Toned paragraph.");

  // Inline expression inherits the Text's own tone, not the outer surface tone.
  const mutedText = app.spanStyle("text:Plain muted");
  const mutedExpr = app.spanStyle("id:muted-expr >> text:5");
  expect(mutedExpr.color).toBe(mutedText.color);

  const primaryExpr = app.spanStyle("id:primary-expr >> text:5");
  expect(primaryExpr.color).toBe(app.spanStyle("text:Primary total: 5").color);
  expect(primaryExpr.color).not.toBe(mutedText.color);

  // Multi-block Text fallback keeps size/weight/tone and the surface tone.
  const single = app.spanStyle("text:Single paragraph.");
  const multi = app.spanStyle("text:Second paragraph.");
  expect(multi.color).toBe(single.color);
  expect(multi.fontSize).toBe(18);
  expect(multi.fontWeight).toBe(600);
  expect(app.spanStyle("text:Heading").color).toBe(single.color);

  const toned = app.spanStyle("text:Toned paragraph.");
  expect(toned.color).toBe(mutedText.color);
  expect(toned.fontSize).toBe(14);
  expect(toned.fontWeight).toBe(700);
  expect(app.spanStyle("text:Toned heading").color).toBe(mutedText.color);
});
