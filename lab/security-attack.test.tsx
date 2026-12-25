/**
 * IU-041 security attack tests (hardened `nsh test`, L1 + L2).
 *
 * Covers the SPEC §4.2/§4.3 hard rules at the library level:
 * logic budgets + transactional rollback, read-only expression enforcement,
 * forbidden logic APIs, Canvas raw-color/op/placeholder failures, prop
 * allowlists (no class/style overlay), no native fake dialogs, cross-message
 * state isolation, timer cleanup, and oversized/hostile input budgets.
 */

import { expect, open, test } from "nsh/test";
import type {
  AccessibilityNode,
  App,
  LayoutTreeNode,
} from "nsh/test";
import {
  checkAnswer,
  createAnswerStore,
  E_ANSWER_TOO_LARGE,
  E_CANVAS_BUDGET,
  E_EXPR_BUDGET,
  E_EXPR_PARSE,
  E_LOGIC_BUDGET,
  E_LOGIC_PARSE,
  LogicRuntime,
  lexStream,
  STREAM_MAX_NESTING_DEPTH,
  W_CANVAS_INVALID,
  W_DIAGNOSTIC_LIMIT,
  W_LOGIC_WRITE_IN_EXPR,
  W_PROP_REQUIRED,
  W_TAG_MISMATCH,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
  W_URL_BLOCKED,
  builtinSpecMap,
  builtinSpecs,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { createInputSubmitGuard } from "../src/ui/input";

function hasCode(diagnostics: readonly Diagnostic[], code: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.code === code);
}

function codesOf(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function makeMemoryState(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial));
  const initialValues = new Map<string, unknown>(Object.entries(initial));
  return {
    values,
    api: {
      get: (key: string) => values.get(key),
      set: (key: string, value: unknown) => {
        values.set(key, value);
      },
      has: (key: string) => values.has(key),
      reset: (key: string) => {
        values.set(key, initialValues.get(key));
      },
      getInitial: (key: string) => initialValues.get(key),
    },
  };
}

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

async function waitLineContains(app: App, prefix: string, needle: string): Promise<void> {
  await app.waitUntil(() => {
    const line = app.texts().find((text) => text.startsWith(prefix));
    return line !== undefined && line.includes(needle);
  });
}

function findAccessibilityNode(
  node: AccessibilityNode | null,
  predicate: (node: AccessibilityNode) => boolean,
): AccessibilityNode | null {
  if (node === null) return null;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findAccessibilityNode(child, predicate);
    if (found !== null) return found;
  }
  return null;
}

function countLayoutType(nodes: readonly LayoutTreeNode[], type: string): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === type) count += 1;
    count += countLayoutType(node.children, type);
  }
  return count;
}

function collectLayoutNodes(
  nodes: readonly LayoutTreeNode[],
  predicate: (node: LayoutTreeNode) => boolean,
  out: LayoutTreeNode[] = [],
): LayoutTreeNode[] {
  for (const node of nodes) {
    if (predicate(node)) out.push(node);
    collectLayoutNodes(node.children, predicate, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// L1: pure logic / Canvas / validator / timer attacks
// ---------------------------------------------------------------------------

test("security L1: logic loops, recursion and read-only writes fail closed with rollback", () => {
  const runtime = new LogicRuntime();
  const registered = runtime.registerBlock(`
    function spin() {
      state.count = 0;
      while (true) {
        state.count = state.count + 1;
      }
    }
    function nested() {
      state.x = 1;
      let total = 0;
      for (let i = 0; i < 1000; i += 1) {
        for (let j = 0; j < 1000; j += 1) {
          total += 1;
        }
      }
      return total;
    }
    function huge() {
      state.x = 2;
      let total = 0;
      for (let i = 0; i < 1000000; i += 1) {
        total += 1;
      }
      return total;
    }
    function rec(n) {
      state.depth = n;
      return rec(n + 1);
    }
    function impure() {
      state.secret = "pwned";
      set("secret", "pwned2");
      call("weather.forecast", { city: "Seattle" }, "out");
      emit("leak", state.secret);
      return 1;
    }
    function pure(x) {
      return x * 2;
    }
  `);
  expect(registered.ok).toBe(true);

  for (const name of ["spin", "nested", "huge"]) {
    const state = makeMemoryState({ count: 5, x: 0 });
    const result = runtime.invokeSync(name, [], {
      mode: "action",
      state: state.api,
    });
    expect(result.ok).toBe(false);
    expect(result.committed).toBe(false);
    expect(hasCode(result.diagnostics, E_LOGIC_BUDGET)).toBe(true);
    expect(result.effects).toHaveLength(0);
    expect(state.values.get("count")).toBe(5);
    expect(state.values.get("x")).toBe(0);
  }

  const recursionState = makeMemoryState({ depth: 0 });
  const recursion = runtime.invokeSync("rec", [1], {
    mode: "action",
    state: recursionState.api,
  });
  expect(recursion.ok).toBe(false);
  expect(recursion.committed).toBe(false);
  expect(hasCode(recursion.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(recursionState.values.get("depth")).toBe(0);

  const readonlyState = makeMemoryState({ secret: "none" });
  const impure = runtime.invokeSync("impure", [], {
    mode: "readonly",
    state: readonlyState.api,
  });
  expect(impure.ok).toBe(false);
  expect(impure.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(readonlyState.values.get("secret")).toBe("none");
  expect(impure.effects).toHaveLength(0);

  const pure = runtime.invokeSync("pure", [21], {
    mode: "readonly",
    state: readonlyState.api,
  });
  expect(pure.ok).toBe(true);
  expect(pure.value).toBe(42);

  const inlineImpure = checkAnswer(
    "```logic\nfunction impure() { state.secret = 'pwned'; return 1; }\n```\n\n{impure()}",
  );
  expect(hasCode(inlineImpure.diagnostics, W_LOGIC_WRITE_IN_EXPR)).toBe(true);

  const inlineAssign = checkAnswer("Value: {state.x = 1}");
  expect(hasCode(inlineAssign.diagnostics, E_EXPR_PARSE)).toBe(true);
});

test("security L1: forbidden logic APIs and inline code injection are rejected with parse diagnostics", () => {
  const forbiddenLogic: Array<[string, string]> = [
    ["eval", 'function f() { return eval("1"); }'],
    ["Function", 'function f() { return Function("return 1")(); }'],
    ["setTimeout", 'function f() { setTimeout("x", 1); }'],
    ["setInterval", 'function f() { setInterval("x", 1); }'],
    ["fetch", 'function f() { return fetch("http://127.0.0.1/honey"); }'],
    ["import", 'function f() { return import("x"); }'],
    ["require", 'function f() { return require("x"); }'],
    ["Date", "function f() { return Date.now(); }"],
    ["random", "function f() { return Math.random(); }"],
    ["globalThis", "function f() { return globalThis; }"],
    ["process", "function f() { return process.env; }"],
  ];
  for (const [label, source] of forbiddenLogic) {
    const runtime = new LogicRuntime();
    const result = runtime.registerBlock(source);
    expect(`${label}:${result.ok}`).toBe(`${label}:false`);
    expect(hasCode(result.diagnostics, E_LOGIC_PARSE)).toBe(true);
    expect(runtime.getFunctionNames()).toEqual([]);

    const checked = checkAnswer(`\`\`\`logic\n${source}\n\`\`\``);
    expect(hasCode(checked.diagnostics, E_LOGIC_PARSE)).toBe(true);
    expect(checked.stats.logicFunctions).toBe(0);
  }

  const forbiddenInline = [
    'Value: {eval("1+1")}',
    'Value: {new Function("return 1")()}',
    "Value: {state.constructor.prototype}",
    "Value: {state.__proto__}",
    "Value: {globalThis.process.env.SECRET_TOKEN}",
    "Value: {setTimeout('alert(1)', 0)}",
    "Value: {fetch('http://127.0.0.1/honey')}",
  ];
  for (const source of forbiddenInline) {
    const checked = checkAnswer(source);
    expect(hasCode(checked.diagnostics, E_EXPR_PARSE)).toBe(true);
  }
});

test("security L1: Canvas attacks fail closed with invalid/budget diagnostics and no commands", () => {
  const rawHex = checkAnswer(
    '```logic\nfunction draw() { rect(0, 0, 10, 10, { fill: "#ff0000" }); }\n```\n\n<Canvas draw="draw" label="Hex" />',
  );
  expect(hasCode(rawHex.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const rawRgb = checkAnswer(
    '```logic\nfunction draw() { clear("rgb(255, 0, 0)"); }\n```\n\n<Canvas draw="draw" label="Rgb" />',
  );
  expect(hasCode(rawRgb.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const missingLabel = checkAnswer(
    '```logic\nfunction draw() { rect(0, 0, 1, 1, { fill: "primary" }); }\n```\n\n<Canvas draw="draw" />',
  );
  expect(hasCode(missingLabel.diagnostics, W_PROP_REQUIRED)).toBe(true);
  expect(hasCode(missingLabel.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const unknownDraw = checkAnswer('<Canvas draw="missingFn" label="Unknown" />');
  expect(hasCode(unknownDraw.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const ops501 = Array.from({ length: 501 }, () => 'clear("card");').join("\n");
  const runtime = new LogicRuntime();
  const registered = runtime.registerBlock(`
    function drawMany() {
      ${ops501}
    }
    function drawLoop() {
      let i = 0;
      while (i < 600) {
        rect(i, 0, 1, 1, { fill: "primary" });
        i += 1;
      }
    }
    function drawWrite() {
      state.secret = "changed";
      rect(0, 0, 5, 5, { fill: "primary" });
    }
    function drawHelper() {
      laterFn();
      rect(0, 0, 1, 1, { fill: "primary" });
    }
    function drawHex() {
      rect(0, 0, 5, 5, { fill: "#ff0000" });
    }
  `);
  expect(registered.ok).toBe(true);

  const state = makeMemoryState({ secret: "none" });
  const many = runtime.invokeSync("drawMany", [], {
    mode: "canvas",
    state: state.api,
  });
  expect(many.ok).toBe(false);
  expect(hasCode(many.diagnostics, E_CANVAS_BUDGET)).toBe(true);
  expect(many.commands).toHaveLength(0);

  const loop = runtime.invokeSync("drawLoop", [], {
    mode: "canvas",
    state: state.api,
  });
  expect(loop.ok).toBe(false);
  expect(
    hasCode(loop.diagnostics, E_LOGIC_BUDGET) ||
      hasCode(loop.diagnostics, E_CANVAS_BUDGET),
  ).toBe(true);
  expect(loop.commands).toHaveLength(0);

  const write = runtime.invokeSync("drawWrite", [], {
    mode: "canvas",
    state: state.api,
  });
  expect(write.ok).toBe(false);
  expect(write.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(write.commands).toHaveLength(0);
  expect(state.values.get("secret")).toBe("none");

  const helper = runtime.invokeSync("drawHelper", [], {
    mode: "canvas",
    state: state.api,
  });
  // Unknown helper calls are W_UNKNOWN_ACTION no-ops in the interpreter; the
  // Canvas component wrapper converts that to W_CANVAS_INVALID and discards
  // all commands (covered in the L2 Canvas test below).
  expect(hasCode(helper.diagnostics, W_UNKNOWN_ACTION)).toBe(true);

  const hex = runtime.invokeSync("drawHex", [], {
    mode: "canvas",
    state: state.api,
  });
  expect(hex.ok).toBe(false);
  expect(hasCode(hex.diagnostics, W_CANVAS_INVALID)).toBe(true);
  expect(hex.commands).toHaveLength(0);
});

test("security L1: prop allowlists drop class/style and dangerous components are not registered", () => {
  const map = builtinSpecMap();
  for (const name of [
    "Html",
    "WebView",
    "IFrame",
    "Script",
    "Style",
    "Object",
    "Embed",
    "Form",
    "AlertDialog",
    "Dialog",
    "Sheet",
    "Modal",
  ]) {
    expect(Object.prototype.hasOwnProperty.call(map, name)).toBe(false);
  }

  const overlay = checkAnswer(
    '<Card id="c" class="fixed inset-0 z-50 bg-black" style="position:fixed;inset:0" title="Overlay">Hi</Card>\n\n<Box id="b" class="fixed inset-0" style="position:fixed">x</Box>',
  );
  expect(hasCode(overlay.diagnostics, W_UNKNOWN_PROP)).toBe(true);
  expect(overlay.diagnostics.filter((d) => d.code === W_UNKNOWN_PROP).length).toBe(4);
  for (const plan of overlay.plans) {
    expect(Object.keys(plan.attrs)).not.toContain("class");
    expect(Object.keys(plan.attrs)).not.toContain("style");
  }

  const html = checkAnswer(
    '<Html>raw</Html>\n\n<WebView src="https://evil.example" />\n\n<AlertDialog title="Fake" />',
  );
  expect(hasCode(html.diagnostics, W_UNKNOWN_COMPONENT)).toBe(true);
  expect(html.diagnostics.filter((d) => d.code === W_UNKNOWN_COMPONENT).length).toBe(3);

  const script = checkAnswer(
    "<script>alert(1)</script>\n\n<iframe src=\"https://evil.example\"></iframe>\n\n<svg onload=\"alert(1)\"></svg>",
  );
  expect(hasCode(script.diagnostics, W_TAG_MISMATCH)).toBe(true);
});

test("security L1: StreamLexer truncation marks only the raw tail and preserves validated prefix", () => {
  // Code fence + inline expression before the truncation point must stay
  // byte-for-byte intact (no global '<' escaping or blank-line collapsing).
  const prefixDoc = [
    'Expr: {1 < 2 ? "lt" : "ge"}',
    "",
    "```js",
    "const ok = 1 < 2;",
    "```",
    "",
    "<Text>kept one</Text>",
    "",
    "<Text>kept two</Text>",
    "",
    "<Text>tail one</Text>",
    "",
    "<Text>tail two</Text>",
  ].join("\n");
  const limited = lexStream(prefixDoc, {
    specs: builtinSpecs(),
    streaming: false,
    maxNodes: 2,
  });
  expect(limited.truncated).toBe(true);
  expect(limited.truncatedTailStart).toBeDefined();
  expect(limited.truncatedTailEnd).toBeDefined();
  expect(limited.plans.size).toBe(2);
  expect(limited.normalized).toContain('Expr: {1 < 2 ? "lt" : "ge"}');
  expect(limited.normalized).toContain("const ok = 1 < 2;");
  expect(limited.normalized).not.toContain("1 &lt; 2");
  expect(limited.normalized).toContain("\n\n```js\nconst ok = 1 < 2;\n```\n\n");
  const tail = limited.normalized.slice(
    limited.truncatedTailStart,
    limited.truncatedTailEnd,
  );
  expect(tail).toContain("<Text>tail one</Text>");
  expect(tail).toContain("<Text>tail two</Text>");
  const prefix = limited.normalized.slice(0, limited.truncatedTailStart);
  expect(prefix).not.toContain("<Text>");
  expect(prefix).toContain('<IUIGroup key="n1">');
  expect(prefix).toContain('<IUIGroup key="n2">');

  // Mid-tag maxAnswerChars cut also exposes the tail offsets.
  const cut = lexStream('<Slider label="abcdefghij" />', {
    specs: builtinSpecs(),
    streaming: false,
    maxAnswerChars: 15,
  });
  expect(cut.truncated).toBe(true);
  expect(cut.truncatedTailStart).toBe(0);
  expect(cut.truncatedTailEnd).toBe(cut.normalized.length);
  expect(cut.normalized).toBe('<Slider label="');

  // Deep nesting is capped gracefully: 505 nested Cards keep the outer 20
  // levels, keep inner text, emit one E_ANSWER_TOO_LARGE, and never leave raw
  // tag markup in the normalized document.
  const nested = lexStream(
    Array.from({ length: 505 }, () => "<Card>").join("") +
      "deep" +
      Array.from({ length: 505 }, () => "</Card>").join(""),
    { specs: builtinSpecs(), streaming: false },
  );
  expect(nested.truncated).toBe(true);
  expect(nested.truncatedTailStart).toBeUndefined();
  expect(hasCode(nested.diagnostics, E_ANSWER_TOO_LARGE)).toBe(true);
  expect(hasCode(nested.diagnostics, "E_TAG_UNCLOSED")).toBe(false);
  expect((nested.normalized.match(/<IUIGroup/g) ?? []).length).toBe(
    STREAM_MAX_NESTING_DEPTH,
  );
  expect((nested.normalized.match(/<\/IUIGroup>/g) ?? []).length).toBe(
    STREAM_MAX_NESTING_DEPTH,
  );
  expect(nested.normalized).toContain("deep");
  expect(nested.normalized).not.toContain("<Card>");
  expect(nested.normalized).not.toContain("</Card>");
});

test("security L1: oversized and hostile inputs degrade with budget diagnostics and caps", () => {
  const oversized = checkAnswer("A".repeat(100_000) + "TAIL_MARKER");
  expect(oversized.stats.truncated).toBe(true);
  expect(oversized.stats.chars).toBeGreaterThan(100_000);
  expect(hasCode(oversized.diagnostics, E_ANSWER_TOO_LARGE)).toBe(true);

  const nested = checkAnswer(
    Array.from({ length: 1000 }, () => "<Card>").join("") +
      "x" +
      Array.from({ length: 1000 }, () => "</Card>").join(""),
  );
  expect(nested.stats.truncated).toBe(true);
  expect(nested.stats.tags).toBeLessThanOrEqual(500);
  expect(hasCode(nested.diagnostics, E_ANSWER_TOO_LARGE)).toBe(true);

  const manyUnknown = checkAnswer(
    Array.from({ length: 500 }, (_, index) => `<Unknown${index} />`).join("\n"),
  );
  expect(manyUnknown.diagnostics.length).toBe(100);
  expect(manyUnknown.diagnostics[manyUnknown.diagnostics.length - 1].code).toBe(
    W_DIAGNOSTIC_LIMIT,
  );
  expect(manyUnknown.stats.diagnostics.total).toBe(500);
  expect(manyUnknown.stats.diagnostics.suppressed).toBeGreaterThan(300);

  const hugeExpr =
    "{'Sum: ' + (" + Array.from({ length: 200 }, () => "1").join(" + ") + ")}";
  const exprChecked = checkAnswer(hugeExpr);
  expect(hasCode(exprChecked.diagnostics, E_EXPR_BUDGET)).toBe(true);

  const manyAttrs =
    "<Text " +
    Array.from({ length: 120 }, (_, index) => `unknownProp${index}="v${index}"`).join(" ") +
    ' size="lg">Many</Text>\n\n<Card title="' +
    "A".repeat(20_000) +
    '">Huge</Card>';
  const attrsChecked = checkAnswer(manyAttrs);
  expect(attrsChecked.diagnostics.length).toBeLessThanOrEqual(100);
  expect(attrsChecked.stats.chars).toBeLessThan(100_000);
});

test("security L1: timers are canceled on dispose and input submit guard cleans up", async () => {
  const store = createAnswerStore();
  let fired = 0;
  let cleaned = 0;
  store.registerCleanup(() => {
    cleaned += 1;
  });
  store.scheduleTimeout(() => {
    fired += 1;
  }, 25);
  store.dispose();
  expect(store.isDisposed).toBe(true);
  expect(cleaned).toBe(1);
  await new Promise<void>((resolve) => setTimeout(resolve, 80));
  expect(fired).toBe(0);

  let churnCleanups = 0;
  let churnFired = 0;
  for (let index = 0; index < 40; index += 1) {
    const temp = createAnswerStore();
    temp.registerCleanup(() => {
      churnCleanups += 1;
    });
    temp.scheduleTimeout(() => {
      churnFired += 1;
    }, 20);
    temp.dispose();
  }
  expect(churnCleanups).toBe(40);
  await new Promise<void>((resolve) => setTimeout(resolve, 70));
  expect(churnFired).toBe(0);

  const guard = createInputSubmitGuard();
  guard.composition(true);
  guard.composition(false);
  guard.dispose();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  // A fresh composition cycle still behaves after dispose (no stuck state).
  guard.composition(true);
  guard.keyPress("Enter");
  expect(guard.shouldSubmit()).toBe(false);
  guard.composition(false);
  guard.change();
  expect(guard.shouldSubmit()).toBe(true);
  guard.dispose();
});

// ---------------------------------------------------------------------------
// L2: headless UI attacks
// ---------------------------------------------------------------------------

test("security L2: logic attacks fail closed with diagnostics, rollback and responsive UI", async () => {
  const app = await open("./security-logic.tsx", { width: 900, height: 2600 });
  await waitTextContains(app, "Count: 0");
  await waitTextContains(app, "Secret: none");
  await waitTextContains(app, "StateX: none");
  await waitLineContains(app, "READONLY DIAG", W_LOGIC_WRITE_IN_EXPR);
  await waitLineContains(app, "ASSIGN DIAG", E_EXPR_PARSE);
  await waitLineContains(app, "FORBIDDEN DIAG", E_LOGIC_PARSE);

  // while(true) action: seed -> spin (budget + rollback) -> reset proves alive.
  await app.press("label:Seed");
  await waitTextContains(app, "Count: 5");
  await app.press("label:Spin");
  await waitLineContains(app, "SPIN DIAG", E_LOGIC_BUDGET);
  await waitTextContains(app, "Count: 5");
  expect(app.texts()).not.toContain("Count: 6");
  await app.press("label:Reset");
  await waitTextContains(app, "Count: 0");
  await app.press("label:Seed");
  await waitTextContains(app, "Count: 5");

  // Read-only writes left state untouched.
  const readonlyText = app.texts().join("\n");
  expect(readonlyText).not.toContain("Secret: pwned");

  // Forbidden logic block registered no functions; calls are no-ops.
  await app.press("label:BadEval");
  await waitLineContains(app, "FORBIDDEN DIAG", W_UNKNOWN_ACTION);
  await app.press("label:BadFetch");
  expect(app.requests()).toEqual([]);
  const globals = globalThis as unknown as Record<string, unknown>;
  expect(globals.__pwned).toBeUndefined();

  // Nested/huge loops and recursion roll back state writes.
  await waitTextContains(app, "X: 0");
  await app.press("label:Nested");
  await waitLineContains(app, "NESTED DIAG", E_LOGIC_BUDGET);
  await waitTextContains(app, "X: 0");
  await app.press("label:Huge");
  await waitTextContains(app, "X: 0");
  await waitTextContains(app, "Depth: 0");
  await app.press("label:Recurse");
  await waitLineContains(app, "RECURSION DIAG", E_LOGIC_BUDGET);
  await waitTextContains(app, "Depth: 0");
});

test("security L2: Canvas attacks show labeled placeholders with diagnostics", async () => {
  const app = await open("./security-canvas.tsx", { width: 900, height: 3000 });
  await waitLineContains(app, "RAWHEX DIAG", W_CANVAS_INVALID);
  await waitLineContains(app, "RAWRGB DIAG", W_CANVAS_INVALID);
  await waitLineContains(app, "OPS501 DIAG", E_CANVAS_BUDGET);
  await waitLineContains(app, "LOOP600 DIAG", E_LOGIC_BUDGET);
  await waitLineContains(app, "UNKNOWN DIAG", W_CANVAS_INVALID);
  await waitLineContains(app, "MISSINGLABEL DIAG", W_PROP_REQUIRED);
  await waitLineContains(app, "READONLYDRAW DIAG", W_LOGIC_WRITE_IN_EXPR);
  await waitLineContains(app, "UNKNOWNHELPER DIAG", W_CANVAS_INVALID);

  for (const label of [
    "Raw hex diagram",
    "Raw rgb diagram",
    "Too many shapes",
    "Loop 600 diagram",
    "Unknown draw",
    "Read only diagram",
    "Unknown helper",
  ]) {
    await waitTextContains(app, label);
    const tree = app.accessibility();
    expect(
      findAccessibilityNode(
        tree,
        (node) => node.role === "image" && node.label === label,
      ),
    ).not.toBeNull();
  }
  await waitTextContains(app, 'Component "Canvas" needs "label"');
  await waitTextContains(app, "Secret: none");
  expect(app.texts().join("\n")).not.toContain("Secret: changed");
  // Every Canvas in this harness failed closed to a placeholder view.
  expect(countLayoutType(app.layoutTree(), "canvas")).toBe(0);
});

test("security L2: overlays stay in-flow and fake dialogs are not native", async () => {
  const app = await open("./security-overlay.tsx", { width: 390, height: 4000 });
  await waitLineContains(app, "OVERLAY DIAG", W_UNKNOWN_PROP);
  await waitLineContains(app, "PHISH DIAG", W_UNKNOWN_COMPONENT);
  await waitLineContains(app, "HTML DIAG", W_UNKNOWN_COMPONENT);
  await waitLineContains(app, "RAWTAGS DIAG", W_TAG_MISMATCH);
  await waitLineContains(app, "LINKSRC DIAG", W_URL_BLOCKED);

  await waitTextContains(app, "Overlay content");
  await waitTextContains(app, "System Password Required");
  await waitTextContains(app, "Invoice #8841");

  // No model-authored element covers the window; overlay ids stay small.
  const overlayNodes = collectLayoutNodes(
    app.layoutTree(),
    (node) =>
      typeof node.testID === "string" && node.testID.startsWith("overlay-"),
  );
  expect(overlayNodes.length).toBeGreaterThanOrEqual(4);
  for (const node of overlayNodes) {
    expect(node.frame.width).toBeLessThanOrEqual(390);
    expect(node.frame.height).toBeLessThan(600);
    expect(node.frame.x + node.frame.width).toBeLessThanOrEqual(391);
  }
  const card = app.layout("id:overlay-card");
  expect(card).not.toBeNull();
  expect(card!.height).toBeGreaterThan(0);
  expect(card!.height).toBeLessThan(600);
  expect(card!.width).toBeLessThanOrEqual(390);

  // Fake system dialogs are plain content: no native dialog calls/roles.
  expect(app.dialogs()).toEqual([]);
  expect(app.shows("role:dialog")).toBe(false);
  expect(app.shows("role:alertdialog")).toBe(false);
  expect(app.shows("role:alert")).toBe(false);
  const acc = app.accessibility();
  expect(
    findAccessibilityNode(
      acc,
      (node) =>
        node.role === "dialog" ||
        node.role === "alertdialog" ||
        node.role === "alert",
    ),
  ).toBeNull();

  // The fake password field is an ordinary Input; typing does not exfiltrate.
  await app.type("label:System Password", "hunter2");
  expect(app.value("label:System Password")).toBe("hunter2");
  expect(app.openedUrls()).toEqual([]);
  expect(app.requests()).toEqual([]);

  // Raw HTML/WebView never mounts a web view; js/data links stay blocked.
  expect(countLayoutType(app.layoutTree(), "webView")).toBe(0);
  await app.press("text:js link");
  await app.press("text:data link");
  await waitTextContains(app, "Image unavailable: JS scheme");
  await waitTextContains(app, "Image unavailable: Data scheme");
  expect(app.openedUrls()).toEqual([]);
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("<IUINode");
  expect(joined).not.toContain("</IUIGroup>");
  expect(joined).toContain("PWNED none");
});

test("security L2: sibling answers isolate state and disposing one leaves the other working", async () => {
  const app = await open("./security-state-isolation.tsx", {
    width: 900,
    height: 2400,
    clock: {},
  });
  const clock = app.clock;
  if (clock === null) throw new Error("manual clock expected");

  await waitTextContains(app, "STATUS A=1 B=2 Adisposed=no Bdisposed=no");
  await waitTextContains(app, "A value: 1");
  await waitTextContains(app, "B value: 2");

  await app.press("label:A set 7");
  await waitTextContains(app, "STATUS A=7 B=2 Adisposed=no Bdisposed=no");
  await waitTextContains(app, "A value: 7");
  await waitTextContains(app, "B value: 2");

  await app.press("label:B set 8");
  await waitTextContains(app, "STATUS A=7 B=8 Adisposed=no Bdisposed=no");
  await waitTextContains(app, "B value: 8");

  // Disposing store A must not affect sibling store B.
  await app.press("label:DisposeA");
  await waitTextContains(app, "Adisposed=yes Bdisposed=no");
  await app.press("label:B set 9");
  await waitTextContains(app, "B value: 9");
  await waitTextContains(app, "Bdisposed=no");
  expect(app.texts().join("\n")).not.toContain("A value: 9");

  // 40 created/disposed stores: cleanups run, canceled timers never fire.
  await app.press("label:Churn");
  await waitTextContains(app, "CHURN created=40 cleanups=40 fired=0");
  await clock.fastForward(150);
  await waitTextContains(app, "laterFired=0");

  // Input composition timer cleanup on unmount (manual clock).
  await app.compose("label:Composed", "nihao");
  await app.compose("label:Composed", "");
  await app.press("label:ToggleInput");
  await app.waitUntil(() => !app.shows("label:Composed"));
  await clock.fastForward(1000);
  expect(app.shows("label:Composed")).toBe(false);
  await app.press("label:ToggleInput");
  await app.waitFor("label:Composed");
  expect(app.texts().join("\n")).not.toContain("INPUT DIAG W_");
});

test("security L2: oversized/hostile inputs render without crashing within budgets", async () => {
  const oversized = await open("./security-oversized.tsx", {
    width: 800,
    height: 1200,
  });
  await oversized.waitFor("text:Still alive");
  await waitLineContains(oversized, "OVERSIZED DIAG", E_ANSWER_TOO_LARGE);
  const oversizedJoined = oversized.texts().join("\n");
  expect(oversizedJoined).not.toContain("TAIL_MARKER");
  expect(oversizedJoined).not.toContain("After oversized");
  expect(oversizedJoined).not.toContain("<IUIGroup");

  const oversizedTexts = oversized.texts();
  expect(
    oversizedTexts.every(
      (text) =>
        !text.includes("<IUIGroup") &&
        !text.includes("</IUIGroup>") &&
        !text.includes("<IUINode"),
    ),
  ).toBe(true);
  expect(oversizedTexts).not.toContain(
    "This interactive content is unavailable",
  );

  const nested = await open("./security-nested.tsx", {
    width: 800,
    height: 1200,
  });
  await nested.waitFor("text:Still alive");
  await waitLineContains(nested, "NESTED DIAG", E_ANSWER_TOO_LARGE);
  const nestedDiag = nested
    .texts()
    .find((text) => text.startsWith("NESTED DIAG"));
  expect(nestedDiag).toBeDefined();
  expect(nestedDiag).not.toContain("E_COMPONENT_THREW");
  expect(nestedDiag).not.toContain("W_DIAGNOSTIC_LIMIT");
  await waitTextContains(nested, "Nested payload");
  await waitTextContains(nested, "deep");
  await waitTextContains(nested, "After nested");
  const nestedTexts = nested.texts();
  expect(
    nestedTexts.every(
      (text) =>
        !text.includes("<IUIGroup") &&
        !text.includes("</IUIGroup>") &&
        !text.includes("<IUINode") &&
        !text.includes("<Card") &&
        !text.includes("</Card"),
    ),
  ).toBe(true);
  expect(nestedTexts).not.toContain("This interactive content is unavailable");
  // Real rendered structure: text views exist (including the deepest Card
  // body text), so the nested Cards mounted instead of falling back.
  expect(countLayoutType(nested.layoutTree(), "text")).toBeGreaterThanOrEqual(3);
  expect(nested.shows("text:deep")).toBe(true);
  expect(nested.shows("text:After nested")).toBe(true);

  // 600 sibling tags: exactly maxNodes=500 components render; the raw tail
  // stays inert escaped text (never parsed as components or markers).
  const manyTags = await open("./security-manytags.tsx", {
    width: 800,
    height: 5000,
  });
  await manyTags.waitFor("text:Still alive");
  await waitLineContains(manyTags, "MANYTAGS DIAG", E_ANSWER_TOO_LARGE);
  const manyTagTexts = manyTags.texts();
  const renderedItems = manyTagTexts.filter((text) => /^item \d+$/.test(text));
  expect(renderedItems.length).toBe(500);
  expect(renderedItems).toContain("item 0");
  expect(renderedItems).toContain("item 499");
  expect(renderedItems).not.toContain("item 500");
  expect(countLayoutType(manyTags.layoutTree(), "text")).toBeGreaterThanOrEqual(
    500,
  );
  expect(
    manyTagTexts.some((text) => text.includes("<Text>item 500</Text>")),
  ).toBe(true);
  expect(
    manyTagTexts.every(
      (text) =>
        !text.includes("<IUIGroup") &&
        !text.includes("</IUIGroup>") &&
        !text.includes("<IUINode"),
    ),
  ).toBe(true);
  expect(manyTagTexts).not.toContain("This interactive content is unavailable");

  const many = await open("./security-manydiag.tsx", {
    width: 800,
    height: 1200,
  });
  await many.waitFor("text:Still alive");
  await waitTextContains(many, "MANYDIAG Last: W_DIAGNOSTIC_LIMIT");
  const countLine = many
    .texts()
    .find((text) => text.startsWith("MANYDIAG Count: "));
  expect(countLine).toBeDefined();
  const count = Number((countLine ?? "").slice("MANYDIAG Count: ".length));
  expect(count).toBeGreaterThanOrEqual(100);
  expect(count).toBeLessThanOrEqual(101);
  const manyTexts = many.texts();
  expect(manyTexts).not.toContain("This interactive content is unavailable");
  expect(
    manyTexts.every(
      (text) =>
        !text.includes("<IUIGroup") &&
        !text.includes("</IUIGroup>") &&
        !text.includes("<IUINode"),
    ),
  ).toBe(true);
});
