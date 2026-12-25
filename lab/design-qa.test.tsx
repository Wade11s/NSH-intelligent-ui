import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App, LayoutTreeNode } from "nsh/test";
import {
  BUILTIN_COMPONENT_NAMES,
  ButtonImpl,
  builtinComponents,
  builtinSpecMap,
} from "nsh-intelligent-ui";
import {
  BoxImpl as UiBoxImpl,
  builtinComponents as uiBuiltinComponents,
} from "nsh-intelligent-ui/ui";
import { BOX_TRANSITION_CLASS } from "../src/ui/box";
import { BUTTON_BASE_CLASS } from "../src/ui/button";
import { CARD_TRANSITION_CLASS } from "../src/ui/card";
import { selectPopupClasses } from "../src/ui/select";
import { switchGeometry } from "../src/ui/switch";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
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

function readField(app: App, key: string): string {
  const text =
    app.texts().find((entry) => entry.includes(`${key}=`)) ?? "";
  const match = text.match(new RegExp(`(?:^|[ |])${key}=([^ |]*)`));
  return match === null ? "" : match[1];
}

function focusRingVisible(app: App, selector: string): boolean {
  return (app.viewStyle(selector)?.boxShadow ?? []).length > 0;
}

async function waitForFocusRing(app: App, selector: string): Promise<void> {
  await app.waitUntil(() => focusRingVisible(app, selector));
}

test("default built-in registration covers all 16 components and ui barrel exports", () => {
  const map = builtinComponents();
  expect(Object.keys(map)).toEqual([...BUILTIN_COMPONENT_NAMES]);
  const specs = builtinSpecMap();
  for (const name of BUILTIN_COMPONENT_NAMES) {
    const entry = map[name] as { spec: unknown; impl: unknown };
    expect(entry.spec).toEqual(specs[name]);
    expect(typeof entry.impl).toBe("function");
  }
  expect(builtinComponents()).not.toBe(map);
  expect(uiBuiltinComponents).toBe(builtinComponents);
  expect(typeof ButtonImpl).toBe("function");
  expect(typeof UiBoxImpl).toBe("function");
});

test("all 16 built-ins render by default with no unknown-component diagnostics", async () => {
  const app = await open("./design-all.tsx", { width: 1100, height: 2400 });
  await app.waitFor("text:Primitive text");
  await app.waitFor("text:Card title");
  await waitTextContains(app, "Card body with markdown");
  await app.waitFor("text:Temperature");
  await app.waitFor("label:Radius");
  await app.waitFor("text:Draft one");
  await app.waitFor("label:Canvas sample");

  expect(accByRole(app, "adjustable", "Radius")).toBeDefined();
  expect(accByRole(app, "switch", "Notifications")).toBeDefined();
  expect(accByRole(app, "checkbox", "Agree to terms")).toBeDefined();
  expect(accByName(app, "Name")).toBeDefined();
  expect(accByRole(app, "combobox", "City")).toBeDefined();
  expect(accByRole(app, "button", "Save")).toBeDefined();
  expect(accByRole(app, "progressbar", "Goal")).toBeDefined();
  expect(accByRole(app, "image", "Sales (bar chart)")).toBeDefined();
  expect(accByRole(app, "image", "Canvas sample")).toBeDefined();
  await app.waitUntil(
    () =>
      accByName(app, "Loopback sample") !== undefined ||
      app.texts().some((text) => text.includes("Image unavailable: Loopback sample")),
  );
  expect(
    accByName(app, "Loopback sample") !== undefined ||
      app.texts().some((text) => text.includes("Image unavailable: Loopback sample")),
  ).toBe(true);
  expect(app.layout("id:all-box")).not.toBeNull();
  expect(app.layout("id:all-card")).not.toBeNull();
  expect(app.layout("id:all-row")).not.toBeNull();

  const joined = app.texts().join("\n");
  expect(joined).not.toContain("W_UNKNOWN_COMPONENT");
  expect(joined).not.toMatch(/\b[WE]_[A-Z_]+\b/);
});

test("host plain function override keeps built-in Button spec validation", async () => {
  const app = await open("./design-override.tsx", { width: 900, height: 900 });
  await app.waitFor("text:Custom button: Override button");
  await app.waitFor("text:Component \"Button\" needs \"onPress\"");
  await app.waitFor("text:Built-in body");
  expect(app.texts()).not.toContain("Custom button: Missing action");
  expect(accByName(app, "custom:Override button")).toBeDefined();
});

test("host full registration overrides built-in Card and adds a custom component", async () => {
  const app = await open("./design-custom.tsx", { width: 900, height: 900 });
  await app.waitFor("text:Host card: Replaced");
  await app.waitFor("text:Host body");
  await app.waitFor("text:Badge: New");
  await app.waitFor("label:Save");
  expect(accByRole(app, "button", "Save")).toBeDefined();
  expect(accByName(app, "Host card")).toBeDefined();
  expect(accByName(app, "Badge New")).toBeDefined();
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("W_UNKNOWN_COMPONENT");
});

test("default form controls traverse by Tab with visible focus rings and keyboard operation", async () => {
  const app = await open("./design-inputs.tsx", {
    platform: "macos",
    width: 900,
    height: 1400,
  });
  await app.waitFor("label:Bagel radius");
  await waitTextContains(app, "radius=4");
  expect(focusRingVisible(app, "label:Notifications")).toBe(false);

  // Slider: focus ring + arrow keys.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Bagel radius");
  await app.keyboard.press("ArrowRight");
  await waitTextContains(app, "radius=5");

  // Percent slider.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Opacity");

  // Switch: Space toggles.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Notifications");
  await app.keyboard.press("Space");
  await waitTextContains(app, "alerts=true");

  // Checkbox: Enter toggles.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Agree to terms");
  await app.keyboard.press("Enter");
  await waitTextContains(app, "agree=true");

  // Input: typing updates bound state.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Name");
  await app.clear("label:Name");
  await app.type("label:Name", "Ada Lovelace");
  await waitTextContains(app, "name=Ada Lovelace");

  // Select: Enter opens, Escape closes, arrows choose.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:City");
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

  // Button row: Enter and Space activate; every button shows a focus ring.
  await app.keyboard.press("Tab");
  await waitForFocusRing(app, "label:Save");
  await app.keyboard.press("Enter");
  await waitTextContains(app, "pressed=1");
  await app.keyboard.press("Space");
  await waitTextContains(app, "pressed=2");
  for (const label of ["Cancel", "Delete", "Ghost"]) {
    await app.keyboard.press("Tab");
    await waitForFocusRing(app, `label:${label}`);
  }
});

test("reduced motion mode keeps default controls operable", async () => {
  const reduced = await open("./design-motion.tsx", {
    platform: "macos",
    reducedMotion: true,
    width: 900,
    height: 1000,
  });
  await reduced.waitFor("text:Reduced motion: on");
  await reduced.waitFor("label:Notifications");
  await reduced.press("label:Notifications");
  await reduced.press("label:City");
  await reduced.waitFor("role:listbox");
  await reduced.press("text:Portland");
  await reduced.waitUntil(() => !reduced.shows("role:listbox"));
  await reduced.press("label:Save");
  expect(reduced.texts().some((text) => /^[WE]_/.test(text))).toBe(false);

  const normal = await open("./design-motion.tsx", {
    platform: "macos",
    reducedMotion: false,
    width: 900,
    height: 1000,
  });
  await normal.waitFor("text:Reduced motion: off");
  await normal.waitFor("label:City");
  await normal.press("label:City");
  await normal.waitFor("role:listbox");
  await normal.keyboard.press("Escape");
  await normal.waitUntil(() => !normal.shows("role:listbox"));
});

test("loading, empty, error and disabled states render accessibly without crashing", async () => {
  const metrics = await open("./design-states-a.tsx", {
    width: 1000,
    height: 1400,
  });
  await metrics.waitFor("text:Loading metric");
  await metrics.waitFor("text:Error metric");
  await waitTextContains(metrics, "Loading…");
  await waitTextContains(metrics, "Unavailable");
  expect(accByRole(metrics, "progressbar", "Complete progress")).toBeDefined();
  expect(
    metrics.texts().filter((text) => text === "Unavailable").length,
  ).toBeGreaterThanOrEqual(3);
  expect(metrics.texts().join("\n")).not.toContain("E_COMPONENT_THREW");

  const dataStates = await open("./design-states-b.tsx", {
    width: 1000,
    height: 1600,
  });
  await dataStates.waitFor("text:Loading chart");
  await dataStates.waitFor("text:Empty chart");
  await dataStates.waitFor("text:No data yet");
  await dataStates.waitFor("text:Error chart");
  await dataStates.waitFor("text:Chart unavailable");
  await waitTextContains(dataStates, "Loading diff…");
  await waitTextContains(dataStates, "Diff unavailable");
  expect(dataStates.texts().join("\n")).not.toContain("E_COMPONENT_THREW");

  const controls = await open("./design-states-controls.tsx", {
    width: 1000,
    height: 1600,
  });
  await controls.waitFor("label:Disabled slider");
  await controls.waitFor("label:Busy button");
  for (const label of [
    "Disabled slider",
    "Disabled switch",
    "Disabled checkbox",
    "Disabled city",
    "Disabled button",
    "Busy button",
  ]) {
    expect(controls.enabled(`label:${label}`)).toBe(false);
  }
  const busyNode = accByRole(controls, "button", "Busy button");
  expect(busyNode?.busy).toBe(true);
  expect(busyNode?.disabled).toBe(true);
  expect(accByRole(controls, "progressbar", "Busy button in progress")).toBeDefined();
  expect(controls.texts().join("\n")).not.toContain("E_COMPONENT_THREW");

  const media = await open("./design-diff-image.tsx", {
    width: 1000,
    height: 1400,
  });
  await media.waitFor("text:Draft one");
  await media.waitFor("text:Draft two");
  await media.waitFor("text:Image unavailable: Blocked host");
  await media.waitFor("text:Image unavailable: Empty image");
  await waitTextContains(media, "Loading image…");
  expect(media.texts().join("\n")).not.toContain("E_COMPONENT_THREW");
});

test("motion token classes and reduced-motion gates are configured", () => {
  expect(BOX_TRANSITION_CLASS).toContain("transition-colors");
  expect(BOX_TRANSITION_CLASS).toContain("duration-200");
  expect(BOX_TRANSITION_CLASS).toContain("ease-out");
  expect(BOX_TRANSITION_CLASS).toContain("motion-reduce:transition-none");
  expect(CARD_TRANSITION_CLASS).toBe(BOX_TRANSITION_CLASS);
  expect(BUTTON_BASE_CLASS).toContain("transition-all");
  expect(BUTTON_BASE_CLASS).toContain("duration-150");
  expect(BUTTON_BASE_CLASS).toContain("active:scale-[0.97]");
  expect(BUTTON_BASE_CLASS).toContain("motion-reduce:transition-none");
  expect(BUTTON_BASE_CLASS).toContain("motion-reduce:active:scale-100");

  const reduced = selectPopupClasses(true);
  expect(reduced.popupStartingClass).toBeNull();
  expect(reduced.popupClass).not.toContain("transition-all");
  const normal = selectPopupClasses(false);
  expect(normal.popupStartingClass).toBe("opacity-0 scale-95");
  expect(normal.popupClass).toContain("transition-all");
  expect(normal.popupClass).toContain("duration-150");
  expect(normal.popupClass).toContain("ease-out");
  expect(normal.popupClass).toContain("motion-reduce:transition-none");
});

test("checked Switch and Checkbox render enabled with symmetric Switch thumb insets", async () => {
  const app = await open("./design-checked.tsx", { width: 900, height: 900 });
  await app.waitFor("label:Notifications");
  await app.waitFor("label:Agree to terms");
  expect(accByRole(app, "switch", "Notifications")?.checked).toBe("true");
  expect(accByRole(app, "checkbox", "Agree to terms")?.checked).toBe("true");
  expect(app.enabled("label:Notifications")).toBe(true);
  expect(app.enabled("label:Agree to terms")).toBe(true);
  expect(accByRole(app, "switch", "Locked notifications")?.checked).toBe("true");
  expect(accByRole(app, "checkbox", "Locked agreement")?.checked).toBe("true");
  expect(app.enabled("label:Locked notifications")).toBe(false);
  expect(app.enabled("label:Locked agreement")).toBe(false);

  const geometry = switchGeometry();
  expect(geometry.horizontalSymmetric).toBe(true);
  expect(geometry.verticalSymmetric).toBe(true);
  expect(geometry.uncheckedLeftInset).toBe(2);
  expect(geometry.checkedRightInset).toBe(2);
  expect(geometry.topInset).toBe(2);
  expect(geometry.bottomInset).toBe(2);

  // Layout boxes on headless: track 44x24, 20x20 thumb inset 2pt on every
  // side (border 1pt + 1pt margin); checked travel 20pt keeps right inset 2.
  try {
    const tracks: LayoutTreeNode[] = [];
    const collect = (nodes: readonly LayoutTreeNode[]): void => {
      for (const node of nodes) {
        if (node.frame.width === 44 && node.frame.height === 24) {
          tracks.push(node);
        }
        collect(node.children);
      }
    };
    collect(app.layoutTree());
    expect(tracks.length).toBe(2);
    for (const track of tracks) {
      let thumb: LayoutTreeNode | undefined;
      const findThumb = (nodes: readonly LayoutTreeNode[]): void => {
        for (const node of nodes) {
          if (node.frame.width === 20 && node.frame.height === 20) {
            thumb = node;
            return;
          }
          findThumb(node.children);
          if (thumb !== undefined) return;
        }
      };
      findThumb(track.children);
      expect(thumb).toBeDefined();
      if (thumb === undefined) continue;
      expect(thumb.frame.x - track.frame.x).toBe(2);
      expect(thumb.frame.y - track.frame.y).toBe(2);
      expect(
        track.frame.y + track.frame.height - (thumb.frame.y + thumb.frame.height),
      ).toBe(2);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !message.includes("headless") &&
      !message.includes("unsupported")
    ) {
      throw error;
    }
  }
});

const SCREENSHOT_HARNESSES: readonly {
  name: string;
  file: string;
  wait: string;
}[] = [
  { name: "primitives", file: "./design-primitives.tsx", wait: "text:Primitives" },
  { name: "layout", file: "./design-layout.tsx", wait: "text:Weekly weather" },
  { name: "inputs", file: "./design-inputs.tsx", wait: "label:Bagel radius" },
  { name: "display", file: "./design-display.tsx", wait: "text:Display metrics" },
  { name: "charts", file: "./design-charts.tsx", wait: "text:More charts" },
  { name: "diff-image", file: "./design-diff-image.tsx", wait: "text:Changes and images" },
  { name: "states-a", file: "./design-states-a.tsx", wait: "text:Loading metric" },
  { name: "states-b", file: "./design-states-b.tsx", wait: "text:Loading chart" },
  { name: "states-controls", file: "./design-states-controls.tsx", wait: "label:Disabled slider" },
  { name: "checked", file: "./design-checked.tsx", wait: "text:Checked states" },
];

interface ShotEntry {
  file: string;
  path: string;
  harness: string;
  state: string;
  viewport: string;
  size: string;
  colorScheme: string;
  bytes: number;
  pngSignature: boolean;
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function hasPngSignature(bytes: Uint8Array): boolean {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

async function saveShot(
  app: App,
  path: string,
  meta: {
    file: string;
    harness: string;
    state: string;
    viewport: string;
    colorScheme: string;
  },
): Promise<ShotEntry | null> {
  try {
    const bytes = await app.screenshot(path);
    const { width, height } = pngDimensions(bytes);
    return {
      file: meta.file,
      path: `lab-artifacts/qa/${meta.file}`,
      harness: meta.harness,
      state: meta.state,
      viewport: meta.viewport,
      size: `${width}x${height}`,
      colorScheme: meta.colorScheme,
      bytes: bytes.length,
      pngSignature: hasPngSignature(bytes),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes("real platform") ||
      message.includes("draws nothing") ||
      message.includes("needs a real")
    ) {
      return null;
    }
    throw error;
  }
}

test("captures design QA screenshot matrix into lab-artifacts/qa", async () => {
  const dir = "../lab-artifacts/qa";
  let canCapture = true;
  let captured = 0;
  const entries: ShotEntry[] = [];

  const captureSchemePair = async (
    app: App,
    harness: string,
    base: string,
  ): Promise<void> => {
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      await app.wait(80);
      const file = `${base}-desktop-${scheme}.png`;
      const entry = await saveShot(app, `${dir}/${file}`, {
        file,
        harness,
        state: "default",
        viewport: "desktop",
        colorScheme: scheme,
      });
      if (entry === null) {
        canCapture = false;
        return;
      }
      entries.push(entry);
      captured += 1;
    }
    await app.setViewport(390, 844);
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      await app.wait(80);
      const file = `${base}-phone-${scheme}.png`;
      const entry = await saveShot(app, `${dir}/${file}`, {
        file,
        harness,
        state: "default",
        viewport: "phone",
        colorScheme: scheme,
      });
      if (entry === null) {
        canCapture = false;
        return;
      }
      entries.push(entry);
      captured += 1;
    }
  };

  for (const harness of SCREENSHOT_HARNESSES) {
    if (!canCapture) break;
    const app = await open(harness.file, { width: 1100, height: 900 });
    await app.waitFor(harness.wait);
    await captureSchemePair(app, harness.name, `design-${harness.name}`);
  }

  if (canCapture) {
    const focusApp = await open("./design-inputs.tsx", {
      platform: "macos",
      width: 1100,
      height: 900,
    });
    await focusApp.waitFor("label:Bagel radius");
    await focusApp.keyboard.press("Tab");
    await waitForFocusRing(focusApp, "label:Bagel radius");
    for (const scheme of ["light", "dark"] as const) {
      await focusApp.setColorScheme(scheme);
      await focusApp.wait(80);
      const file = `design-inputs-focus-desktop-${scheme}.png`;
      const entry = await saveShot(focusApp, `${dir}/${file}`, {
        file,
        harness: "inputs",
        state: "focus-visible",
        viewport: "desktop",
        colorScheme: scheme,
      });
      if (entry === null) {
        canCapture = false;
        break;
      }
      entries.push(entry);
      captured += 1;
    }
    if (canCapture) {
      await focusApp.setViewport(390, 844);
      for (const scheme of ["light", "dark"] as const) {
        await focusApp.setColorScheme(scheme);
        await focusApp.wait(80);
        const file = `design-inputs-focus-phone-${scheme}.png`;
        const entry = await saveShot(focusApp, `${dir}/${file}`, {
          file,
          harness: "inputs",
          state: "focus-visible",
          viewport: "phone",
          colorScheme: scheme,
        });
        if (entry === null) {
          canCapture = false;
          break;
        }
        entries.push(entry);
        captured += 1;
      }
    }
  }

  // Headless runs draw nothing; real targets (e.g. --target web --headless)
  // capture the full matrix into the gitignored lab-artifacts/qa directory.
  if (!canCapture) {
    expect(captured).toBe(0);
  } else {
    expect(captured).toBe(SCREENSHOT_HARNESSES.length * 4 + 4);
    expect(entries).toHaveLength(captured);
    for (const entry of entries) {
      expect(entry.pngSignature).toBe(true);
      expect(entry.bytes).toBeGreaterThan(5000);
    }
    const screenshots = entries
      .slice()
      .sort((left, right) => left.file.localeCompare(right.file));
    expect(screenshots).toHaveLength(captured);
  }
});
