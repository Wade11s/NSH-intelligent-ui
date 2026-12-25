import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App, LayoutTreeNode } from "nsh/test";
import { builtinSpecMap } from "nsh-intelligent-ui";
import { createInputSubmitGuard } from "../src/ui/input";
import {
  buttonSpec,
  checkboxSpec,
  inputComponents,
  inputSpec,
  selectSpec,
  sliderSpec,
  switchSpec,
} from "../src/ui/specs-inputs";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function readField(app: App, key: string): string {
  const text =
    app.texts().find((entry) => entry.includes(`${key}=`)) ?? "";
  const match = text.match(new RegExp(`(?:^|[ |])${key}=([^ |]*)`));
  return match === null ? "" : match[1];
}

function findNode(
  node: AccessibilityNode | null,
  predicate: (entry: AccessibilityNode) => boolean,
): AccessibilityNode | undefined {
  if (node === null) return undefined;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findNode(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

function accByRole(
  app: App,
  role: string,
  name: string,
): AccessibilityNode | undefined {
  return findNode(
    app.accessibility(),
    (node) =>
      node.role === role && (node.name === name || node.label === name),
  );
}

function accByName(app: App, name: string): AccessibilityNode | undefined {
  return findNode(
    app.accessibility(),
    (node) => node.name === name || node.label === name,
  );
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

async function saveShot(app: App, path: string): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("real platform")) return false;
    throw error;
  }
}

test("input specs align with builtin specs and registration map", () => {
  const builtin = builtinSpecMap();
  const specs = [
    ["Slider", sliderSpec],
    ["Switch", switchSpec],
    ["Checkbox", checkboxSpec],
    ["Input", inputSpec],
    ["Select", selectSpec],
    ["Button", buttonSpec],
  ] as const;
  for (const [name, spec] of specs) {
    expect(spec).toEqual(builtin[name]);
  }
  expect(Object.keys(inputComponents)).toEqual([
    "Slider",
    "Switch",
    "Checkbox",
    "Input",
    "Select",
    "Button",
  ]);
  for (const name of Object.keys(inputComponents)) {
    const entry = inputComponents[name];
    expect(entry.spec).toEqual(builtin[name]);
    expect(typeof entry.impl).toBe("function");
  }
});

test("bind controls initialize, update state and expose accessible roles", async () => {
  const app = await open("./input-bind.tsx");
  await app.waitFor("label:Bagels");
  await waitTextContains(app, "bagels=3");
  expect(readField(app, "notifications")).toBe("false");
  expect(readField(app, "agree")).toBe("false");
  expect(readField(app, "name")).toBe("");
  expect(readField(app, "city")).toBe("seattle");
  expect(readField(app, "pressed")).toBe("");
  expect(readField(app, "submitted")).toBe("");
  expect(app.texts()).toContain("Bagels: 3");
  expect(app.texts()).toContain("Only important updates.");

  const slider = accByRole(app, "adjustable", "Bagels");
  expect(slider?.value).toBe("3");
  expect(accByRole(app, "switch", "Notifications")?.checked).toBe("false");
  expect(accByRole(app, "checkbox", "Agree to terms")?.checked).toBe("false");
  const combobox = accByRole(app, "combobox", "City");
  expect(combobox?.value).toBe("Seattle");
  expect(combobox?.expanded).toBe(false);
  expect(accByRole(app, "button", "Save")?.disabled).toBe(false);
  expect(accByName(app, "Name")?.name).toBe("Name");

  await app.press("label:Agree to terms");
  await waitTextContains(app, "agree=true");
  expect(accByRole(app, "checkbox", "Agree to terms")?.checked).toBe("true");
  await app.press("label:Agree to terms");
  await waitTextContains(app, "agree=false");

  await app.press("label:Notifications");
  await waitTextContains(app, "notifications=true");
  expect(accByRole(app, "switch", "Notifications")?.checked).toBe("true");

  await app.press("label:Save");
  await waitTextContains(app, "pressed=1");
  await app.press("label:Save");
  await waitTextContains(app, "pressed=2");

  await app.type("label:Name", "Ada");
  await waitTextContains(app, "name=Ada");
  expect(app.value("label:Name")).toBe("Ada");
  await app.submit("label:Name");
  await waitTextContains(app, "submitted=1");

  await app.drag("label:Bagels", { x: 80 }, { hold: 0 });
  await app.waitUntil(() => readField(app, "bagels") !== "3");
  const dragged = Number(readField(app, "bagels"));
  expect(dragged).toBeGreaterThan(3);
  expect(accByRole(app, "adjustable", "Bagels")?.value).toBe(String(dragged));

  await app.press("label:City");
  await waitTextContains(app, "Portland");
  expect(accByRole(app, "combobox", "City")?.expanded).toBe(true);
  expect(accByRole(app, "listbox", "Seattle Portland Vancouver")).toBeDefined();
  await app.press("text:Portland");
  await waitTextContains(app, "city=portland");
  expect(app.shows("role:listbox")).toBe(false);
  const updated = accByRole(app, "combobox", "City");
  expect(updated?.value).toBe("Portland");
  expect(updated?.expanded).toBe(false);
  expect(app.texts().some((text) => /^[WE]_/.test(text))).toBe(false);
});

test("explicit value/onChange actions update state for every control", async () => {
  const app = await open("./input-explicit.tsx");
  await app.waitFor("label:Level");
  await waitTextContains(app, "level= |");
  expect(readField(app, "level")).toBe("");
  expect(readField(app, "dark")).toBe("");
  expect(readField(app, "terms")).toBe("");
  expect(readField(app, "email")).toBe("");
  expect(readField(app, "city")).toBe("");
  expect(readField(app, "ran")).toBe("");
  expect(app.texts()).toContain("0%");
  expect(app.texts()).toContain("Pick a city");

  await app.press("label:Dark mode");
  await waitTextContains(app, "dark=true");
  await app.press("label:Accept terms");
  await waitTextContains(app, "terms=true");

  await app.type("label:Email", "ada@example.com");
  await waitTextContains(app, "email=ada@example.com");
  expect(app.value("label:Email")).toBe("ada@example.com");
  await app.submit("label:Email");
  await waitTextContains(app, "submitted=true");

  await app.press("label:Run");
  await waitTextContains(app, "ran=true");

  await app.drag("label:Level", { x: 60 }, { hold: 0 });
  await app.waitUntil(() => readField(app, "level") !== "");
  expect(Number(readField(app, "level"))).toBeGreaterThan(0);

  await app.press("label:City");
  await app.press("text:Portland");
  await waitTextContains(app, "city=portland");
  expect(app.texts()).toContain("Portland");
  expect(app.texts().some((text) => /^[WE]_/.test(text))).toBe(false);
});

test("keyboard navigation operates every control", async () => {
  const app = await open("./input-bind.tsx", { platform: "macos" });
  await app.waitFor("label:Bagels");

  await app.keyboard.press("Tab");
  await app.keyboard.press("ArrowRight");
  await waitTextContains(app, "bagels=4");
  await app.keyboard.press("ArrowLeft");
  await waitTextContains(app, "bagels=3");

  await app.keyboard.press("Tab");
  await app.keyboard.press("Space");
  await waitTextContains(app, "notifications=true");

  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await waitTextContains(app, "agree=true");

  await app.keyboard.press("Tab");
  await app.type("Name", "Ada");
  await waitTextContains(app, "name=Ada");

  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await app.waitFor("role:listbox");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("role:listbox"));
  expect(readField(app, "city")).toBe("seattle");

  await app.keyboard.press("Enter");
  await app.waitFor("role:listbox");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("Enter");
  await waitTextContains(app, "city=portland");
  expect(app.shows("role:listbox")).toBe(false);

  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await waitTextContains(app, "pressed=1");
  await app.keyboard.press("Space");
  await waitTextContains(app, "pressed=2");
});

test("CJK composition does not submit prematurely and commits normally", async () => {
  const app = await open("./input-bind.tsx", { clock: {} });
  await app.waitFor("label:Name");

  await app.compose("label:Name", "nihao");
  expect(app.value("label:Name")).toBe("");
  await app.submit("label:Name");
  expect(readField(app, "submitted")).toBe("");
  expect(app.value("label:Name")).toBe("");

  await app.compose("label:Name", "");
  await app.submit("label:Name");
  await waitTextContains(app, "submitted=1");

  await app.compose("label:Name", "nihao");
  await app.compose("label:Name", "");
  await app.type("label:Name", "Ada");
  await waitTextContains(app, "name=Ada");
  await app.submit("label:Name");
  await waitTextContains(app, "submitted=2");
  expect(app.value("label:Name")).toBe("Ada");
});

test("disabled and busy controls refuse interaction; tones and busy expressions work", async () => {
  const app = await open("./input-states.tsx", { height: 1800 });
  await app.waitFor("label:Disabled slider");

  for (const label of [
    "Disabled slider",
    "Disabled switch",
    "Disabled checkbox",
    "Disabled button",
    "Busy button",
  ]) {
    expect(app.enabled(`label:${label}`)).toBe(false);
    await expect(app.press(`label:${label}`)).rejects.toMatchObject({
      code: "ERR_NSH_TEST_DISABLED",
    });
  }
  expect(readField(app, "disSlider")).toBe("5");
  expect(readField(app, "disSwitch")).toBe("true");
  expect(readField(app, "disCheck")).toBe("false");
  expect(readField(app, "disabledPressed")).toBe("");
  expect(readField(app, "busyPressed")).toBe("");

  const disabledSliderStyle = app.viewStyle("label:Disabled slider");
  expect(disabledSliderStyle?.effectiveOpacity ?? 1).toBeLessThan(1);

  const busyNode = accByRole(app, "button", "Busy button");
  expect(busyNode?.busy).toBe(true);
  expect(busyNode?.disabled).toBe(true);
  expect(accByRole(app, "progressbar", "Busy button in progress")).toBeDefined();

  await app.press("label:Toggle busy");
  await waitTextContains(app, "busyOn=true");
  expect(app.enabled("label:Now busy")).toBe(false);
  expect(app.enabled("label:Expr disabled")).toBe(false);
  expect(accByRole(app, "progressbar", "Now busy in progress")).toBeDefined();
  await expect(app.press("label:Now busy")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  await expect(app.press("label:Expr disabled")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  expect(readField(app, "latePressed")).toBe("");
  expect(readField(app, "exprPressed")).toBe("");

  await app.press("label:Secondary");
  await waitTextContains(app, "secondaryPressed=true");
  await app.press("label:Ghost");
  await waitTextContains(app, "ghostPressed=true");
  await app.press("label:Danger");
  await waitTextContains(app, "dangerPressed=true");
  expect(app.texts().some((text) => /^[WE]_/.test(text))).toBe(false);
});

test("edge cases degrade gracefully without throwing", async () => {
  const app = await open("./input-edge.tsx", { height: 1800 });
  await app.waitFor("text:Component \"Slider\" needs \"label\"");
  await app.waitFor("text:Component \"Select\" needs \"options\"");
  await app.waitFor("text:Component \"Button\" needs \"onPress\"");

  const texts = app.texts();
  for (const label of [
    "Slider",
    "Switch",
    "Checkbox",
    "Input",
    "Select",
    "Button",
    "Select an option",
    "Zero disabled select",
  ]) {
    expect(texts).toContain(label);
  }
  expect(texts.join("\n")).not.toContain("This interactive content is unavailable");

  await app.press("label:Bad options");
  await waitTextContains(app, "No options");
  await app.keyboard.press("Escape");
  await app.waitUntil(
    () => !app.texts().some((text) => text.includes("No options")),
  );

  await app.press("label:Mixed options");
  for (const title of ["alpha", "beta", "Gamma", "42"]) {
    await waitTextContains(app, title);
  }
  await app.press("text:Gamma");
  await waitTextContains(app, "mixed=gamma");

  await app.type("label:Input", "hello");
  expect(app.value("label:Input")).toBe("hello");

  expect(app.enabled("label:Zero disabled select")).toBe(false);
  await expect(app.press("label:Zero disabled select")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
});

test("throwing control override stays contained by the node ErrorBoundary", async () => {
  const app = await open("./input-throw.tsx", { height: 1200 });
  await app.waitFor("text:Before boom.");
  await app.waitFor("text:After boom.");
  await app.waitFor("text:This interactive content is unavailable");
  await waitTextContains(app, "E_COMPONENT_THREW");
  const fallbacks = app
    .texts()
    .filter((text) => text === "This interactive content is unavailable");
  expect(fallbacks).toHaveLength(1);
  expect(app.texts().join("\n")).not.toContain("boom from control override");

  await app.drag("label:Alive", { x: 50 }, { hold: 0 });
  await app.waitUntil(() => readField(app, "ok") !== "4");
  expect(Number(readField(app, "ok"))).toBeGreaterThan(4);
});

test("layouts meet phone target sizes and screenshots capture both schemes", async () => {
  const app = await open("./input-screens.tsx", {
    width: 960,
    height: 1200,
  });
  await app.waitFor("label:Bagel radius");
  await waitTextContains(app, "50%");

  await app.setColorScheme("light");
  await saveShot(app, "/tmp/iui-screenshots/iu12-desktop-light.png");
  await app.setColorScheme("dark");
  await saveShot(app, "/tmp/iui-screenshots/iu12-desktop-dark.png");

  await app.setViewport(390, 844);
  await app.setColorScheme("light");
  await saveShot(app, "/tmp/iui-screenshots/iu12-phone-light.png");
  await app.setColorScheme("dark");
  await saveShot(app, "/tmp/iui-screenshots/iu12-phone-dark.png");

  for (const label of [
    "Notifications",
    "I agree to the terms",
    "Name",
    "City",
    "Save",
  ]) {
    const frame = app.layout(`label:${label}`);
    expect(frame).not.toBeNull();
    expect(frame?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const thumb = app.layout("label:Bagel radius");
  expect(thumb).not.toBeNull();
  if (thumb !== null) {
    try {
      const centerX = thumb.x + thumb.width / 2;
      const centerY = thumb.y + thumb.height / 2;
      expect(hasContainerAt(app.layoutTree(), centerX, centerY, 44, 200)).toBe(
        true,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("unsupported")) throw error;
    }
  }
});

test("IME guard clears suppressed submit after composition end without submit", async () => {
  // compositionEnd -> onKeyPress("Enter") with no onSubmit (candidate commit)
  // must not latch suppression into a later genuine Enter submit.
  const candidateCommit = createInputSubmitGuard();
  candidateCommit.composition(true);
  expect(candidateCommit.shouldSubmit()).toBe(false);
  candidateCommit.composition(false);
  candidateCommit.keyPress("Enter");
  await new Promise<void>((resolve) => {
    setTimeout(() => resolve(), 10);
  });
  expect(candidateCommit.shouldSubmit()).toBe(true);
  candidateCommit.dispose();

  // Same-step composition-end Enter submit is still suppressed.
  const composingSubmit = createInputSubmitGuard();
  composingSubmit.composition(true);
  composingSubmit.composition(false);
  composingSubmit.keyPress("Enter");
  expect(composingSubmit.shouldSubmit()).toBe(false);
  composingSubmit.dispose();

  // A normal (non-composing) change also clears any pending suppression.
  const afterChange = createInputSubmitGuard();
  afterChange.composition(true);
  afterChange.composition(false);
  afterChange.keyPress("Enter");
  afterChange.change();
  expect(afterChange.shouldSubmit()).toBe(true);
  afterChange.dispose();
});

test("keyboard focus renders a visible focus-visible ring on controls", async () => {
  const app = await open("./input-bind.tsx", { platform: "macos" });
  await app.waitFor("label:Bagels");
  expect(app.viewStyle("label:Notifications")?.boxShadow ?? []).toHaveLength(0);

  await app.keyboard.press("Tab");
  expect((app.viewStyle("label:Bagels")?.boxShadow ?? []).length).toBeGreaterThan(0);

  await app.keyboard.press("Tab");
  expect(
    (app.viewStyle("label:Notifications")?.boxShadow ?? []).length,
  ).toBeGreaterThan(0);

  await app.keyboard.press("Tab");
  expect(
    (app.viewStyle("label:Agree to terms")?.boxShadow ?? []).length,
  ).toBeGreaterThan(0);

  await app.keyboard.press("Tab");
  expect((app.viewStyle("label:Name")?.boxShadow ?? []).length).toBeGreaterThan(
    0,
  );

  await app.keyboard.press("Tab");
  expect((app.viewStyle("label:City")?.boxShadow ?? []).length).toBeGreaterThan(
    0,
  );

  await app.keyboard.press("Tab");
  expect((app.viewStyle("label:Save")?.boxShadow ?? []).length).toBeGreaterThan(
    0,
  );
});
