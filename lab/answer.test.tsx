import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

test("basic: markdown, host components, chart and hidden logic render", async () => {
  const app = await open("./answer-basic.tsx");
  await app.waitFor("text:Answer Title");
  await app.waitFor("text:Hello Markdown world.");
  await app.waitFor("text:Host component ready #5");
  await app.waitFor("text:Card Title");
  await app.waitFor("text:Inside card bold.");
  await app.waitFor("role:image[Sales (bar chart)]");
  await app.waitFor("text:{not json}");
  expect(app.texts().join("\n")).not.toContain("SHOULD_NOT_RENDER");
});

test("unknown components degrade to readable text with diagnostics", async () => {
  const app = await open("./answer-unknown.tsx");
  await app.waitFor("text:Unknowns");
  await app.waitFor("text:Fallback content here");
  await app.waitFor("text:After unknown.");
  await app.waitFor("text:W_UNKNOWN_COMPONENT");
});

test("unknown components degrade even without a specs registry", async () => {
  const app = await open("./answer-bare.tsx");
  await app.waitFor("text:Plain fallback text");
  await app.waitFor("text:Still here.");
  await app.waitFor("text:W_UNKNOWN_COMPONENT");
});

test("bad props are dropped without crashing", async () => {
  const app = await open("./answer-badprop.tsx");
  await app.waitFor("text:Before.");
  await app.waitFor("text:Bad props");
  await app.waitFor("text:Expr bad");
  await app.waitFor("text:After.");
  await waitTextContains(app, "W_UNKNOWN_PROP");
  await waitTextContains(app, "W_PROP_TYPE");
  await waitTextContains(app, "W_EXPR_EVAL");
});

test("throwing component shows fallback only for that node", async () => {
  const app = await open("./answer-throw.tsx");
  await app.waitFor("text:Before");
  await app.waitFor("text:This interactive content is unavailable");
  await app.waitFor("text:Survivor");
  await app.waitFor("text:After throw.");
  await app.waitFor("text:E_COMPONENT_THREW");
  const fallbacks = app
    .texts()
    .filter((text) => text === "This interactive content is unavailable");
  expect(fallbacks).toHaveLength(1);
});

test("reactive source accessor appends and streaming flips", async () => {
  const app = await open("./answer-reactive.tsx");
  await waitTextContains(app, "Alpha paragraph.");
  await app.waitFor("text:Counted 0");
  await app.press("label:Increment");
  await app.waitFor("text:Counted 1");
  await app.press("label:Append");
  await waitTextContains(app, "Beta paragraph");
  await app.waitFor("text:Appended");
  await app.waitFor("text:Counted 1");
  await app.press("label:Finish");
  await waitTextContains(app, "Beta paragraph");
});

test("streaming finalization reveals incomplete tag text", async () => {
  const app = await open("./answer-finalize.tsx");
  await waitTextContains(app, "Start paragraph.");
  expect(app.texts().join("\n")).not.toContain("<Lab");
  await app.press("label:Finish");
  await app.waitFor("text:<Lab");
  await app.waitFor("text:E_TAG_UNCLOSED");
});

test("inline expressions evaluate and failures degrade", async () => {
  const app = await open("./answer-expr.tsx");
  await app.waitFor("text:Sum: 14");
  await app.waitFor("text:Rounded: 3.14");
  await app.waitFor("text:Bad: {1 / 0}");
  await app.waitFor("text:{not json}");
  await app.waitFor("text:W_EXPR_EVAL");
});

test("allowInlineExpressions=false leaves braces literal", async () => {
  const app = await open("./answer-no-inline.tsx");
  await app.waitFor("text:Literal: {2 + 3}");
});

test("inline literal fallback cannot spoof IUINode/IUIGroup markers or remount plans", async () => {
  const app = await open("./answer-inline-spoof.tsx");
  await app.waitFor("text:OnlyOnce");
  await new Promise((resolve) => setTimeout(resolve, 150));
  const texts = app.texts();
  expect(texts.filter((t) => t === "OnlyOnce").length).toBe(1);
  expect(texts.some((t) => t.includes('{oops <IUINode key="n1"/>}'))).toBe(true);
  expect(texts.some((t) => t.includes('{unclosed <IUIGroup key="n1">'))).toBe(true);

  const disabled = await open("./answer-no-inline-spoof.tsx");
  await disabled.waitFor("text:RealOnly");
  await new Promise((resolve) => setTimeout(resolve, 150));
  const disabledTexts = disabled.texts();
  expect(disabledTexts.filter((t) => t === "RealOnly").length).toBe(1);
  expect(disabledTexts.some((t) => t.includes("{a < b}") && t.includes("1+1"))).toBe(true);
  expect(disabledTexts.join("\n")).not.toContain("E_EXPR_PARSE");
  expect(disabledTexts.join("\n")).not.toContain("W_EXPR_EVAL");
});

test("raw lowercase HTML/script-like tags render as literal text without custom tag nodes", async () => {
  const app = await open("./answer-raw-html-literal.tsx");
  await app.waitFor("text:<div/>");
  const texts = app.texts();
  const joined = texts.join(" ");
  expect(joined).toContain("<script");
  expect(joined).toContain("<Foo-Bar/>");
  expect(joined).toContain("a < b");
});

test("inline {data...} expressions match attribute slot data and inherit into Text children", async () => {
  const app = await open("./answer-inline-data.tsx", { width: 900, height: 1600 });
  await app.waitFor("text:Top inline: 3");
  await app.waitFor("text:Slot inline: PATCHED_INITIAL");
  await app.waitFor("text:Inner inline: INNER_SLOT_TAG");
  await app.waitFor("text:Text child: PATCHED_INITIAL");
  // Explicit data prop does not diverge inline from attribute scope data (both slot data).
  await app.waitFor("text:Both inline: SLOT_FOO");
  expect(app.texts()).toContain("SLOT_FOO");
  expect(app.texts()).not.toContain("NO_TITLE");
  // Absent slot falls back cleanly without throwing.
  await app.waitFor("text:NoSlot inline: CLEAN_NO_SLOT");

  await app.press("label:RepatchSlot");
  await app.waitFor("text:Slot inline: PATCHED_NEXT");
  await app.waitFor("text:Text child: PATCHED_NEXT");
  // Inner node with its own slot stays bound to its own data on outer patch.
  await app.waitFor("text:Inner inline: INNER_SLOT_TAG");
});

test("action props update store state and inline expressions react", async () => {
  const app = await open("./answer-actions.tsx");
  await app.waitFor("text:Clicks: 0");
  await app.waitFor("text:Name: none");
  await app.waitFor("text:Count #0");
  await app.press("label:Bump");
  await app.waitFor("text:Clicks: 1");
  await app.waitFor("text:Count #1");
  await app.press("label:SetName");
  await app.waitFor("text:Name: Ada");
});

test("links and images enforce URL allowlists", async () => {
  const app = await open("./answer-links.tsx");
  await app.waitFor("text:Image unavailable: Blocked image");
  await app.waitFor("text:Image unavailable: Blocked default https");
  await app.waitFor("text:W_URL_BLOCKED");
  await app.press("text:Good");
  await app.waitFor("text:https://example.com/page");
  await app.press("text:Mail");
  await app.waitFor("text:https://example.com/page mailto:hi@example.com");
  await app.press("text:Anchor");
  await app.waitFor("text:https://example.com/page mailto:hi@example.com");
  await app.press("text:Bad");
  expect(app.texts().join("\n")).not.toContain("javascript:");
});

test("plain-function host components support props, actions and reactive exprs", async () => {
  const app = await open("./answer-plain.tsx");
  await app.waitFor("text:Clicks: 0");
  await app.waitFor("text:Plain component 0");
  await app.press("label:Plain component");
  await app.waitFor("text:Clicks: 1");
  await app.waitFor("text:Plain component 1");
});

test("bind shorthand initializes and updates store state through a host control", async () => {
  const app = await open("./answer-bind.tsx");
  await app.waitFor("text:Bound value: 3");
  await app.waitFor("text:Level: 3");
  await app.press("label:BoundControl");
  await app.waitFor("text:Bound value: 5");
  await app.waitFor("text:Level: 5");
});

test("invalid specs are isolated and alias keys align with registry validation", async () => {
  const bad = await open("./answer-badspec.tsx");
  await bad.waitFor("text:Before.");
  await bad.waitFor("text:Fallback impl");
  await bad.waitFor("text:Throwing fallback");
  await bad.waitFor("text:Good");
  await bad.waitFor("text:After.");
  await waitTextContains(bad, "W_UNKNOWN_COMPONENT");

  const alias = await open("./answer-alias.tsx");
  await alias.waitFor("text:Aliased");
  expect(alias.texts().join("\n")).not.toContain("W_");
});

test("image allowlist allows loopback http and configured https hosts only", async () => {
  const app = await open("./answer-images.tsx");
  await app.waitFor("text:Image unavailable: Blocked https");
  await app.waitFor("text:Image unavailable: Blocked userinfo");
  await app.waitFor("text:Image unavailable: Blocked subdomain");
  await app.waitFor("text:Image unavailable: Blocked localhost suffix");
  await app.waitFor("text:Image unavailable: Blocked invalid port");
  await app.waitFor("text:Image unavailable: Blocked port userinfo");
  await app.waitFor("text:Image unavailable: Blocked suffix");
  await app.waitFor("text:Image unavailable: Blocked https userinfo");
  await waitTextContains(app, "W_URL_BLOCKED");
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("Image unavailable: Allowed");
});

test("internal store is disposed on unmount, aborting pending tools", async () => {
  const app = await open("./answer-internal-dispose.tsx");
  await app.waitFor("text:Started: false");
  await app.waitFor("text:Aborted: false");
  await app.press("label:Start");
  await app.waitFor("text:Started: true");
  await app.press("label:Hide");
  await app.waitFor("text:Aborted: true");
});

test("diagnostic callbacks are bounded by the store cap and end with W_DIAGNOSTIC_LIMIT", async () => {
  const app = await open("./answer-manydiag.tsx");
  await app.waitFor("text:Last: W_DIAGNOSTIC_LIMIT");
  const countText = app.texts().find((text) => text.startsWith("Count: "));
  expect(countText).toBeDefined();
  const count = Number((countText ?? "").slice("Count: ".length));
  expect(count).toBeGreaterThanOrEqual(100);
  expect(count).toBeLessThanOrEqual(101);
});

test("external store action diagnostics reach onDiagnostic via subscription", async () => {
  const app = await open("./answer-extdiag.tsx");
  await app.press("label:CallMissing");
  await waitTextContains(app, "W_UNKNOWN_TOOL");
});

test("store.reset() regenerates a live IntelligentAnswer without remounting host state", async () => {
  const app = await open("./answer-reset-regenerate.tsx");
  await app.waitFor("text:First body");
  await app.press("label:ResetOnly");
  await app.waitUntil(() => !app.texts().includes("First body"));
  await app.press("label:PushSecond");
  await app.waitFor("text:Second body");
});

test("swapping the store prop rebinds rendering and actions without disposing host stores", async () => {
  const app = await open("./answer-store-swap.tsx");
  await app.waitFor("text:STORE_ONE");
  await app.press("label:DoWrite");
  await app.waitFor("text:COUNTS 1:0");

  await app.press("label:SwapStore");
  await app.waitFor("text:STORE_TWO");
  expect(app.texts()).not.toContain("STORE_ONE");

  await app.press("label:DoWrite");
  await app.waitFor("text:COUNTS 1:1");

  await app.press("label:ToggleAnswer");
  await app.press("label:ToggleAnswer");
  await app.waitFor("text:STORE_TWO");
  await app.waitFor("text:DISPOSED 0:0");
});

test("external store is not disposed on unmount", async () => {
  const app = await open("./answer-store.tsx");
  await app.waitFor("text:Hello.");
  await app.waitFor("text:alive");
  await app.press("label:Hide");
  await app.waitFor("text:alive");
});
