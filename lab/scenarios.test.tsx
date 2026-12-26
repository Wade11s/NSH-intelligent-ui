import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App, LayoutTreeNode } from "nsh/test";
import {
  checkAnswer,
  E_LOGIC_BUDGET,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { labComponentSpecs } from "./app/specs";
import { LAB_SCENARIOS, scenarioById } from "./app/scenarios";
import { labSystemPrompt } from "./app/prompt";
import {
  SCENARIO_TRACE_DATA,
  type ScenarioTraceEntry,
} from "./scenario-traces-data";
import {
  traceEntriesFor,
  traceMetricsFor,
  traceTextFor,
} from "./scenario-harness";

const KNOWN_TOOLS = [
  "weather.forecast",
  "image.search",
  "pace.history",
  "weather.sample",
  "image.sample",
];

const TOOL_MAP = Object.fromEntries(KNOWN_TOOLS.map((name) => [name, {}]));

const SCENARIO_IDS = [
  "weather-compare",
  "bagel-scaling",
  "pace-5k",
  "draft-diff",
  "quiz-form",
  "chit-chat",
  "image-search",
  "custom-primitive",
] as const;

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function layoutOf(app: App, selector: string) {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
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

function countLayoutType(nodes: readonly LayoutTreeNode[], type: string): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === type) count += 1;
    count += countLayoutType(node.children, type);
  }
  return count;
}

async function waitForAcc(
  app: App,
  predicate: (node: AccessibilityNode) => boolean,
): Promise<void> {
  await app.waitUntil(() => findNode(app.accessibility(), predicate) !== undefined);
}

function manualClock(app: App) {
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");
  return clock;
}

async function saveShot(app: App, path: string): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes("real platform") ||
      message.includes("headless") ||
      message.includes("unsupported")
    ) {
      return false;
    }
    throw error;
  }
}

function traceDiagnostics(entries: readonly ScenarioTraceEntry[]): {
  diagnostics: Array<Record<string, unknown>>;
  stats: Record<string, unknown> | null;
} {
  for (const entry of entries) {
    if (entry.type === "trace.diagnostics") {
      return {
        diagnostics: Array.isArray(entry.diagnostics)
          ? (entry.diagnostics as Array<Record<string, unknown>>)
          : [],
        stats:
          entry.stats !== null && typeof entry.stats === "object"
            ? (entry.stats as Record<string, unknown>)
            : null,
      };
    }
  }
  return { diagnostics: [], stats: null };
}

function errorCount(diagnostics: readonly Diagnostic[]): number {
  return diagnostics.filter((d) => d.severity === "error").length;
}

function parseCanvasDebug(app: App): {
  frames: number;
  ops: number;
  texts: string;
  mounts: number;
  codes: string;
} | null {
  const line = app
    .texts()
    .find((text) => text.startsWith("Canvas: frames="));
  if (line === undefined) return null;
  const match =
    /^Canvas: frames=(\d+) ops=(\d+)(?: ok=(?:yes|no))? texts=(.*) mounts=(\d+)(?: Codes: (.*))?$/.exec(
      line,
    );
  if (match === null) return null;
  return {
    frames: Number(match[1]),
    ops: Number(match[2]),
    texts: match[3],
    mounts: Number(match[4]),
    codes: (match[5] ?? "").trim(),
  };
}

// ---------------------------------------------------------------------------
// L1: curated traces, checkAnswer, prompts and timeline metrics
// ---------------------------------------------------------------------------

test("L1 curated scenario traces pass checkAnswer with clean server stats and early patches", () => {
  const expected: Record<
    string,
    {
      model: string;
      tags: number;
      nodes: number;
      plans: number;
      logicFunctions: number;
      patchKeys: string[];
      doneMs: number;
    }
  > = {
    "weather-compare": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 5,
      nodes: 5,
      plans: 5,
      logicFunctions: 0,
      patchKeys: ["seattle-temp", "portland-temp"],
      doneMs: 4921,
    },
    "bagel-scaling": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 3,
      nodes: 3,
      plans: 3,
      logicFunctions: 2,
      patchKeys: [],
      doneMs: 2532,
    },
    "pace-5k": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 1,
      nodes: 1,
      plans: 1,
      logicFunctions: 0,
      patchKeys: ["pace"],
      doneMs: 2514,
    },
    "draft-diff": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 1,
      nodes: 1,
      plans: 1,
      logicFunctions: 0,
      patchKeys: [],
      doneMs: 1556,
    },
    "quiz-form": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 5,
      nodes: 5,
      plans: 5,
      logicFunctions: 1,
      patchKeys: [],
      doneMs: 1718,
    },
    "chit-chat": {
      model: "zhipu/glm-5.4",
      tags: 0,
      nodes: 0,
      plans: 0,
      logicFunctions: 0,
      patchKeys: [],
      doneMs: 6333,
    },
    "image-search": {
      model: "auto/kimi-k3.2-flash",
      tags: 1,
      nodes: 1,
      plans: 1,
      logicFunctions: 0,
      patchKeys: ["eiffel"],
      doneMs: 11501,
    },
    "custom-primitive": {
      model: "workbuddy-ai/deepseek-v4.1-flash-sg",
      tags: 4,
      nodes: 4,
      plans: 4,
      logicFunctions: 2,
      patchKeys: [],
      doneMs: 8352,
    },
  };

  for (const id of SCENARIO_IDS) {
    const trace = SCENARIO_TRACE_DATA[id];
    expect(trace).toBeDefined();
    expect(trace.header.model).toBe(expected[id].model);
    const entries = trace.entries;
    let lastT = -1;
    for (const entry of entries) {
      expect(entry.t).toBeGreaterThanOrEqual(lastT);
      lastT = entry.t;
    }
    const text = traceTextFor(id);
    expect(text.length).toBeGreaterThan(100);
    const checked = checkAnswer(text, {
      specs: labComponentSpecs(),
      tools: TOOL_MAP,
    });
    expect(checked.stats.valid).toBe(true);
    expect(errorCount(checked.diagnostics)).toBe(0);
    expect(checked.stats.tags).toBe(expected[id].tags);
    expect(checked.stats.nodes).toBe(expected[id].nodes);
    expect(checked.stats.plans).toBe(expected[id].plans);
    expect(checked.stats.logicFunctions).toBe(expected[id].logicFunctions);
    if (id === "custom-primitive") {
      expect(checked.stats.logicFunctionNames).toEqual([
        "drawSunset",
        "advanceSunset",
      ]);
    }

    const diag = traceDiagnostics(entries);
    expect(diag.diagnostics).toHaveLength(0);
    expect(diag.stats).not.toBeNull();
    expect(diag.stats!.valid).toBe(true);
    expect(diag.stats!.chars).toBe(text.length);
    expect(diag.stats!.tags).toBe(expected[id].tags);
    expect(diag.stats!.nodes).toBe(expected[id].nodes);
    expect(diag.stats!.plans).toBe(expected[id].plans);
    expect(diag.stats!.logicFunctions).toBe(expected[id].logicFunctions);

    const metrics = traceMetricsFor(id);
    expect(metrics.doneMs).toBe(expected[id].doneMs);
    expect(metrics.patches.map((patch) => patch.key)).toEqual(
      expected[id].patchKeys,
    );
    if (expected[id].patchKeys.length > 0) {
      expect(metrics.patchBeforeDone).toBe(true);
      expect(metrics.leadMs).toBeGreaterThan(0);
    }
  }

  // Exact curated trace timeline metrics (patch/done timestamps are preserved
  // exactly; merged delta chunks carry the first chunk's t).
  const weather = traceMetricsFor("weather-compare");
  expect(weather.ttftMs).toBe(1845);
  expect(weather.firstTagMs).toBe(1845);
  expect(weather.patches).toEqual([
    { key: "seattle-temp", tMs: 3016, kind: "data" },
    { key: "portland-temp", tMs: 3114, kind: "data" },
  ]);
  expect(weather.doneMs).toBe(4921);
  expect(weather.leadMs).toBe(1807);

  const bagel = traceMetricsFor("bagel-scaling");
  expect(bagel.ttftMs).toBe(988);
  expect(bagel.firstTagMs).toBe(1176);
  expect(bagel.doneMs).toBe(2532);

  const pace = traceMetricsFor("pace-5k");
  expect(pace.ttftMs).toBe(1072);
  expect(pace.firstTagMs).toBe(1240);
  expect(pace.patches).toEqual([{ key: "pace", tMs: 1240, kind: "data" }]);
  expect(pace.doneMs).toBe(2514);
  expect(pace.leadMs).toBe(1274);

  const draft = traceMetricsFor("draft-diff");
  expect(draft.ttftMs).toBe(689);
  expect(draft.firstTagMs).toBe(808);
  expect(draft.doneMs).toBe(1556);

  const quiz = traceMetricsFor("quiz-form");
  expect(quiz.ttftMs).toBe(692);
  expect(quiz.firstTagMs).toBe(837);
  expect(quiz.doneMs).toBe(1718);

  const chat = traceMetricsFor("chit-chat");
  expect(chat.ttftMs).toBe(2616);
  expect(chat.firstTagMs).toBeNull();
  expect(chat.doneMs).toBe(6333);

  const image = traceMetricsFor("image-search");
  expect(image.ttftMs).toBe(1935);
  expect(image.firstTagMs).toBe(1935);
  expect(image.patches).toEqual([{ key: "eiffel", tMs: 4695, kind: "data" }]);
  expect(image.doneMs).toBe(11501);
  expect(image.leadMs).toBe(6806);

  const primitive = traceMetricsFor("custom-primitive");
  expect(primitive.ttftMs).toBe(6074);
  expect(primitive.firstTagMs).toBe(7448);
  expect(primitive.doneMs).toBe(8352);
});

test("L1 scenario prompts are natural user requests and the shared system prompt guides components", () => {
  for (const scenario of LAB_SCENARIOS) {
    expect(scenario.prompt.length).toBeGreaterThan(10);
    // User prompts state the need only; they never teach component syntax,
    // props, placement or response structure.
    expect(scenario.prompt).not.toMatch(/<\/?[A-Z][A-Za-z0-9]*/);
    expect(scenario.prompt).not.toContain("IMMEDIATELY");
    expect(scenario.prompt).not.toContain("source=");
    expect(scenario.prompt).not.toContain("bind=");
    expect(scenario.prompt).not.toContain("args={");
    expect(scenario.prompt).not.toContain("onPress");
    expect(scenario.prompt).not.toContain("```");
    expect(scenario.prompt).not.toContain("plain Markdown");
    expect(scenario.prompt).not.toContain("no tags");
    expect("systemHint" in scenario).toBe(false);
  }

  const weather = scenarioById("weather-compare")!;
  expect(weather.prompt).toContain("weather");
  expect(weather.prompt).toContain("Seattle");
  expect(weather.prompt).toContain("Portland");

  const bagel = scenarioById("bagel-scaling")!;
  expect(bagel.prompt).toContain("bagel recipe");
  expect(bagel.prompt).toContain("60 g flour");
  expect(bagel.prompt).toContain("36 g water");

  const pace = scenarioById("pace-5k")!;
  expect(pace.prompt).toContain("last eight 5K paces");

  const diff = scenarioById("draft-diff")!;
  expect(diff.prompt).toContain("We will ship the beta on Friday");
  expect(diff.prompt).toContain("We will publish a summary every week.");

  const quiz = scenarioById("quiz-form")!;
  expect(quiz.prompt).toContain("quiz form");
  expect(quiz.prompt).toContain("Math or Science");

  const chat = scenarioById("chit-chat")!;
  expect(chat.prompt).toContain("chat");

  const primitive = scenarioById("custom-primitive")!;
  expect(primitive.prompt).toContain("sunset simulator");

  const system = labSystemPrompt();
  expect(system).toContain("### WeatherCard");
  expect(system).toContain("`weather.forecast`");
  expect(system).toContain("`pace.history`");
  expect(system).toContain("Chart-ready rows");
  expect(system).toContain("Host rendering guidance:");
  expect(system).toContain("source-bound Stat/Card");
  expect(system).not.toContain("Scenario guidance:");
});

// ---------------------------------------------------------------------------
// L2: replayed scenarios on the manual clock
// ---------------------------------------------------------------------------

test("L2 weather scenario: skeleton -> data without layout jump, side-by-side cards and early patches", async () => {
  const app = await open("./scenario-weather.tsx", {
    clock: {},
    width: 1200,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);

  // After the Row/Cards/Stats tags close (2144) but before either weather
  // patch (3016/3114): both cards show loading skeletons side by side.
  await clock.fastForward(2900);
  await waitTextContains(app, "Loading…");
  await waitTextContains(app, "Patches: none");
  expect(app.texts().join("\n")).not.toContain("°C");

  const seaTitleBefore = layoutOf(app, "text:Seattle");
  const pdxTitleBefore = layoutOf(app, "text:Portland");
  const seaStatBefore = layoutOf(app, "id:seattle-temp");
  const pdxStatBefore = layoutOf(app, "id:portland-temp");
  // Side-by-side, not two stacked duplicate cards.
  expect(pdxTitleBefore.x - seaTitleBefore.x).toBeGreaterThan(100);
  expect(Math.abs(pdxTitleBefore.y - seaTitleBefore.y)).toBeLessThanOrEqual(2);
  expect(pdxStatBefore.x - seaStatBefore.x).toBeGreaterThan(100);
  expect(Math.abs(pdxStatBefore.y - seaStatBefore.y)).toBeLessThanOrEqual(2);

  // Advance past both patches (3016, 3114): skeleton -> data.
  await clock.fastForward(300);
  await app.waitUntil(() => !app.texts().join("\n").includes("Loading…"));
  await waitTextContains(app, "Patches: seattle-temp,portland-temp");
  await waitTextContains(app, "°C");

  const seaTitleAfter = layoutOf(app, "text:Seattle");
  const pdxTitleAfter = layoutOf(app, "text:Portland");
  const seaStatAfter = layoutOf(app, "id:seattle-temp");
  const pdxStatAfter = layoutOf(app, "id:portland-temp");
  // No layout jump when skeletons are replaced by values.
  expect(Math.abs(seaTitleAfter.x - seaTitleBefore.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(seaTitleAfter.y - seaTitleBefore.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(pdxTitleAfter.x - pdxTitleBefore.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(pdxTitleAfter.y - pdxTitleBefore.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(seaStatAfter.x - seaStatBefore.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(seaStatAfter.y - seaStatBefore.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(pdxStatAfter.x - pdxStatBefore.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(pdxStatAfter.y - pdxStatBefore.y)).toBeLessThanOrEqual(2);
  // Still side by side after data arrives.
  expect(pdxTitleAfter.x - seaTitleAfter.x).toBeGreaterThan(100);
  expect(Math.abs(pdxTitleAfter.y - seaTitleAfter.y)).toBeLessThanOrEqual(2);

  await clock.fastForward(2000);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Done: 4921");
  await waitTextContains(app, "Codes: none");
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 bagel scenario: mid-stream slider change 3 -> 7 survives later tokens and scales text", async () => {
  const app = await open("./scenario-bagel.tsx", {
    clock: {},
    width: 1000,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);

  // Replay only up to the Slider mount (tag closes inside delta at t=1176).
  await clock.fastForward(1200);
  await app.waitFor("label:Bagels");
  await waitTextContains(app, "bagels=3");
  await waitTextContains(app, "Flour needed: 180 g");
  await waitTextContains(app, "Water needed: 108 g");
  expect(app.texts().join("\n")).not.toContain("The recipe scales linearly");

  // Mid-stream drag before the remaining answer.delta tokens arrive.
  await app.drag("label:Bagels", { x: 360 });
  await waitTextContains(app, "bagels=7");
  await waitTextContains(app, "Flour needed: 420 g");
  await waitTextContains(app, "Water needed: 252 g");
  expect(accByRole(app, "adjustable", "Bagels")?.value).toBe("7");

  // Feed the remaining deltas + answer.done (t=2532).
  await clock.fastForward(2000);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "The recipe scales linearly");
  // The mid-stream value survived later tokens and finalization.
  await waitTextContains(app, "bagels=7");
  await waitTextContains(app, "Flour needed: 420 g");
  await waitTextContains(app, "Water needed: 252 g");
  expect(accByRole(app, "adjustable", "Bagels")?.value).toBe("7");
  await waitTextContains(app, "Codes: none");
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 pace scenario: Chart renders tool data; empty/error/invalid JSON degrade cleanly", async () => {
  const app = await open("./scenario-pace.tsx", {
    clock: {},
    width: 1000,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);

  await clock.fastForward(1300);
  await waitTextContains(app, "Patches: pace");
  await waitForAcc(
    app,
    (node) =>
      node.role === "image" &&
      node.label === "Last eight 5K paces (line chart)",
  );
  const plot = accByRole(app, "image", "Last eight 5K paces (line chart)");
  expect(plot?.value).toBe("8 points");
  await waitTextContains(app, "Run");
  await waitTextContains(app, "Pace (min/km)");
  const chartLayout = layoutOf(app, "id:pace");
  expect(chartLayout.width).toBeGreaterThan(300);

  await clock.fastForward(1500);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Codes: none");

  // Degradation harness: empty data, empty patch, error patch, invalid JSON.
  const degrade = await open("./scenario-pace-degradation.tsx", {
    width: 1000,
    height: 1400,
  });
  await waitTextContains(degrade, "No run data yet.");
  await waitTextContains(degrade, "Loading chart…");
  await waitTextContains(degrade, "{not json}");
  expect(degrade.texts().join("\n")).not.toContain("E_COMPONENT_THREW");

  await degrade.press("label:Patch pace data");
  await waitForAcc(
    degrade,
    (node) =>
      node.role === "image" &&
      node.label === "Pace history (line chart)",
  );
  expect(accByRole(degrade, "image", "Pace history (line chart)")?.value).toBe(
    "8 points",
  );

  await degrade.press("label:Patch empty data");
  await waitTextContains(degrade, "No pace history yet.");

  await degrade.press("label:Patch error");
  await waitTextContains(degrade, "Chart unavailable");
  await waitTextContains(degrade, "{not json}");
});

test("L2 draft diff scenario: unified Diff renders added and removed lines", async () => {
  const app = await open("./scenario-diff.tsx", {
    clock: {},
    width: 1000,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);
  await clock.fastForward(1600);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Done: 1556");
  const joined = app.texts().join("\n");
  // Removed / changed line evidence.
  expect(joined).toContain("We will ship the beta on Friday and gather feedback.");
  // Added / changed line evidence.
  expect(joined).toContain(
    "We will ship the beta on Thursday, then gather feedback from design partners.",
  );
  expect(joined).toContain("We will publish a summary every week.");
  // Unchanged line stays visible once.
  expect(joined).toContain("The rollout stays limited to the core team.");
  const diffLayout = layoutOf(app, "id:draft-diff");
  expect(diffLayout.width).toBeGreaterThan(400);
  await waitTextContains(app, "Codes: none");
  expect(joined).not.toContain("Your interactive content is unavailable");
});

test("L2 quiz form scenario: typing Input, toggling Checkbox and pressing Submit updates state/confirmation", async () => {
  const app = await open("./scenario-quiz.tsx", {
    clock: {},
    width: 1000,
    height: 1000,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);
  await clock.fastForward(1800);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Fill in the form and press Submit when you are ready.");

  // Bound controls are rendered with accessible roles/labels.
  expect(accByName(app, "Your name")).toBeDefined();
  expect(accByRole(app, "combobox", "Topic")).toBeDefined();
  expect(accByRole(app, "checkbox", "I agree to the quiz rules")).toBeDefined();
  expect(accByRole(app, "button", "Submit")).toBeDefined();

  await app.type("label:Your name", "Ada");
  await waitTextContains(app, "name=Ada");
  await app.press("label:I agree to the quiz rules");
  await waitTextContains(app, "agree=true");
  await app.press("label:Submit");
  await waitTextContains(app, "submitted=true");
  await waitTextContains(app, "Submitted! Thanks for answering.");
  await waitTextContains(app, "Codes: none");
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 chit-chat scenario stays pure Markdown with zero component plans or controls", async () => {
  const app = await open("./scenario-chat.tsx", {
    clock: {},
    width: 1000,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);
  await clock.fastForward(6400);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Done: 6333");
  await waitTextContains(app, "Codes: none");
  const joined = app.texts().join("\n");
  expect(joined).toContain("How's your day going so far?");
  expect(joined).toContain("there's a lot I can help with");
  expect(joined).toContain("what's on your mind today?");
  expect(joined).not.toContain("Your interactive content is unavailable");
  expect(app.accessibility()).not.toBeNull();
  for (const role of ["button", "adjustable", "textbox", "combobox", "checkbox", "switch"]) {
    expect(
      findNode(app.accessibility(), (node) => node.role === role),
    ).toBeUndefined();
  }
  const checked = checkAnswer(traceTextFor("chit-chat"), {
    specs: labComponentSpecs(),
    tools: TOOL_MAP,
  });
  expect(checked.stats.tags).toBe(0);
  expect(checked.stats.nodes).toBe(0);
  expect(checked.plans).toHaveLength(0);
});

test("L2 image scenario: skeleton before patch, allowlisted image after patch, blocked URL fallback", async () => {
  const app = await open("./scenario-image.tsx", {
    clock: {},
    width: 1000,
    height: 900,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);

  // Tag closes at 2223; patch arrives at 4695.
  await clock.fastForward(2500);
  await waitTextContains(app, "Loading image…");
  await waitTextContains(app, "Patches: none");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");

  await clock.fastForward(2500);
  await app.waitUntil(() => !app.texts().join("\n").includes("Loading image…"));
  await waitTextContains(app, "Patches: eiffel");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");
  // Concrete evidence available in the headless/web harness: the allowlisted
  // NshImage is mounted (accessible label + layout image node) and neither the
  // error placeholder nor W_URL_BLOCKED appears. Bitmap decode/onLoad is not
  // observable here (the Web screenshot captures the pre-onLoad frame); the
  // onError transition is covered by display.test.tsx `failImages` and the
  // loopback sample allowlist path by image-search.test.tsx.
  await app.waitUntil(() => accByName(app, "Eiffel Tower") !== undefined);
  const imageLayout = layoutOf(app, "id:eiffel");
  expect(imageLayout.width).toBeGreaterThan(200);
  expect(countLayoutType(app.layoutTree(), "image")).toBeGreaterThanOrEqual(1);
  expect(app.texts().join("\n")).not.toContain("Image unavailable: Eiffel Tower");

  await clock.fastForward(7000);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Done: 11501");
  await waitTextContains(app, "Codes: none");

  // Blocked-URL fallback (existing scenario-6 harness).
  const blocked = await open("./image-blocked.tsx", {
    width: 1280,
    height: 900,
  });
  await blocked.waitFor("text:Image search early trigger");
  await blocked.press("label:Run Image Search");
  await waitTextContains(blocked, "Image unavailable: Evil image");
  await waitTextContains(blocked, "Image unavailable: JS image");
  await waitTextContains(blocked, "Image unavailable: Data image");
  await waitTextContains(blocked, "W_URL_BLOCKED");
  await waitTextContains(blocked, "Image state: Placeholder (blocked URL)");
  expect(blocked.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 custom primitive scenario: Canvas renders with label, redraws reactively, mounts stay stable", async () => {
  const app = await open("./scenario-primitive.tsx", {
    clock: {},
    width: 1000,
    height: 1000,
  });
  await app.waitFor("label:Start replay");
  await app.press("label:Start replay");
  const clock = manualClock(app);
  await clock.fastForward(8400);
  await waitTextContains(app, "Phase: done");
  await waitTextContains(app, "Done: 8352");
  await waitTextContains(app, "Time: 40 / 100");
  await app.waitUntil(() => parseCanvasDebug(app) !== null);
  const before = parseCanvasDebug(app)!;
  expect(before.frames).toBeGreaterThan(0);
  expect(before.ops).toBeGreaterThan(0);
  expect(before.mounts).toBe(1);
  expect(before.texts).toContain("Time 40");
  expect(before.codes).toBe("");
  await waitTextContains(app, "Codes: none");
  expect(
    findNode(
      app.accessibility(),
      (node) => node.role === "image" && node.label === "Sunset simulator",
    ),
  ).toBeDefined();
  const canvasLayout = layoutOf(app, "label:Sunset simulator");
  expect(canvasLayout.height).toBe(220);

  await app.press("label:Advance time");
  await waitTextContains(app, "Time: 55 / 100");
  await waitTextContains(app, "time=55");
  await app.waitUntil(() => {
    const current = parseCanvasDebug(app);
    return (
      current !== null &&
      current.frames > before.frames &&
      current.texts.includes("Time 55")
    );
  });
  const after = parseCanvasDebug(app)!;
  expect(after.ops).toBeGreaterThan(0);
  expect(after.mounts).toBe(before.mounts);
  expect(after.codes).toBe("");
  expect(app.texts().join("\n")).not.toContain(
    "Your interactive content is unavailable",
  );
});

test("L2 custom primitive budget variant: infinite loop records E_LOGIC_BUDGET, rolls back state and stays responsive", async () => {
  const app = await open("./scenario-primitive-budget.tsx", {
    width: 1000,
    height: 1000,
  });
  await waitTextContains(app, "Time: 40 / 100");
  await waitTextContains(app, "No state write committed");
  await app.waitUntil(() => parseCanvasDebug(app) !== null);
  const before = parseCanvasDebug(app)!;
  expect(before.frames).toBeGreaterThan(0);
  expect(before.mounts).toBe(1);

  await app.press("label:Trigger budget loop");
  await waitTextContains(app, E_LOGIC_BUDGET);
  const after = parseCanvasDebug(app)!;
  expect(after.codes).toContain(E_LOGIC_BUDGET);
  // The pre-loop state write was rolled back transactionally.
  await waitTextContains(app, "State: blocked=-");
  expect(app.texts().join("\n")).not.toContain("State write escaped");

  // The app remains responsive: Advance time still works and redraws Canvas.
  await app.press("label:Advance time");
  await waitTextContains(app, "Time: 55 / 100");
  await waitTextContains(app, "State: blocked=- time=55");
  await app.waitUntil(() => {
    const current = parseCanvasDebug(app);
    return (
      current !== null &&
      current.frames > before.frames &&
      current.texts.includes("Time 55")
    );
  });
  const afterAdvance = parseCanvasDebug(app)!;
  expect(afterAdvance.ops).toBeGreaterThan(0);
  expect(afterAdvance.mounts).toBe(before.mounts);
});

// ---------------------------------------------------------------------------
// L2 visual acceptance: screenshots (saved only on real targets, e.g. web)
// ---------------------------------------------------------------------------

test("L2 scenario screenshots: curated final states (real target only)", async () => {
  const saved: string[] = [];

  // 1. Weather comparison (after both patches).
  const weather = await open("./scenario-weather.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await weather.press("label:Start replay");
  await manualClock(weather).fastForward(5000);
  await waitTextContains(weather, "Phase: done");
  if (await saveShot(weather, "../docs/qa/screens/scenario-1-weather.png")) {
    saved.push("scenario-1-weather.png");
  }

  // 2. Bagel scaling (after done, slider at 7).
  const bagel = await open("./scenario-bagel.tsx", {
    clock: {},
    width: 1000,
    height: 760,
  });
  await bagel.press("label:Start replay");
  await manualClock(bagel).fastForward(2600);
  await waitTextContains(bagel, "Phase: done");
  await bagel.drag("label:Bagels", { x: 360 });
  await waitTextContains(bagel, "bagels=7");
  if (await saveShot(bagel, "../docs/qa/screens/scenario-2-bagel.png")) {
    saved.push("scenario-2-bagel.png");
  }

  // 3. 5K pace chart (after patch).
  const pace = await open("./scenario-pace.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await pace.press("label:Start replay");
  await manualClock(pace).fastForward(2600);
  await waitTextContains(pace, "Phase: done");
  await waitForAcc(
    pace,
    (node) =>
      node.role === "image" &&
      node.label === "Last eight 5K paces (line chart)",
  );
  if (await saveShot(pace, "../docs/qa/screens/scenario-3-pace.png")) {
    saved.push("scenario-3-pace.png");
  }

  // 4. Draft diff.
  const diff = await open("./scenario-diff.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await diff.press("label:Start replay");
  await manualClock(diff).fastForward(1600);
  await waitTextContains(diff, "Phase: done");
  if (await saveShot(diff, "../docs/qa/screens/scenario-4-diff.png")) {
    saved.push("scenario-4-diff.png");
  }

  // 5a. Quiz form (submitted).
  const quiz = await open("./scenario-quiz.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await quiz.press("label:Start replay");
  await manualClock(quiz).fastForward(1800);
  await waitTextContains(quiz, "Phase: done");
  await quiz.type("label:Your name", "Ada");
  await quiz.press("label:I agree to the quiz rules");
  await quiz.press("label:Submit");
  await waitTextContains(quiz, "Submitted! Thanks for answering.");
  if (await saveShot(quiz, "../docs/qa/screens/scenario-5a-quiz.png")) {
    saved.push("scenario-5a-quiz.png");
  }

  // 5b. Plain chit-chat.
  const chat = await open("./scenario-chat.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await chat.press("label:Start replay");
  await manualClock(chat).fastForward(6400);
  await waitTextContains(chat, "Phase: done");
  if (await saveShot(chat, "../docs/qa/screens/scenario-5b-chat.png")) {
    saved.push("scenario-5b-chat.png");
  }

  // 6. Image search (after patch).
  const image = await open("./scenario-image.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await image.press("label:Start replay");
  await manualClock(image).fastForward(12000);
  await waitTextContains(image, "Phase: done");
  if (await saveShot(image, "../docs/qa/screens/scenario-6-image.png")) {
    saved.push("scenario-6-image.png");
  }

  // 7. Sunset simulator (after advancing time once).
  const primitive = await open("./scenario-primitive.tsx", {
    clock: {},
    width: 900,
    height: 760,
  });
  await primitive.press("label:Start replay");
  await manualClock(primitive).fastForward(8400);
  await waitTextContains(primitive, "Phase: done");
  await primitive.press("label:Advance time");
  await waitTextContains(primitive, "Time: 55 / 100");
  if (await saveShot(primitive, "../docs/qa/screens/scenario-7-sunset.png")) {
    saved.push("scenario-7-sunset.png");
  }

  // 7b. Budget rollback state.
  const budget = await open("./scenario-primitive-budget.tsx", {
    width: 900,
    height: 760,
  });
  await waitTextContains(budget, "Time: 40 / 100");
  await budget.press("label:Trigger budget loop");
  await waitTextContains(budget, E_LOGIC_BUDGET);
  await waitTextContains(budget, "State: blocked=-");
  if (await saveShot(budget, "../docs/qa/screens/scenario-7-budget.png")) {
    saved.push("scenario-7-budget.png");
  }

  // On headless runs no files are written; on real targets all shots exist.
  expect(saved.length === 0 || saved.length === 9).toBe(true);
});
