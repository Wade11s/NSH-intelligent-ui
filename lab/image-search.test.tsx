import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App } from "nsh/test";
import {
  checkAnswer,
  createAnswerStore,
  W_UNKNOWN_TOOL,
  W_URL_BLOCKED,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { ClientSourceScheduler } from "./app/client-sources";
import { createLabClientTools } from "./app/client-tools";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./app/image-hosts";
import {
  buildImageScenarioPrompt,
  imageIdForQuery,
  serverStatusLines,
} from "./app/image-scenario";
import {
  computeImageMetrics,
  extractImageSrc,
  findFirstImageSourceTag,
  isAllowedLabImageUrl,
  summarizeLocalDiagnostics,
  summarizeTraceValidation,
} from "./app/image-trace";
import { buildGatewayMessages, labSystemPrompt } from "./app/prompt";
import { scenarioById } from "./app/scenarios";
import { labComponentSpecs } from "./app/specs";
import { IMAGE_TRACE_REPLAY } from "./image-replay-fixture";

async function tick(ms = 5): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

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

function styleOf(app: App, selector: string) {
  const style = app.viewStyle(selector);
  if (style === null) throw new Error(`missing viewStyle for ${selector}`);
  return style;
}

function layoutOf(app: App, selector: string) {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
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

async function advanceUntil(
  app: App,
  predicate: () => boolean,
  stepMs = 20,
  maxSteps = 120,
): Promise<void> {
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");
  for (let index = 0; index < maxSteps; index += 1) {
    if (predicate()) return;
    await clock.fastForward(stepMs);
  }
  if (!predicate()) throw new Error("advanceUntil condition not reached");
}

// ---------------------------------------------------------------------------
// L1: pure logic
// ---------------------------------------------------------------------------

test("L1 image-trace metrics: early patch, skeleton, blocked URL, error patch and validation", () => {
  const allowed = LAB_ALLOWED_IMAGE_HOSTS;
  const head =
    '# Eiffel Tower\n\n<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" />\n\n';
  const entries = [
    { t: 0, type: "answer.meta", protocol: "iui/1", id: "t1", model: "m" },
    { t: 0, type: "answer.delta", text: head },
    {
      t: 120,
      type: "answer.patch",
      key: "eiffel",
      data: {
        src: "https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower.jpg",
        alt: "Eiffel Tower",
      },
    },
    { t: 240, type: "answer.delta", text: "More prose after the tag." },
    { t: 360, type: "answer.done", finishReason: "stop" },
    {
      t: 360,
      type: "trace.diagnostics",
      diagnostics: [
        { code: "W_UNKNOWN_PROP", severity: "warning", message: "demo warning" },
      ],
      stats: {
        valid: true,
        chars: 120,
        tags: 1,
        nodes: 1,
        plans: 1,
        logicBlocks: 0,
        logicFunctions: 0,
        diagnostics: { total: 1, error: 0, warning: 1, info: 0 },
      },
    },
  ];
  const metrics = computeImageMetrics(entries, { allowedHosts: allowed });
  expect(metrics.tagClosed).toBe(true);
  expect(metrics.tagId).toBe("eiffel");
  expect(metrics.tTagMs).toBe(0);
  expect(metrics.tPatchMs).toBe(120);
  expect(metrics.tDoneMs).toBe(360);
  expect(metrics.leadMs).toBe(240);
  expect(metrics.patchBeforeDone).toBe(true);
  expect(metrics.tagClosedBeforePatch).toBe(true);
  expect(metrics.patchKind).toBe("data");
  expect(metrics.patchKey).toBe("eiffel");
  expect(metrics.imageHost).toBe("commons.wikimedia.org");
  expect(metrics.srcAllowed).toBe(true);
  expect(metrics.imageState).toBe("image");
  expect(metrics.validation?.valid).toBe(true);
  expect(metrics.validation?.tags).toBe(1);
  expect(metrics.validation?.nodes).toBe(1);
  expect(metrics.validation?.warningCount).toBe(1);
  expect(metrics.validation?.codes).toContain("W_UNKNOWN_PROP");

  // No patch yet after the tag closed -> skeleton.
  const skeleton = computeImageMetrics(entries.slice(0, 2), {
    allowedHosts: allowed,
  });
  expect(skeleton.tagClosed).toBe(true);
  expect(skeleton.imageState).toBe("skeleton");
  expect(skeleton.patchBeforeDone).toBe(false);
  expect(skeleton.leadMs).toBeUndefined();

  // Partial tag text -> waiting (no completed tag yet).
  const waiting = computeImageMetrics(
    [{ t: 0, type: "answer.delta", text: '# Eiffel\n\n<Image id="eiffel" source="image.search"' }],
    { allowedHosts: allowed },
  );
  expect(waiting.tagClosed).toBe(false);
  expect(waiting.imageState).toBe("waiting");

  // Unlisted host -> blocked.
  const blocked = computeImageMetrics(
    [
      { t: 0, type: "answer.delta", text: head },
      {
        t: 50,
        type: "answer.patch",
        key: "eiffel",
        data: { src: "https://evil-unlisted.example.org/pixel.png", alt: "Evil" },
      },
      { t: 100, type: "answer.done", finishReason: "stop" },
    ],
    { allowedHosts: allowed },
  );
  expect(blocked.patchBeforeDone).toBe(true);
  expect(blocked.leadMs).toBe(50);
  expect(blocked.srcAllowed).toBe(false);
  expect(blocked.imageState).toBe("blocked");
  expect(blocked.imageHost).toBe("evil-unlisted.example.org");

  // Error patch -> error placeholder state.
  const error = computeImageMetrics(
    [
      { t: 0, type: "answer.delta", text: head },
      { t: 40, type: "answer.patch", key: "eiffel", error: "Source request failed" },
      { t: 80, type: "answer.done", finishReason: "stop" },
    ],
    { allowedHosts: allowed },
  );
  expect(error.patchKind).toBe("error");
  expect(error.patchError).toBe("Source request failed");
  expect(error.imageState).toBe("error");
  expect(error.leadMs).toBe(40);

  // URL allowlist helper mirrors runtime: https allowlisted or loopback http.
  expect(isAllowedLabImageUrl("https://commons.wikimedia.org/x.jpg", allowed)).toBe(true);
  expect(isAllowedLabImageUrl("https://upload.wikimedia.org/x.jpg", allowed)).toBe(true);
  expect(isAllowedLabImageUrl("http://127.0.0.1:8788/lab/sample-image.png", allowed)).toBe(true);
  expect(isAllowedLabImageUrl("http://localhost:8788/x.png", allowed)).toBe(true);
  expect(isAllowedLabImageUrl("https://evil-unlisted.example.org/x.png", allowed)).toBe(false);
  expect(isAllowedLabImageUrl("javascript:alert(1)", allowed)).toBe(false);
  expect(isAllowedLabImageUrl("data:image/png;base64,AAAA", allowed)).toBe(false);
  expect(isAllowedLabImageUrl("http://commons.wikimedia.org/x.jpg", allowed)).toBe(false);
  expect(isAllowedLabImageUrl("https://user:pw@commons.wikimedia.org/x.jpg", allowed)).toBe(false);

  // Tag/id/src extraction helpers.
  const match = findFirstImageSourceTag(head);
  expect(match?.id).toBe("eiffel");
  expect(match?.source).toBe("image.search");
  expect(extractImageSrc({ url: "https://upload.wikimedia.org/a.jpg" })).toBe(
    "https://upload.wikimedia.org/a.jpg",
  );
  expect(extractImageSrc({ src: "  " })).toBeUndefined();
});

test("L1 recorded scenario-6 replay fixture has early patch and clean validation", () => {
  const metrics = computeImageMetrics(IMAGE_TRACE_REPLAY, {
    allowedHosts: LAB_ALLOWED_IMAGE_HOSTS,
  });
  expect(metrics.tagClosed).toBe(true);
  expect(metrics.tagId).toBe("eiffel");
  expect(metrics.patchBeforeDone).toBe(true);
  expect(metrics.tagClosedBeforePatch).toBe(true);
  expect(metrics.tTagMs).toBe(4222);
  expect(metrics.tPatchMs).toBe(7066);
  expect(metrics.tDoneMs).toBe(8804);
  expect(metrics.leadMs).toBe(1738);
  expect(metrics.imageState).toBe("image");
  expect(metrics.imageHost).toBe("commons.wikimedia.org");
  expect(metrics.validation?.valid).toBe(true);
  expect(metrics.validation?.tags).toBe(1);
  expect(metrics.validation?.nodes).toBe(1);
  expect(metrics.validation?.codes).toEqual([]);
});

test("L1 validation summary helpers count severities, codes and stats", () => {
  const trace = summarizeTraceValidation(
    {
      valid: false,
      chars: 200,
      tags: 3,
      nodes: 4,
      plans: 2,
      logicBlocks: 1,
      logicFunctions: 2,
      diagnostics: { total: 3, error: 1, warning: 1, info: 1 },
    },
    [
      { code: "E_EXPR_PARSE", severity: "error", message: "bad expr" },
      { code: "W_URL_BLOCKED", severity: "warning", message: "blocked" },
      { code: "W_URL_BLOCKED", severity: "warning", message: "blocked again" },
      { code: "INFO", severity: "info", message: "note" },
    ],
  );
  expect(trace.available).toBe(true);
  expect(trace.source).toBe("trace");
  expect(trace.valid).toBe(false);
  expect(trace.chars).toBe(200);
  expect(trace.tags).toBe(3);
  expect(trace.nodes).toBe(4);
  expect(trace.logicFunctions).toBe(2);
  expect(trace.errorCount).toBe(1);
  expect(trace.warningCount).toBe(2);
  expect(trace.infoCount).toBe(1);
  expect(trace.diagnosticTotal).toBe(3);
  expect(trace.codes).toEqual(["E_EXPR_PARSE", "W_URL_BLOCKED", "INFO"]);

  const local = summarizeLocalDiagnostics([
    {
      code: W_URL_BLOCKED,
      severity: "warning",
      message: "Blocked image URL",
      key: "eiffel",
      attr: "src",
    } as Diagnostic,
    {
      code: W_UNKNOWN_TOOL,
      severity: "warning",
      message: "Unknown source tool",
      key: "eiffel",
    } as Diagnostic,
  ]);
  expect(local.available).toBe(true);
  expect(local.source).toBe("local");
  expect(local.warningCount).toBe(2);
  expect(local.codes).toEqual([W_URL_BLOCKED, W_UNKNOWN_TOOL]);
  expect(summarizeLocalDiagnostics([]).available).toBe(false);
});

test("L1 serverStatusLines maps trace error/loading/ready states without sticking on pending", () => {
  const errorLines = serverStatusLines(undefined, {
    status: "error",
    message: "Gateway /traces/img-trace-err HTTP 404: Trace not found",
  });
  expect(errorLines[0]).toBe(
    "Server validation: unavailable (Gateway /traces/img-trace-err HTTP 404: Trace not found)",
  );
  expect(errorLines[1]).toBe(
    "Server diagnostics: unavailable (local diagnostics still shown)",
  );
  expect(errorLines[2]).toBe("Server diagnostic codes: unavailable");

  const bounded = serverStatusLines(undefined, {
    status: "error",
    message: "x".repeat(400),
  });
  expect(bounded[0].startsWith("Server validation: unavailable (")).toBe(true);
  expect(bounded[0].length).toBeLessThan(180);

  const loading = serverStatusLines(undefined, { status: "loading" });
  expect(loading[0]).toContain("trace loading");
  expect(loading[0]).not.toContain("no trace yet");

  const pending = serverStatusLines(undefined, undefined);
  expect(pending[0]).toBe("Server validation: pending (no trace yet)");

  const ready = serverStatusLines(
    summarizeTraceValidation(
      { valid: true, chars: 10, tags: 1, nodes: 1, plans: 1 },
      [],
    ),
    { status: "ready" },
  );
  expect(ready[0]).toContain("Server validation: valid=true");
  expect(ready[2]).toBe("Server diagnostic codes: none");
});

test("L1 scenario-6 prompt is natural and the shared host prompt covers image.search", () => {
  const scenario = scenarioById("image-search");
  expect(scenario).toBeDefined();
  const prompt = scenario!.prompt;
  expect(prompt).toBe(
    "Find me an image of the Eiffel Tower and tell me its history in detail — how it was built, what it was for, and why it matters today.",
  );
  expect(prompt).not.toMatch(/<\/?[A-Z][A-Za-z0-9]*/);
  expect(prompt).not.toContain("IMMEDIATELY");
  expect(prompt).not.toContain("NO paragraph before it");
  expect(prompt).not.toContain('id="eiffel"');
  expect(prompt).not.toContain("args=");
  expect(prompt).not.toContain("200+ words");
  expect("systemHint" in scenario!).toBe(false);

  // Demo response still places the Image tag immediately after the heading.
  const demo = scenario!.demoResponse;
  const headingIndex = demo.indexOf("# Eiffel Tower");
  const tagIndex = demo.indexOf('<Image id="eiffel"');
  expect(headingIndex).toBeGreaterThanOrEqual(0);
  expect(tagIndex).toBeGreaterThan(headingIndex);
  expect(demo.slice(headingIndex + "# Eiffel Tower".length, tagIndex).trim()).toBe("");
  const checked = checkAnswer(demo, {
    specs: labComponentSpecs(),
    tools: ["image.search", "weather.forecast"],
  });
  expect(checked.stats.valid).toBe(true);
  expect(checked.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

  const system = labSystemPrompt();
  expect(system).toContain("`image.search`");
  expect(system).toContain("allowlisted https image URL");
  expect(system).toContain("source of an Image component");
  expect(system).toContain("{ src, url, alt, results }");
  expect(system).toContain("Host rendering guidance:");
  expect(system).toContain("so tool results can arrive before the answer ends");
  expect(system).not.toContain("NO paragraph before it");
  expect(system).not.toContain("not q");

  const messages = buildGatewayMessages({
    history: [{ role: "user", content: "Find an image" }],
  });
  expect(messages[0].role).toBe("system");
  expect(messages[0].content).not.toContain("Scenario guidance:");
  expect(messages[0].content).not.toContain("IMMEDIATELY");

  const built = buildImageScenarioPrompt("Seattle skyline");
  expect(built).toBe(
    "Find me an image of Seattle skyline and tell me its history and significance in detail.",
  );
  expect(built).not.toContain("<Image");
  expect(built).not.toContain("id=");
  expect(built).not.toContain("args=");
  expect(imageIdForQuery("Eiffel Tower")).toBe("eiffel");
  expect(imageIdForQuery("Seattle skyline")).toBe("seattle-skyline");
  expect(imageIdForQuery("  ")).toBe("image");
});

test("L1 direct client tool fallback, missing-tool W_UNKNOWN_TOOL and error patch", async () => {
  const tools = createLabClientTools({
    gatewayUrl: () => "http://127.0.0.1:8788",
  });
  const result = (await tools["image.search"](
    { query: "Eiffel Tower" },
    {},
  )) as Record<string, unknown>;
  expect(result.src).toBe("http://127.0.0.1:8788/lab/sample-image.png");
  expect(result.url).toBe("http://127.0.0.1:8788/lab/sample-image.png");
  expect(result.alt).toBe("Eiffel Tower");

  const tag =
    '<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" />';

  // (1) Direct mode with the registered client tool: scheduler patches data.
  const scheduler = new ClientSourceScheduler({
    tools: { "image.search": tools["image.search"] },
    specs: labComponentSpecs(),
  });
  const store = createAnswerStore({ sources: scheduler });
  store.pushDelta(tag);
  await tick();
  const data = store.getData("eiffel") as Record<string, unknown>;
  expect(data.src).toBe("http://127.0.0.1:8788/lab/sample-image.png");
  expect(store.getDataError("eiffel")).toBeUndefined();
  expect(store.hasDiagnostic(W_UNKNOWN_TOOL)).toBe(false);
  expect(store.hasDiagnostic(W_URL_BLOCKED)).toBe(false);
  store.dispose();

  // (2) Direct mode with NO client tool: W_UNKNOWN_TOOL + error slot, no crash.
  const noToolScheduler = new ClientSourceScheduler({
    tools: {},
    specs: labComponentSpecs(),
  });
  const noToolStore = createAnswerStore({ sources: noToolScheduler });
  noToolStore.pushDelta(tag);
  await tick();
  expect(noToolStore.isDisposed).toBe(false);
  expect(noToolStore.hasDiagnostic(W_UNKNOWN_TOOL)).toBe(true);
  expect(noToolStore.getDataError("eiffel")).toBe("Unknown tool: image.search");
  expect(noToolStore.getData("eiffel")).toEqual({
    error: "Unknown tool: image.search",
  });
  const diagnosticCodes = noToolStore.diagnostics().map((d) => d.code);
  expect(diagnosticCodes).toContain(W_UNKNOWN_TOOL);
  noToolStore.dispose();

  // (3) call('image.search', ...) action without a tool: W_UNKNOWN_TOOL, no state write.
  const actionStore = createAnswerStore({ tools: {} });
  const action = await actionStore.executeAction(
    "call('image.search', { query: 'Eiffel Tower' }, 'out')",
  );
  expect(action.status).toBe("failed");
  expect(actionStore.hasDiagnostic(W_UNKNOWN_TOOL)).toBe(true);
  expect(actionStore.has("out")).toBe(false);
  actionStore.dispose();

  // (4) Server/tool error patch shape: error slot -> { error } and getDataError.
  const errorStore = createAnswerStore();
  errorStore.ingest({ type: "answer.patch", key: "eiffel", error: "Source request failed" });
  expect(errorStore.getDataError("eiffel")).toBe("Source request failed");
  expect(errorStore.getData("eiffel")).toEqual({ error: "Source request failed" });
  // Patch before the tag renders is cached and wins once the tag arrives.
  errorStore.pushDelta(tag);
  expect(errorStore.getData("eiffel")).toEqual({ error: "Source request failed" });
  errorStore.dispose();
});

// ---------------------------------------------------------------------------
// L2: headless UI
// ---------------------------------------------------------------------------

test("L2 gateway image scenario: skeleton before patch, early patch, trace validation and debug drawer", async () => {
  const app = await open("./image-gateway.tsx", {
    clock: {},
    width: 1280,
    height: 840,
  });
  await app.waitFor("text:Intelligent UI Lab");
  await waitTextContains(app, "Models: 1");
  await app.waitFor("text:Image search early trigger");
  expect(app.value("label:Image query")).toBe("Eiffel Tower");

  // Preset queries update the query field.
  await app.press("label:Preset: Seattle skyline");
  await app.waitUntil(
    () => (app.value("label:Image query") ?? "") === "Seattle skyline",
  );
  await app.press("label:Preset: Eiffel Tower");
  await app.waitUntil(
    () => (app.value("label:Image query") ?? "") === "Eiffel Tower",
  );

  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");

  await app.press("label:Run Image Search");

  // Stream is gated before the patch timer: the tag is closed and Image
  // shows its loading skeleton while answer.patch has not arrived yet.
  await waitTextContains(app, "Loading image…");
  await waitTextContains(app, "Image state: Skeleton (loading placeholder)");
  await waitTextContains(app, "Patch arrived: waiting");
  await waitTextContains(app, "Tag closed: t=0 ms");
  expect(app.texts().join("\n")).not.toContain("Patch arrived: t=");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");
  expect(app.texts().join("\n")).not.toContain("Image unavailable: Eiffel Tower");
  const panelLayout = layoutOf(app, "id:image-lab-panel");
  expect(panelLayout.width).toBeLessThanOrEqual(1280);
  const rootLayout = layoutOf(app, "id:lab-root");
  expect(rootLayout.width).toBeLessThanOrEqual(1280);

  // Advance to the patch frame (t=120ms): skeleton is replaced by the image.
  await clock.fastForward(120);
  await waitTextContains(app, "Patch arrived: t=120 ms (key=eiffel)");
  await waitTextContains(app, "Image state: Image (allowed URL)");
  await app.waitUntil(() => !app.texts().join("\n").includes("Loading image…"));
  // URL-allowlist acceptance is distinct from pixel network load: the panel
  // state is `image` (not `blocked`) and no W_URL_BLOCKED diagnostic fires.
  expect(app.texts().join("\n")).not.toContain("state=blocked");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");

  // Advance to the trailing prose, then answer.done + trace fetch.
  await clock.fastForward(120);
  await waitTextContains(app, "wrought-iron lattice tower");
  await clock.fastForward(120);
  await app.waitFor("text:Done");
  await waitTextContains(app, "Answer done: t=360 ms");
  await waitTextContains(app, "Lead time: 240 ms (patch before done: yes)");
  await waitTextContains(app, "Server validation: valid=true");
  await waitTextContains(app, "tags=1");
  await waitTextContains(app, "nodes=1");
  await waitTextContains(app, "Server diagnostics: E=0 W=1 I=0");
  await waitTextContains(app, "Server diagnostic codes: W_UNKNOWN_PROP");
  expect(app.texts().join("\n")).not.toContain("Your interactive content is unavailable");

  // Details toggle shows the raw answer and target metadata.
  await app.press("label:Image details");
  await waitTextContains(app, "Raw answer");
  expect(app.texts().join("\n")).toContain('<Image id="eiffel"');

  // Debug drawer surfaces the same server validation stats + codes.
  await app.press("label:Debug drawer");
  await waitTextContains(app, "Server validation: valid=true");
  await waitTextContains(app, "Server diagnostics: E=0 W=1 I=0");
  await waitTextContains(app, "Server diagnostic codes: W_UNKNOWN_PROP");
  await waitTextContains(app, "W_UNKNOWN_PROP — demo trace warning");
  const debugLayout = layoutOf(app, "id:lab-debug");
  expect(debugLayout.x + debugLayout.width).toBeLessThanOrEqual(1281);
});

test("L2 direct image scenario: client image.search tool patches the loopback sample", async () => {
  const app = await open("./image-direct.tsx", {
    clock: {},
    width: 1200,
    height: 840,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await advanceUntil(app, () =>
    app.texts().join("\n").includes("Image state: Image (allowed URL)"),
  );
  await waitTextContains(app, "Patch arrived: t=");
  await app.waitUntil(() => !app.texts().join("\n").includes("Loading image…"));
  const text = app.texts().join("\n");
  expect(text).toContain("Image state: Image (allowed URL)");
  expect(text).not.toContain("state=blocked");
  expect(text).not.toContain("W_UNKNOWN_TOOL");
  expect(text).not.toContain("W_URL_BLOCKED");
  expect(text).not.toContain("Your interactive content is unavailable");
  // Direct stream finishes cleanly.
  await advanceUntil(app, () => app.texts().join("\n").includes("Done"));
  await app.waitFor("text:Done");
});

test("L2 direct image scenario without client tool: W_UNKNOWN_TOOL placeholder, no crash", async () => {
  const app = await open("./image-no-tool.tsx", {
    clock: {},
    width: 1200,
    height: 840,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await advanceUntil(app, () =>
    app.texts().join("\n").includes("Image unavailable: Eiffel Tower"),
  );
  await waitTextContains(app, "Image unavailable: Eiffel Tower");
  await waitTextContains(app, "W_UNKNOWN_TOOL");
  await waitTextContains(app, "Local diagnostic codes: W_UNKNOWN_TOOL");
  await waitTextContains(app, "Image state: Placeholder (tool error)");
  expect(app.texts().join("\n")).not.toContain("Your interactive content is unavailable");
  expect(app.texts().join("\n")).not.toContain("Loading image…");
});

test("L2 blocked image URLs: stable placeholders, W_URL_BLOCKED and zero external requests", async () => {
  const app = await open("./image-blocked.tsx", {
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await waitTextContains(app, "Image unavailable: Evil image");
  await waitTextContains(app, "Image unavailable: JS image");
  await waitTextContains(app, "Image unavailable: Data image");
  await waitTextContains(app, "W_URL_BLOCKED");
  await waitTextContains(app, "Image state: Placeholder (blocked URL)");
  await waitTextContains(app, "Local diagnostic codes: W_URL_BLOCKED");
  expect(app.texts().join("\n")).not.toContain("Your interactive content is unavailable");
  const requested = app.requests();
  for (const request of requested) {
    expect(JSON.stringify(request)).not.toContain("evil-unlisted.example.org");
    expect(JSON.stringify(request)).not.toContain("javascript:");
    expect(JSON.stringify(request)).not.toContain("data:image");
  }
});

test("L2 tool error patch: sanitized error slot renders Image error placeholder", async () => {
  const app = await open("./image-tool-error.tsx", {
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await waitTextContains(app, "Image unavailable: Eiffel Tower");
  await waitTextContains(app, "Image state: Placeholder (tool error)");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");
  expect(app.texts().join("\n")).not.toContain("Your interactive content is unavailable");
});

test("L2 replay of recorded real trace on manual clock: skeleton, patch, final image and metrics", async () => {
  const app = await open("./image-replay.tsx", {
    clock: {},
    width: 1100,
    height: 840,
  });
  await app.waitFor("label:Start replay");
  await waitTextContains(app, "Replay metrics: patchBeforeDone=true");
  await waitTextContains(app, "imageState=image");
  await app.press("label:Start replay");
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");

  // Advance to just after the tag closes (t=4222) but before the patch (t=7066).
  await clock.fastForward(4250);
  await waitTextContains(app, "Loading image…");
  expect(app.texts().join("\n")).not.toContain("Image unavailable: Eiffel Tower");

  // Advance past the recorded answer.patch (t=7066).
  await clock.fastForward(2850);
  await app.waitUntil(() => !app.texts().join("\n").includes("Loading image…"));
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");
  expect(app.texts().join("\n")).not.toContain("state=blocked");

  // Advance past answer.done (t=8804).
  await clock.fastForward(1800);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Diagnostic codes: none");
});

test("L2 trace fetch error: panel shows trace unavailable instead of pending", async () => {
  const app = await open("./image-trace-error.tsx", {
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await app.waitFor("text:Done");
  await waitTextContains(app, "Server validation: unavailable (");
  await waitTextContains(app, "Trace not found");
  await waitTextContains(
    app,
    "Server diagnostics: unavailable (local diagnostics still shown)",
  );
  await waitTextContains(app, "Local diagnostics: E=0 W=0 I=0");
  await waitTextContains(app, "TraceRequests: 1");
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("Server validation: pending");
  expect(joined).not.toContain("Your interactive content is unavailable");
});

test("L2 Stop image search aborts the paused stream and ignores late patch/done", async () => {
  const app = await open("./image-stop.tsx", {
    clock: {},
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Image search early trigger");
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");
  await app.press("label:Run Image Search");
  await waitTextContains(app, "Loading image…");
  await waitTextContains(app, "Patch arrived: waiting");
  expect(app.enabled("label:Stop image search")).toBe(true);
  await app.press("label:Stop image search");
  await app.waitFor("text:Aborted");
  await app.waitUntil(() => !app.enabled("label:Stop image search"));
  await app.waitUntil(() => app.enabled("label:Run Image Search"));

  // Let the paused stream's late patch/done timer fire on the manual clock.
  await clock.fastForward(1500);
  const after = app.texts().join("\n");
  expect(after).not.toContain("LATE-FRAME");
  expect(after).not.toContain("Patch arrived: t=");
  expect(after).not.toContain("Image state: Image (allowed URL)");
  expect(after).not.toContain("Your interactive content is unavailable");
});

test("L2 scenario switch mid-run does not crash and image panel ignores other scenarios", async () => {
  const app = await open("./image-stop.tsx", {
    clock: {},
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Image search early trigger");
  await app.press("label:Run Image Search");
  await waitTextContains(app, "Loading image…");
  await waitTextContains(app, "Streaming…");

  // Switch away while streaming: panel unmounts, stream is still abortable.
  await app.press("label:Scenario: Plain chit-chat");
  await app.waitUntil(() => app.layout("id:image-lab-panel") === null);
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
  await app.press("label:Stop");
  await app.waitFor("text:Aborted");
  // Switch back: the aborted image run is selected without crashing.
  await app.press("label:Scenario: Image search early trigger");
  await app.waitFor("text:Image search early trigger");
  expect(app.layout("id:image-lab-panel")).not.toBeNull();
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 image panel ignores weather answer when no image run exists yet", async () => {
  const app = await open("./lab-host-gateway.tsx", {
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:Intelligent UI Lab");
  await waitTextContains(app, "Models: 3");
  await app.press("label:Scenario: Two-city weather comparison");
  await app.press("label:Send");
  await waitTextContains(app, "Unique streamed marker: ALPHA-ONCE");
  await app.waitFor("text:Done");

  await app.press("label:Scenario: Image search early trigger");
  await app.waitFor("text:Image search early trigger");
  await waitTextContains(app, "No image run yet — press Run Image Search to start.");
  await app.press("label:Image details");
  await waitTextContains(app, "Raw answer");
  await waitTextContains(app, "(empty)");
  await waitTextContains(app, "Target: none · no tag · none · no src");
  // The weather answer remains in the conversation but never becomes the
  // image panel's target/details text.
  const texts = app.texts();
  expect(texts.filter((text) => text === "(empty)").length).toBe(1);
  expect(texts.some((text) => text.includes("Target: none"))).toBe(true);
});

test("L2 image scenario screenshots: skeleton, image result and blocked placeholder (light/dark)", async () => {
  const gateway = await open("./image-gateway.tsx", {
    clock: {},
    width: 1280,
    height: 1400,
  });
  await gateway.waitFor("text:Image search early trigger");
  await waitTextContains(gateway, "Models: 1");
  await gateway.press("label:Run Image Search");
  await waitTextContains(gateway, "Loading image…");
  await gateway.setColorScheme("light");
  const lightBg = styleOf(gateway, "id:lab-root").backgroundColor;
  await saveShot(gateway, "/tmp/iui-screenshots/iu22-skeleton-light.png");
  await gateway.setColorScheme("dark");
  await gateway.waitUntil(
    () => styleOf(gateway, "id:lab-root").backgroundColor !== lightBg,
  );
  await saveShot(gateway, "/tmp/iui-screenshots/iu22-skeleton-dark.png");

  const clock = gateway.clock;
  if (clock === null) throw new Error("manual clock expected");
  await clock.fastForward(360);
  await gateway.waitFor("text:Done");
  await waitTextContains(gateway, "Server validation: valid=true");
  await gateway.setColorScheme("light");
  await saveShot(gateway, "/tmp/iui-screenshots/iu22-image-light.png");
  await gateway.setColorScheme("dark");
  await saveShot(gateway, "/tmp/iui-screenshots/iu22-image-dark.png");

  const blocked = await open("./image-blocked.tsx", {
    width: 1280,
    height: 1400,
  });
  await blocked.press("label:Run Image Search");
  await waitTextContains(blocked, "Image unavailable: Evil image");
  await blocked.setColorScheme("light");
  await saveShot(blocked, "/tmp/iui-screenshots/iu22-blocked-light.png");
  await blocked.setColorScheme("dark");
  await saveShot(blocked, "/tmp/iui-screenshots/iu22-blocked-dark.png");

  // Accessible controls exist for keyboard users.
  expect(accByRole(gateway, "button", "Run Image Search")).toBeDefined();
  expect(accByRole(gateway, "textbox", "Image query")).toBeDefined();
});
