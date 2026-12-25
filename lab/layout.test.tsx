import { expect, open, test, type App } from "nsh/test";
import type { AccessibilityNode } from "nsh/test";
import { token } from "nsh";
import {
  BUILTIN_COMPONENT_NAMES,
  buildSystemPrompt,
  builtinSpecMap,
  builtinSpecs,
  checkAnswer,
  type Diagnostic,
} from "nsh-intelligent-ui";
import {
  cardSpec,
  layoutComponents,
  rowSpec,
} from "../src/ui/specs-layout";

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


function findAcc(
  node: AccessibilityNode | null,
  predicate: (entry: AccessibilityNode) => boolean,
): AccessibilityNode | undefined {
  if (node === null) return undefined;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findAcc(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

async function waitUntilLayout(
  app: App,
  predicate: () => boolean,
): Promise<void> {
  await app.waitUntil(predicate);
}

test("layout specs align with builtin specs, prompt and checkAnswer", () => {
  const map = builtinSpecMap();
  expect(cardSpec).toEqual(map.Card);
  expect(rowSpec).toEqual(map.Row);
  expect(Object.keys(layoutComponents).sort()).toEqual(["Card", "Row"]);
  const cardEntry = layoutComponents.Card as {
    spec: unknown;
    impl: unknown;
  };
  const rowEntry = layoutComponents.Row as { spec: unknown; impl: unknown };
  expect(cardEntry.spec).toEqual(map.Card);
  expect(rowEntry.spec).toEqual(map.Row);
  expect(typeof cardEntry.impl).toBe("function");
  expect(typeof rowEntry.impl).toBe("function");
  expect(cardSpec.children).toBe("blocks");
  expect(rowSpec.children).toBe("blocks");
  expect(BUILTIN_COMPONENT_NAMES).toContain("Card");
  expect(BUILTIN_COMPONENT_NAMES).toContain("Row");

  const good = checkAnswer(
    '<Row columns={2} gap={12} align="center" wrap><Card title="Summary" subtitle="This week" tone="primary">Body</Card><Card tone="muted" title="Other">More</Card></Row>',
  );
  expect(warningOrErrorCount(good.diagnostics)).toBe(0);
  expect(good.stats.valid).toBe(true);

  const bad = checkAnswer(
    '<Row columns="two" align="middle" class="flex" bogus="x"><Card tone="loud" style="color: red" title={42}>Hi</Card></Row>',
  );
  expect(hasCode(bad.diagnostics, "W_UNKNOWN_PROP")).toBe(true);
  expect(hasCode(bad.diagnostics, "W_PROP_TYPE")).toBe(true);
  expect(warningOrErrorCount(bad.diagnostics)).toBeGreaterThanOrEqual(2);

  const prompt = buildSystemPrompt({ specs: builtinSpecs() });
  expect(prompt).toContain("Tokenized surface card");
  expect(prompt).toContain("Side-by-side or grid layout");
  expect(prompt).toContain("Card");
  expect(prompt).toContain("Row");
});

test("Row lays out equal columns on desktop and stacks on narrow widths", async () => {
  const app = await open("./layout-basic.tsx", { width: 1000, height: 2400 });
  await app.waitFor("text:Left Card");
  await app.waitFor("text:Right Card");

  // Desktop: columns={2} puts cards side by side with equal widths.
  await waitUntilLayout(app, () => {
    const left = app.layout("id:card-left");
    const right = app.layout("id:card-right");
    return (
      left !== null &&
      right !== null &&
      right.x > left.x + 100 &&
      Math.abs(left.y - right.y) <= 2
    );
  });
  const left = layoutOf(app, "id:card-left");
  const right = layoutOf(app, "id:card-right");
  expect(Math.abs(left.width - right.width)).toBeLessThanOrEqual(4);
  expect(left.width).toBeGreaterThan(300);
  const colGap = gapBetween(left, right);
  expect(colGap).toBeGreaterThanOrEqual(12);
  expect(colGap).toBeLessThanOrEqual(20);

  // columns={3}: three equal columns on one line.
  const a3 = layoutOf(app, "id:col3-a");
  const b3 = layoutOf(app, "id:col3-b");
  const c3 = layoutOf(app, "id:col3-c");
  expect(b3.x).toBeGreaterThan(a3.x + 100);
  expect(c3.x).toBeGreaterThan(b3.x + 100);
  expect(Math.abs(a3.y - b3.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(b3.y - c3.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(a3.width - b3.width)).toBeLessThanOrEqual(4);
  expect(Math.abs(b3.width - c3.width)).toBeLessThanOrEqual(4);

  // columns={2} with four children forms a 2x2 grid with equal columns and
  // a vertical gap between the two rows.
  const g4a = layoutOf(app, "id:g4-a");
  const g4b = layoutOf(app, "id:g4-b");
  const g4c = layoutOf(app, "id:g4-c");
  const g4d = layoutOf(app, "id:g4-d");
  expect(g4b.x).toBeGreaterThan(g4a.x + 100);
  expect(Math.abs(g4a.y - g4b.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(g4a.x - g4c.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(g4b.x - g4d.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(g4c.y - g4d.y)).toBeLessThanOrEqual(2);
  expect(g4c.y).toBeGreaterThan(g4a.y + g4a.height + 10);
  expect(g4c.y - (g4a.y + g4a.height)).toBeGreaterThanOrEqual(12);
  expect(g4c.y - (g4a.y + g4a.height)).toBeLessThanOrEqual(20);
  expect(Math.abs(g4a.width - g4b.width)).toBeLessThanOrEqual(4);
  expect(Math.abs(g4a.width - g4c.width)).toBeLessThanOrEqual(4);
  expect(Math.abs(g4b.width - g4d.width)).toBeLessThanOrEqual(4);

  // Row inside a narrow container stacks from its own measured width, even
  // on a 1000pt-wide desktop viewport.
  const narrowBox = layoutOf(app, "id:narrow-box");
  expect(narrowBox.width).toBeLessThan(520);
  await waitUntilLayout(app, () => {
    const narrowA = app.layout("id:narrow-a");
    const narrowB = app.layout("id:narrow-b");
    return (
      narrowA !== null &&
      narrowB !== null &&
      narrowB.y > narrowA.y + 10 &&
      Math.abs(narrowA.x - narrowB.x) <= 2
    );
  });
  const narrowA = layoutOf(app, "id:narrow-a");
  const narrowB = layoutOf(app, "id:narrow-b");
  expect(Math.abs(narrowA.width - narrowB.width)).toBeLessThanOrEqual(4);
  expect(narrowB.y - (narrowA.y + narrowA.height)).toBeGreaterThanOrEqual(8);
  expect(narrowB.y - (narrowA.y + narrowA.height)).toBeLessThanOrEqual(16);

  // Numeric gap maps to points between columns.
  const gapA = layoutOf(app, "id:gap-a");
  const gapB = layoutOf(app, "id:gap-b");
  const wideGap = gapBetween(gapA, gapB);
  expect(wideGap).toBeGreaterThanOrEqual(28);
  expect(wideGap).toBeLessThanOrEqual(36);

  // Plain Row: flex row, align center and wrap.
  const flexA = layoutOf(app, "id:flex-a");
  const flexB = layoutOf(app, "id:flex-b");
  expect(flexB.x).toBeGreaterThan(flexA.x);
  expect(Math.abs(flexA.y - flexB.y)).toBeLessThanOrEqual(2);

  const tall = layoutOf(app, "id:align-tall");
  const short = layoutOf(app, "id:align-short");
  expect(
    Math.abs(
      tall.y + tall.height / 2 - (short.y + short.height / 2),
    ),
  ).toBeLessThanOrEqual(3);

  const wrapA = layoutOf(app, "id:wrap-a");
  const wrapB = layoutOf(app, "id:wrap-b");
  expect(wrapB.y).toBeGreaterThan(wrapA.y + 10);
  expect(Math.abs(wrapA.x - wrapB.x)).toBeLessThanOrEqual(2);

  // Invalid/edge columns fall back to a flex row without crashing.
  const invA = layoutOf(app, "id:inv-a");
  const invB = layoutOf(app, "id:inv-b");
  expect(invB.x).toBeGreaterThan(invA.x);
  expect(Math.abs(invA.y - invB.y)).toBeLessThanOrEqual(2);
  expect(gapBetween(invA, invB)).toBeLessThanOrEqual(1);

  const oneA = layoutOf(app, "id:one-a");
  const oneB = layoutOf(app, "id:one-b");
  expect(oneB.x).toBeGreaterThan(oneA.x);
  expect(Math.abs(oneA.y - oneB.y)).toBeLessThanOrEqual(2);
  expect(layoutOf(app, "id:row-zero")).not.toBeNull();
  expect(app.texts()).toContain("Zero content");

  // Phone width: multi-column rows stack vertically, x aligned.
  await app.setViewport(390, 844);
  await waitUntilLayout(app, () => {
    const leftPhone = app.layout("id:card-left");
    const rightPhone = app.layout("id:card-right");
    return (
      leftPhone !== null &&
      rightPhone !== null &&
      rightPhone.y > leftPhone.y + 10 &&
      Math.abs(leftPhone.x - rightPhone.x) <= 2
    );
  });
  const leftPhone = layoutOf(app, "id:card-left");
  const rightPhone = layoutOf(app, "id:card-right");
  expect(leftPhone.width).toBeGreaterThan(300);
  expect(Math.abs(leftPhone.width - rightPhone.width)).toBeLessThanOrEqual(4);
  const rowGapPhone = rightPhone.y - (leftPhone.y + leftPhone.height);
  expect(rowGapPhone).toBeGreaterThanOrEqual(12);
  expect(rowGapPhone).toBeLessThanOrEqual(20);

  const b3Phone = layoutOf(app, "id:col3-b");
  const a3Phone = layoutOf(app, "id:col3-a");
  expect(b3Phone.y).toBeGreaterThan(a3Phone.y + 10);
  expect(Math.abs(a3Phone.x - b3Phone.x)).toBeLessThanOrEqual(2);

  // Back to desktop width: columns return side by side.
  await app.setViewport(1000, 2400);
  await waitUntilLayout(app, () => {
    const leftAgain = app.layout("id:card-left");
    const rightAgain = app.layout("id:card-right");
    return (
      leftAgain !== null &&
      rightAgain !== null &&
      rightAgain.x > leftAgain.x + 100 &&
      Math.abs(leftAgain.y - rightAgain.y) <= 2
    );
  });

  const joined = app.texts().join("\n");
  expect(joined).not.toContain("E_COMPONENT_THREW");
});

test("Card renders title, subtitle, body, tones and nested components", async () => {
  const app = await open("./layout-basic.tsx", { width: 1000, height: 2400 });
  await app.waitFor("text:Default Card");
  await app.waitFor("text:Default subtitle");
  await app.waitFor("text:Default body bold and 5.");
  await app.waitFor("text:Muted Card");
  await app.waitFor("text:Primary Card");
  await app.waitFor("text:Destructive Card");
  await app.waitFor("text:Controls Card");
  await app.waitFor("text:Title only");
  await app.waitFor("text:Still here");
  await app.setColorScheme("light");

  // Surface: card background, border and radius from semantic tokens.
  const cardDefault = styleOf(app, "id:card-default");
  expect(cardDefault.backgroundColor).toBeTruthy();
  expect(cardDefault.borderWidths?.[0]).toBeGreaterThan(0);
  expect(cardDefault.cornerRadii?.[0]).toBeGreaterThan(0);

  const cardMuted = styleOf(app, "id:card-muted");
  const cardPrimary = styleOf(app, "id:card-primary");
  const cardDestructive = styleOf(app, "id:card-destructive");
  for (const style of [cardMuted, cardPrimary, cardDestructive]) {
    expect(style.backgroundColor).toBeTruthy();
    expect(style.borderWidths?.[0]).toBeGreaterThan(0);
    expect(style.cornerRadii?.[0]).toBeGreaterThan(0);
  }
  const backgrounds = [
    cardDefault.backgroundColor,
    cardMuted.backgroundColor,
    cardPrimary.backgroundColor,
    cardDestructive.backgroundColor,
  ];
  expect(new Set(backgrounds).size).toBe(4);

  // Title is semibold and larger than the muted subtitle.
  const titleStyle = app.spanStyle("text:Default Card");
  const subtitleStyle = app.spanStyle("text:Default subtitle");
  const bodyStyle = app.spanStyle("text:Default body bold and 5.");
  expect(titleStyle.fontWeight).toBe(600);
  expect(subtitleStyle.fontWeight).toBe(400);
  expect(titleStyle.fontSize).toBeGreaterThan(subtitleStyle.fontSize);
  expect(subtitleStyle.color).not.toBe(titleStyle.color);
  expect(bodyStyle.color).toBe(titleStyle.color);

  // Primary tone: title, subtitle, body and nested custom Text inherit the
  // primary foreground token.
  const primaryFg = token("primary-foreground");
  expect(app.spanStyle("text:Primary Card").color).toBe(primaryFg);
  expect(app.spanStyle("text:Primary subtitle").color).toBe(primaryFg);
  expect(app.spanStyle("text:Primary body.").color).toBe(primaryFg);
  expect(app.spanStyle("text:Nested primary text").color).toBe(primaryFg);
  expect(app.spanStyle("text:Primary Card").color).not.toBe(
    app.spanStyle("text:Default Card").color,
  );
  expect(app.spanStyle("text:Destructive body.").color).toBe(primaryFg);

  // Muted body uses the foreground token for body contrast on bg-muted.
  expect(app.spanStyle("text:Muted body.").color).toBe(token("foreground"));

  // Dark scheme: primary title, subtitle, body, nested custom Text and
  // destructive body stay consistent with each other and differ from the
  // default card, independent of the light token values above.
  await app.setColorScheme("dark");
  const darkPrimaryTitle = app.spanStyle("text:Primary Card").color;
  expect(app.spanStyle("text:Primary subtitle").color).toBe(darkPrimaryTitle);
  expect(app.spanStyle("text:Primary body.").color).toBe(darkPrimaryTitle);
  expect(app.spanStyle("text:Nested primary text").color).toBe(
    darkPrimaryTitle,
  );
  expect(app.spanStyle("text:Destructive body.").color).toBe(darkPrimaryTitle);
  expect(darkPrimaryTitle).not.toBe(
    app.spanStyle("text:Default Card").color,
  );
  expect(app.spanStyle("text:Default body bold and 5.").color).toBe(
    app.spanStyle("text:Default Card").color,
  );
  expect(app.spanStyle("text:Muted body.").color).toBe(
    app.spanStyle("text:Default body bold and 5.").color,
  );
  await app.setColorScheme("light");

  // Nested Box and controls inside Card share the answer runtime.
  const innerA = layoutOf(app, "id:inner-a");
  const innerB = layoutOf(app, "id:inner-b");
  expect(innerB.x).toBeGreaterThan(innerA.x);
  expect(Math.abs(innerA.y - innerB.y)).toBeLessThanOrEqual(2);

  await app.press("label:Bump");
  await app.waitFor("text:Pressed: 1");
  await app.press("label:Bump");
  await app.waitFor("text:Pressed: 2");
  await app.press("label:Custom");
  await app.waitFor("text:Custom: 1");
  expect(
    findAcc(
      app.accessibility(),
      (node) => node.role === "button" && node.name === "Bump",
    ),
  ).toBeDefined();

  // Zero-prop Card renders a coherent empty surface; title-only shows title.
  const empty = styleOf(app, "id:card-empty");
  expect(empty.backgroundColor).toBeTruthy();
  expect(empty.borderWidths?.[0]).toBeGreaterThan(0);
  expect(layoutOf(app, "id:card-empty").height).toBeGreaterThan(0);
  expect(layoutOf(app, "id:card-title-only").height).toBeGreaterThan(0);

  // Invalid tone/attrs degrade to default surface; diagnostics are reported.
  const bad = styleOf(app, "id:card-bad");
  expect(bad.backgroundColor).toBe(cardDefault.backgroundColor);
  const joined = app.texts().join("\n");
  expect(joined).toContain("W_UNKNOWN_PROP");
  expect(joined).toContain("W_PROP_TYPE");
  expect(joined).not.toContain("E_COMPONENT_THREW");
  expect(joined).not.toContain("42");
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

test("captures light/dark desktop and phone layout screenshots", async () => {
  const app = await open("./layout-showcase.tsx", {
    width: 1000,
    height: 1100,
  });
  await app.waitFor("text:Weekly Overview");
  await app.waitFor("text:Seattle");
  await app.waitFor("text:Portland");

  const seaDesktop = layoutOf(app, "id:card-sea");
  const pdxDesktop = layoutOf(app, "id:card-pdx");
  expect(pdxDesktop.x).toBeGreaterThan(seaDesktop.x + 100);
  expect(Math.abs(seaDesktop.y - pdxDesktop.y)).toBeLessThanOrEqual(2);

  await app.setColorScheme("light");
  const lightCard = styleOf(app, "id:card-sea").backgroundColor;
  await capture(app, "/tmp/iui-screenshots/iu11-showcase-light-desktop.png");
  await app.setColorScheme("dark");
  const darkCard = styleOf(app, "id:card-sea").backgroundColor;
  expect(lightCard).toBeTruthy();
  expect(darkCard).toBeTruthy();
  expect(darkCard).not.toBe(lightCard);
  await capture(app, "/tmp/iui-screenshots/iu11-showcase-dark-desktop.png");

  await app.setViewport(390, 844);
  await waitUntilLayout(app, () => {
    const sea = app.layout("id:card-sea");
    const pdx = app.layout("id:card-pdx");
    return (
      sea !== null &&
      pdx !== null &&
      pdx.y > sea.y + 10 &&
      Math.abs(sea.x - pdx.x) <= 2
    );
  });
  await app.setColorScheme("light");
  await capture(app, "/tmp/iui-screenshots/iu11-showcase-light-phone.png");
  await app.setColorScheme("dark");
  await capture(app, "/tmp/iui-screenshots/iu11-showcase-dark-phone.png");
});
