/**
 * IU-043 macOS live-window attach test.
 *
 * Run by `scripts/macos-verify.sh` against an already-running `nsh run`
 * AppKit session:
 *
 *   cd lab
 *   nsh test __macos_attach.test.tsx --attach=8796
 *
 * `open` takes no options under `--attach` (the running window is driven as
 * it is, and keeps running after the test). The script copies this file into
 * `lab/` for the run and removes it in a trap, so default `nsh test` never
 * sees an attach-only test.
 *
 * Screenshots are written to `../lab-artifacts/macos/` relative to `lab/`
 * (gitignored); `scripts/macos-verify.sh` copies a curated subset to
 * `docs/qa/screens/`.
 */

import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App, ViewLayout, ViewStyle } from "nsh/test";

const ARTIFACT_DIR = "../lab-artifacts/macos";
const GATEWAY_PORT = 8797;

async function waitTextContains(
  app: App,
  needle: string,
  timeout = 8000,
): Promise<void> {
  await app.waitUntil(
    () => app.texts().some((text) => text.includes(needle)),
    { timeout },
  );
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

function collectNodes(
  node: AccessibilityNode | null,
  predicate: (entry: AccessibilityNode) => boolean,
  out: AccessibilityNode[] = [],
): AccessibilityNode[] {
  if (node === null) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectNodes(child, predicate, out);
  return out;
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

/** Last matching node (the newest message's control on a long-lived window). */
function lastAccByRole(
  app: App,
  role: string,
  name: string,
): AccessibilityNode | undefined {
  const matches = collectNodes(
    app.accessibility(),
    (node) =>
      node.role === role && (node.name === name || node.label === name),
  );
  return matches.length > 0 ? matches[matches.length - 1] : undefined;
}

/** Selector for the newest match when an earlier run left older messages. */
function newestSelector(app: App, selector: string): string {
  const count = app.count(selector);
  return count > 1 ? `${selector} >> nth=${count - 1}` : selector;
}

function styleOf(app: App, selector: string): ViewStyle {
  const style = app.viewStyle(selector);
  if (style === null) throw new Error(`missing viewStyle for ${selector}`);
  return style;
}

function layoutOf(app: App, selector: string): ViewLayout {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
}

async function saveShot(app: App, name: string): Promise<void> {
  await app.screenshot(`${ARTIFACT_DIR}/${name}`);
}

test(
  "macOS live window (attach): scenarios, Direct + gateway flows, controls, debug, theme, layout, screenshots",
  async () => {
    const app = await open("./App.tsx");
    await app.waitFor("text:Intelligent UI Lab");

    // --- Layout fits the live AppKit window -------------------------------
    const root = layoutOf(app, "id:lab-root");
    const header = layoutOf(app, "id:lab-header");
    const sidebar = layoutOf(app, "id:lab-sidebar");
    const center = layoutOf(app, "id:lab-center");
    expect(root.width).toBeGreaterThan(900);
    expect(root.height).toBeGreaterThan(600);
    expect(root.clipped).toBe(false);
    expect(header.x).toBeGreaterThanOrEqual(root.x - 1);
    expect(header.y).toBeGreaterThanOrEqual(root.y - 1);
    expect(header.x + header.width).toBeLessThanOrEqual(root.x + root.width + 1);
    expect(header.height).toBeLessThan(root.height);
    expect(sidebar.width).toBeGreaterThan(200);
    expect(sidebar.x).toBeGreaterThanOrEqual(root.x - 1);
    expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(
      root.x + root.width + 1,
    );
    expect(center.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width - 1);
    expect(center.x + center.width).toBeLessThanOrEqual(root.x + root.width + 1);
    expect(center.y + center.height).toBeLessThanOrEqual(
      root.y + root.height + 1,
    );
    const windowState = app.window("main").state();
    if (windowState !== null) {
      const contentWidth = windowState.contentBounds.size.width;
      const contentHeight = windowState.contentBounds.size.height;
      console.log(
        `ATTACH_WINDOW content=${contentWidth}x${contentHeight} scale=${windowState.scaleFactor} focused=${windowState.focused} visible=${windowState.visible}`,
      );
      expect(root.width).toBeLessThanOrEqual(contentWidth + 1);
      expect(root.height).toBeLessThanOrEqual(contentHeight + 1);
    } else {
      console.log("ATTACH_WINDOW state=null");
    }

    // --- Scenario sidebar press + Direct mode streamed UI -----------------
    await app.press("label:Scenario: Bagel recipe scaling");
    await app.waitUntil(() =>
      (app.value("label:Prompt") ?? "").includes("bagel recipe"),
    );

    await app.press("label:Direct mode");
    await waitTextContains(app, "Direct demo mode");
    await app.press("label:Send");
    await app.waitFor("text:Flour needed: 180 g", { timeout: 15000 });
    const sliderSelector = newestSelector(app, "label:Bagels");
    await app.waitFor(sliderSelector);

    // Real AppKit drag on the bound Slider (default hold; macOS rejects custom hold).
    await app.drag(sliderSelector, { x: 80 });
    await app.waitUntil(() => {
      const slider = lastAccByRole(app, "adjustable", "Bagels");
      return slider?.value !== undefined && slider.value !== "3";
    });
    const draggedValue = Number(
      lastAccByRole(app, "adjustable", "Bagels")?.value,
    );
    expect(draggedValue).toBeGreaterThan(3);
    await app.waitFor(`text:Flour needed: ${draggedValue * 60} g`);
    await app.waitUntil(() => !app.shows("text:Streaming…"), {
      timeout: 30000,
    });
    await app.waitFor("text:Done");
    console.log(`ATTACH_SLIDER value=${draggedValue} flour=${draggedValue * 60}g`);

    // Reasoning panel toggles open/closed on the newest answer.
    const reasoningSelector = newestSelector(app, "label:Reasoning");
    await app.press(reasoningSelector);
    await waitTextContains(app, "single bound slider");
    await app.press(reasoningSelector);
    await app.waitUntil(
      () => !app.texts().join("\n").includes("single bound slider"),
    );

    await saveShot(app, "attach-bagel.png");

    // --- Quiz form: real typing, checkbox press and logic submit ----------
    await app.press("label:Scenario: Quiz choice form");
    await app.waitUntil(() =>
      (app.value("label:Prompt") ?? "").includes("quiz"),
    );
    await app.press("label:Send");
    await app.waitFor("label:Your name", { timeout: 15000 });
    const nameSelector = newestSelector(app, "label:Your name");
    const agreeSelector = newestSelector(app, "label:I agree to the quiz rules");
    const submitSelector = newestSelector(app, "label:Submit");
    await app.waitFor(nameSelector);
    await app.waitFor(agreeSelector);
    await waitTextContains(app, "Answer the questions above.");
    await app.type(nameSelector, "Ada");
    expect(app.value(nameSelector)).toBe("Ada");
    await app.press(agreeSelector);
    await app.waitUntil(
      () => lastAccByRole(app, "checkbox", "I agree to the quiz rules")?.checked === "true",
    );
    await app.press(submitSelector);
    await waitTextContains(app, "Submitted! Thanks for answering.");
    await app.waitUntil(() => !app.shows("text:Streaming…"), {
      timeout: 30000,
    });
    await app.waitFor("text:Done");
    console.log("ATTACH_QUIZ typed=Ada checkbox=true submitted=true");
    await saveShot(app, "attach-quiz.png");

    // --- Debug drawer opens with real content and closes -------------------
    await app.press("label:Debug drawer");
    await app.waitFor("id:lab-debug");
    const debug = layoutOf(app, "id:lab-debug");
    expect(debug.width).toBeGreaterThan(250);
    expect(debug.x + debug.width).toBeLessThanOrEqual(root.x + root.width + 1);
    await waitTextContains(app, "Raw text");
    await waitTextContains(app, "Diagnostics");
    await waitTextContains(app, "Logic and budgets");
    console.log(
      `ATTACH_DEBUG width=${debug.width} sections=Raw text,Diagnostics,Logic and budgets`,
    );
    await app.press("label:Debug drawer");
    await app.waitUntil(() => !app.shows("id:lab-debug"));

    // --- Theme toggle: app-level appearance, light + dark screenshots -----
    if (app.texts().includes("Theme: Dark")) {
      const darkBg = styleOf(app, "id:lab-root").backgroundColor;
      await app.press("label:Toggle theme");
      await app.waitUntil(
        () => styleOf(app, "id:lab-root").backgroundColor !== darkBg,
      );
    }
    expect(app.texts()).toContain("Theme: Light");
    const lightBg = styleOf(app, "id:lab-root").backgroundColor;
    await saveShot(app, "attach-light.png");
    await app.press("label:Toggle theme");
    await app.waitUntil(
      () => styleOf(app, "id:lab-root").backgroundColor !== lightBg,
    );
    expect(app.texts()).toContain("Theme: Dark");
    const darkBg = styleOf(app, "id:lab-root").backgroundColor;
    expect(darkBg).not.toBe(lightBg);
    await saveShot(app, "attach-dark.png");
    console.log(`ATTACH_THEME light=${lightBg} dark=${darkBg}`);

    // --- Gateway mode: point the live window at our verification gateway --
    await app.press("label:Gateway mode");
    await waitTextContains(app, "Gateway mode");
    await app.clear("label:Gateway URL");
    await app.type("label:Gateway URL", "not a url");
    await waitTextContains(app, "Invalid gateway URL", 8000);
    await app.clear("label:Gateway URL");
    await app.type("label:Gateway URL", `http://127.0.0.1:${GATEWAY_PORT}`);
    await waitTextContains(app, "Gateway models", 15000);
    await app.waitUntil(
      () =>
        app.texts().some((text) => {
          const match = /^Models: (\d+)$/.exec(text);
          return match !== null && Number(match[1]) > 0;
        }),
      { timeout: 8000 },
    );
    console.log(
      `ATTACH_GATEWAY url=http://127.0.0.1:${GATEWAY_PORT} modelsStatus=Gateway models`,
    );

    // --- Gateway streaming round-trip through the live window -------------
    // The upstream model account is environment-dependent (L5), so this only
    // asserts that the gateway request finishes and the window stays
    // responsive (either a completed answer or a clean Error state).
    await app.press("label:Scenario: Plain chit-chat");
    await app.waitUntil(() =>
      (app.value("label:Prompt") ?? "").includes("chat"),
    );
    await app.press("label:Send");
    await waitTextContains(app, "Let's just chat for a moment", 15000);
    await app.waitUntil(() => !app.shows("text:Streaming…"), {
      timeout: 90000,
    });
    const sawDone = app.shows("text:Done");
    const sawError = app.shows("text:Error");
    expect(sawDone || sawError).toBe(true);
    const gatewayOutcome = sawError && !sawDone ? "error" : "done";
    console.log(
      `ATTACH_GATEWAY_STREAM outcome=${gatewayOutcome} assistant=${app.count("text:Assistant")} texts=${app.texts().length}`,
    );

    // Final layout re-check with debug closed and theme dark.
    const rootAfter = layoutOf(app, "id:lab-root");
    expect(rootAfter.width).toBe(root.width);
    expect(rootAfter.height).toBe(root.height);
  },
  150000,
);
