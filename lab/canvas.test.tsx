import {
  expect,
  open,
  test,
  type AccessibilityNode,
  type App,
  type LayoutTreeNode,
} from "nsh/test";
import { computed, signal, token, type CanvasRenderingContext2D } from "nsh";
import {
  CanvasImpl as RootCanvasImpl,
  canvasComponent as rootCanvasComponent,
  canvasSpec as rootCanvasSpec,
  E_CANVAS_BUDGET,
  E_LOGIC_BUDGET,
  executeCanvasCommands as rootExecuteCanvasCommands,
  LogicRuntime,
  W_CANVAS_INVALID,
  W_LOGIC_WRITE_IN_EXPR,
  type Diagnostic,
} from "nsh-intelligent-ui";
import {
  buildSystemPrompt,
  builtinSpecs,
  checkAnswer,
} from "nsh-intelligent-ui/prompt";
import {
  CANVAS_COLOR_TOKENS,
  CanvasRecorder,
  executeCanvasCommands,
  isCanvasColorToken,
  normalizeCanvasCommands,
  resolveCanvasColor,
  runCanvasDraw,
  type CanvasDrawCommand,
} from "../src/ui/canvas-recorder";
import { canvasComponent, canvasSpec } from "../src/ui/specs-canvas";

function hasCode(diagnostics: readonly Diagnostic[], code: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.code === code);
}

async function waitText(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

interface DebugState {
  frames: number;
  ops: number;
  ok: boolean;
  texts: string;
  mounts: number;
  codes: string;
}

function readDebug(app: App, prefix = ""): DebugState | null {
  const line = app
    .texts()
    .find((text) => text.startsWith(`${prefix}Frames=`));
  if (line === undefined) return null;
  const body = line.slice(prefix.length);
  const parsed =
    /^Frames=(\d+) Ops=(\d+) Ok=(yes|no) Texts=(.*) Mounts=(\d+) Codes=(.*)$/.exec(
      body,
    );
  if (parsed === null) return null;
  return {
    frames: Number(parsed[1]),
    ops: Number(parsed[2]),
    ok: parsed[3] === "yes",
    texts: parsed[4].trim(),
    mounts: Number(parsed[5]),
    codes: parsed[6].trim(),
  };
}

function countLayoutType(nodes: LayoutTreeNode[], type: string): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === type) count += 1;
    count += countLayoutType(node.children, type);
  }
  return count;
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

function memoryState(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial));
  return {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => {
      values.set(key, value);
    },
    has: (key: string) => values.has(key),
    reset: (key: string) => {
      values.delete(key);
    },
    getInitial: () => undefined,
  };
}

// ---------------------------------------------------------------------------
// L1: spec / prompt / checkAnswer
// ---------------------------------------------------------------------------

test("canvas spec matches builtin Canvas spec and registration is wired", () => {
  const builtin = builtinSpecs().find((spec) => spec.name === "Canvas");
  expect(builtin).toBeDefined();
  expect(canvasSpec).toEqual(builtin);
  expect(canvasSpec.name).toBe("Canvas");
  expect(canvasSpec.children).toBe("none");
  expect(canvasSpec.props.draw?.required).toBe(true);
  expect(canvasSpec.props.label?.required).toBe(true);
  expect(canvasSpec.props.height?.default).toBe(180);
  expect(canvasComponent.Canvas).toBeDefined();
  const registration = canvasComponent.Canvas as {
    spec?: unknown;
    impl?: unknown;
  };
  expect(registration.spec).toBe(canvasSpec);
  expect(typeof registration.impl).toBe("function");
});

test("root entry exports Canvas component, spec, registration and recorder helpers", () => {
  expect(typeof RootCanvasImpl).toBe("function");
  expect(rootCanvasSpec.name).toBe("Canvas");
  expect(rootCanvasSpec).toBe(canvasSpec);
  expect(rootCanvasComponent.Canvas).toBeDefined();
  expect(rootExecuteCanvasCommands).toBe(executeCanvasCommands);
});

test("builtin checkAnswer validates Canvas draw refs, raw colors, labels and prompt docs", () => {
  const valid = `\`\`\`logic
function drawBars(w, h) {
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 4 });
  circle(20, 20, 6, { fill: "chart-1" });
  text(8, 16, "Hi", { fill: "foreground", size: "sm", weight: "semibold" });
}
\`\`\`

<Canvas draw="drawBars" label="Bars" height={180} />`;
  expect(
    hasCode(checkAnswer(valid).diagnostics, W_CANVAS_INVALID),
  ).toBe(false);

  const missingFunction = checkAnswer(
    '<Canvas draw="notDefined" label="Chart" />',
  );
  expect(hasCode(missingFunction.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const missingLabel = checkAnswer('<Canvas draw="drawBars" />');
  expect(hasCode(missingLabel.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const rawHex = checkAnswer(
    '```logic\nfunction draw() {\n  rect(0, 0, 10, 10, { fill: "#ff0000" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(rawHex.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const rawRgb = checkAnswer(
    '```logic\nfunction draw() {\n  clear("rgb(0, 0, 0)");\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(rawRgb.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const prompt = buildSystemPrompt();
  expect(prompt).toContain("## 5. Canvas drawing commands");
  expect(prompt).toContain("clear(fill?)");
  expect(prompt).toContain("rect(x, y, w, h, opts?)");
  expect(prompt).toContain("chart-1");
  expect(prompt).toContain("W_CANVAS_INVALID");
  expect(prompt).toContain('<Canvas draw="drawBars" label="Sales by quarter" height={180} />');
});

// ---------------------------------------------------------------------------
// L1: recorder validation, normalization, budgets, token mapping
// ---------------------------------------------------------------------------

test("recorder normalizes valid token-only commands", () => {
  const result = normalizeCanvasCommands([
    { op: "clear", fill: "background" },
    {
      op: "rect",
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      opts: { fill: "card", stroke: "border", strokeWidth: 2, radius: 6 },
    },
    {
      op: "line",
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 10,
      opts: { stroke: "chart-1", strokeWidth: 3, dash: [4, 2] },
    },
    { op: "circle", cx: 20, cy: 20, r: 5, opts: { fill: "primary" } },
    {
      op: "path",
      points: [
        [0, 0],
        [10, 5],
      ],
      opts: { stroke: "foreground", closed: true },
    },
    {
      op: "text",
      x: 4,
      y: 12,
      text: "Hi",
      opts: { fill: "muted-foreground", size: "sm", weight: "semibold" },
    },
    { op: "text", x: 1, y: 2, text: "Default" },
  ]);
  expect(result.ok).toBe(true);
  expect(result.diagnostics).toHaveLength(0);
  expect(result.commands).toEqual([
    { op: "clear", fill: "background" },
    {
      op: "rect",
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      fill: "card",
      stroke: "border",
      strokeWidth: 2,
      radius: 6,
    },
    {
      op: "line",
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 10,
      stroke: "chart-1",
      strokeWidth: 3,
      dash: [4, 2],
    },
    { op: "circle", cx: 20, cy: 20, r: 5, fill: "primary" },
    {
      op: "path",
      points: [
        [0, 0],
        [10, 5],
      ],
      stroke: "foreground",
      closed: true,
    },
    {
      op: "text",
      x: 4,
      y: 12,
      text: "Hi",
      fill: "muted-foreground",
      size: "sm",
      weight: "semibold",
    },
    { op: "text", x: 1, y: 2, text: "Default", fill: "foreground" },
  ]);
});

test("recorder rejects raw colors, non-finite numbers and out-of-range options", () => {
  const invalidCommands: unknown[] = [
    { op: "clear", fill: "#ff0000" },
    { op: "clear", fill: "rgb(0, 0, 0)" },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#fff" },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, fill: "red" },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "hsl(0, 0%, 0%)" },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, fill: "linear-gradient(red, blue)" },
    { op: "rect", x: Number.NaN, y: 0, w: 10, h: 10, fill: "primary" },
    { op: "line", x1: 0, y1: 0, x2: Number.POSITIVE_INFINITY, y2: 4 },
    { op: "circle", cx: 0, cy: 0, r: -1, fill: "primary" },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, strokeWidth: 0 },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, strokeWidth: 9 },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, radius: -1 },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, radius: 25 },
    { op: "rect", x: 0, y: 0, w: 10, h: 10, shadow: "big" },
    { op: "line", x1: 0, y1: 0, x2: 1, y2: 1, dash: [1, -2] },
    { op: "path", points: [[0, "x"]] },
    { op: "text", x: 0, y: 0, text: "hi", fill: "none" },
    { op: "text", x: 0, y: 0, text: "hi", size: "xl" },
    { op: "text", x: 0, y: 0, text: "hi", weight: "heavy" },
    { op: "image", src: "https://example.com/x.png" },
  ];
  for (const command of invalidCommands) {
    const result = normalizeCanvasCommands([command]);
    expect(result.ok).toBe(false);
    expect(result.commands).toHaveLength(0);
    expect(hasCode(result.diagnostics, W_CANVAS_INVALID)).toBe(true);
  }
});

test("recorder enforces maxCanvasOps with E_CANVAS_BUDGET and discards commands", () => {
  const rects = [
    { op: "rect", x: 0, y: 0, w: 1, h: 1, fill: "primary" },
    { op: "rect", x: 1, y: 0, w: 1, h: 1, fill: "primary" },
    { op: "rect", x: 2, y: 0, w: 1, h: 1, fill: "primary" },
  ];
  const batch = normalizeCanvasCommands(rects, { maxCanvasOps: 2 });
  expect(batch.ok).toBe(false);
  expect(batch.commands).toHaveLength(0);
  expect(hasCode(batch.diagnostics, E_CANVAS_BUDGET)).toBe(true);

  const recorder = new CanvasRecorder({ maxCanvasOps: 2 });
  expect(recorder.record(rects[0])).toBe(true);
  expect(recorder.record(rects[1])).toBe(true);
  expect(recorder.record(rects[2])).toBe(false);
  const finished = recorder.finish();
  expect(finished.ok).toBe(false);
  expect(finished.commands).toHaveLength(0);
  expect(hasCode(finished.diagnostics, E_CANVAS_BUDGET)).toBe(true);

  const runtime = new LogicRuntime({ maxCanvasOps: 2 });
  const registered = runtime.registerBlock(`
    function draw(w, h) {
      rect(0, 0, 1, 1, { fill: "primary" });
      rect(1, 0, 1, 1, { fill: "primary" });
      rect(2, 0, 1, 1, { fill: "primary" });
    }
  `);
  expect(registered.ok).toBe(true);
  const drawn = runCanvasDraw({
    runtime,
    draw: "draw",
    width: 100,
    height: 60,
  });
  expect(drawn.ok).toBe(false);
  expect(drawn.commands).toHaveLength(0);
  expect(hasCode(drawn.diagnostics, E_CANVAS_BUDGET)).toBe(true);
});

test("token mapping resolves every Canvas theme token to a non-empty color", () => {
  expect(CANVAS_COLOR_TOKENS.length).toBeGreaterThan(15);
  expect(isCanvasColorToken("chart-1")).toBe(true);
  expect(isCanvasColorToken("red")).toBe(false);
  expect(isCanvasColorToken("#ff0000")).toBe(false);
  for (const name of CANVAS_COLOR_TOKENS) {
    const color = resolveCanvasColor(name);
    expect(typeof color).toBe("string");
    expect(color.length).toBeGreaterThan(0);
  }
  expect(resolveCanvasColor("primary")).toBe(token("primary"));
  expect(resolveCanvasColor("chart-1")).toBe(token("chart-1"));
  expect(resolveCanvasColor("red")).toBe(token("foreground"));
  expect(typeof token("chart-5")).toBe("string");
});

test("executeCanvasCommands maps commands onto the NSH 2D context with token colors", () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  let fillStyle = "";
  let strokeStyle = "";
  let lineWidth = 0;
  let font = "";
  const record = (name: string, args: unknown[]) => {
    calls.push({ name, args });
  };
  const fake = {
    canvas: { width: 200, height: 100 },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = value;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(value: string) {
      strokeStyle = value;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(value: number) {
      lineWidth = value;
    },
    get font() {
      return font;
    },
    set font(value: string) {
      font = value;
    },
    clearRect: (...args: unknown[]) => record("clearRect", args),
    fillRect: (...args: unknown[]) => record("fillRect", args),
    strokeRect: (...args: unknown[]) => record("strokeRect", args),
    beginPath: () => record("beginPath", []),
    roundRect: (...args: unknown[]) => record("roundRect", args),
    moveTo: (...args: unknown[]) => record("moveTo", args),
    lineTo: (...args: unknown[]) => record("lineTo", args),
    closePath: () => record("closePath", []),
    arc: (...args: unknown[]) => record("arc", args),
    fill: () => record("fill", []),
    stroke: () => record("stroke", []),
    setLineDash: (...args: unknown[]) => record("setLineDash", args),
    fillText: (...args: unknown[]) => record("fillText", args),
  };

  const commands: CanvasDrawCommand[] = [
    { op: "clear", fill: "background" },
    {
      op: "rect",
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      fill: "card",
      stroke: "border",
      strokeWidth: 2,
      radius: 6,
    },
    { op: "rect", x: 5, y: 6, w: 7, h: 8, fill: "none", stroke: "chart-2" },
    {
      op: "line",
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 10,
      stroke: "chart-1",
      strokeWidth: 3,
      dash: [4, 2],
    },
    { op: "circle", cx: 20, cy: 20, r: 5, fill: "primary" },
    {
      op: "path",
      points: [
        [0, 0],
        [10, 5],
        [20, 0],
      ],
      stroke: "foreground",
      closed: true,
    },
    {
      op: "text",
      x: 4,
      y: 12,
      text: "Hi",
      fill: "muted-foreground",
      size: "sm",
      weight: "semibold",
    },
  ];
  executeCanvasCommands(
    fake as unknown as CanvasRenderingContext2D,
    commands,
    { width: 200, height: 100 },
  );

  expect(calls[0]).toEqual({ name: "clearRect", args: [0, 0, 200, 100] });
  expect(calls[1]).toEqual({ name: "fillRect", args: [0, 0, 200, 100] });
  expect(fillStyle).toBe(token("muted-foreground"));
  expect(calls.some((call) => call.name === "roundRect")).toBe(true);
  expect(
    calls.some(
      (call) =>
        call.name === "roundRect" && call.args[4] === 6,
    ),
  ).toBe(true);
  expect(calls.some((call) => call.name === "strokeRect")).toBe(true);
  expect(calls.some((call) => call.name === "setLineDash" && call.args[0] instanceof Array)).toBe(true);
  expect(calls.some((call) => call.name === "arc")).toBe(true);
  expect(calls.some((call) => call.name === "closePath")).toBe(true);
  expect(
    calls.some((call) => call.name === "fillText" && call.args[0] === "Hi"),
  ).toBe(true);
  expect(font).toBe("600 12px sans-serif");
  expect(fillStyle).toBe(token("muted-foreground"));
  expect(calls.every((call) => !String(call.args).includes("#ff"))).toBe(true);
});

test("executeCanvasCommands draws nothing for none stroke line and none/none path", () => {
  const calls: string[] = [];
  const fake = {
    canvas: { width: 100, height: 50 },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    font: "",
    beginPath: () => calls.push("beginPath"),
    moveTo: () => calls.push("moveTo"),
    lineTo: () => calls.push("lineTo"),
    closePath: () => calls.push("closePath"),
    fill: () => calls.push("fill"),
    stroke: () => calls.push("stroke"),
    setLineDash: () => calls.push("setLineDash"),
    fillRect: () => calls.push("fillRect"),
    strokeRect: () => calls.push("strokeRect"),
    clearRect: () => calls.push("clearRect"),
    arc: () => calls.push("arc"),
    roundRect: () => calls.push("roundRect"),
    fillText: () => calls.push("fillText"),
  };
  const cx = fake as unknown as CanvasRenderingContext2D;

  executeCanvasCommands(
    cx,
    [
      { op: "line", x1: 0, y1: 0, x2: 10, y2: 10, stroke: "none" },
      {
        op: "path",
        points: [
          [0, 0],
          [10, 10],
        ],
        fill: "none",
        stroke: "none",
      },
      { op: "path", points: [[0, 0], [5, 5]], fill: "none" },
      { op: "circle", cx: 1, cy: 1, r: 2, fill: "none" },
      { op: "rect", x: 0, y: 0, w: 4, h: 4, fill: "none", stroke: "none" },
    ],
    { width: 100, height: 50 },
  );
  expect(calls).toEqual([]);

  executeCanvasCommands(
    cx,
    [
      {
        op: "path",
        points: [
          [0, 0],
          [5, 5],
        ],
      },
    ],
    { width: 100, height: 50 },
  );
  expect(calls).toEqual(["beginPath", "moveTo", "lineTo", "stroke"]);

  calls.length = 0;
  executeCanvasCommands(
    cx,
    [
      {
        op: "path",
        points: [
          [0, 0],
          [5, 5],
        ],
        fill: "none",
        stroke: "border",
      },
    ],
    { width: 100, height: 50 },
  );
  expect(calls).toEqual(["beginPath", "moveTo", "lineTo", "stroke"]);
});

// ---------------------------------------------------------------------------
// L1: Canvas draw execution through LogicRuntime
// ---------------------------------------------------------------------------

const LOGIC_BLOCK = `
function draw(w, h) {
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1, radius: 4 });
  circle(w / 2, h / 2, 8, { fill: "chart-1" });
  text(4, 12, "Hi", { fill: "foreground", size: "sm" });
}
function badWrite(w, h) {
  state.secret = "changed";
  rect(0, 0, 1, 1, { fill: "primary" });
}
function badColor(w, h) {
  rect(0, 0, 1, 1, { fill: "#ff0000" });
}
function unknownHelper(w, h) {
  laterFn();
  rect(0, 0, 1, 1, { fill: "primary" });
}
function spin(w, h) {
  let i = 0;
  while (true) {
    i += 1;
  }
}
function drawState(w, h) {
  const t = state.t ? state.t : 0;
  rect(0, 0, t, 10, { fill: "chart-1" });
}
`;

function runtimeForLogic(source: string, options = {}): LogicRuntime {
  const runtime = new LogicRuntime(options);
  const registered = runtime.registerBlock(source);
  expect(registered.ok).toBe(true);
  return runtime;
}

test("runCanvasDraw runs logic in canvas mode and maps failures to diagnostics", () => {
  const runtime = runtimeForLogic(LOGIC_BLOCK);
  const state = memoryState();
  const drawn = runCanvasDraw({
    runtime,
    draw: "draw",
    width: 100,
    height: 60,
    state,
  });
  expect(drawn.ok).toBe(true);
  expect(drawn.commands.map((command) => command.op)).toEqual([
    "clear",
    "rect",
    "circle",
    "text",
  ]);
  expect(drawn.commands[1]).toEqual({
    op: "rect",
    x: 0,
    y: 0,
    w: 100,
    h: 60,
    fill: "card",
    stroke: "border",
    strokeWidth: 1,
    radius: 4,
  });

  const missing = runCanvasDraw({ runtime, draw: "nope", width: 100, height: 60 });
  expect(missing.ok).toBe(false);
  expect(missing.commands).toHaveLength(0);
  expect(hasCode(missing.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const write = runCanvasDraw({
    runtime,
    draw: "badWrite",
    width: 100,
    height: 60,
    state,
  });
  expect(write.ok).toBe(false);
  expect(hasCode(write.diagnostics, W_LOGIC_WRITE_IN_EXPR)).toBe(true);
  expect(state.get("secret")).toBeUndefined();

  const color = runCanvasDraw({
    runtime,
    draw: "badColor",
    width: 100,
    height: 60,
  });
  expect(color.ok).toBe(false);
  expect(hasCode(color.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const helper = runCanvasDraw({
    runtime,
    draw: "unknownHelper",
    width: 100,
    height: 60,
  });
  expect(helper.ok).toBe(false);
  expect(hasCode(helper.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const loop = runCanvasDraw({
    runtime,
    draw: "spin",
    width: 100,
    height: 60,
  });
  expect(loop.ok).toBe(false);
  expect(hasCode(loop.diagnostics, E_LOGIC_BUDGET)).toBe(true);
});

test("Canvas draw recomputes reactively when state signals read by logic change", () => {
  const runtime = runtimeForLogic(LOGIC_BLOCK);
  const width = signal(10);
  const state = {
    get: (key: string) => (key === "t" ? width() : undefined),
    set: () => {},
    has: (key: string) => key === "t",
    reset: () => {},
    getInitial: () => undefined,
  };
  const frame = computed(() =>
    runCanvasDraw({
      runtime,
      draw: "drawState",
      width: 100,
      height: 50,
      state,
    }),
  );
  const first = frame();
  expect(first.ok).toBe(true);
  expect(first.commands[0]).toEqual({
    op: "rect",
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    fill: "chart-1",
  });
  width.set(42);
  const second = frame();
  expect(second.ok).toBe(true);
  expect(second.commands[0]).toEqual({
    op: "rect",
    x: 0,
    y: 0,
    w: 42,
    h: 10,
    fill: "chart-1",
  });
});

// ---------------------------------------------------------------------------
// L2: IntelligentAnswer harnesses
// ---------------------------------------------------------------------------

test("Canvas renders a watch-dimensions diagram and redraws on state change", async () => {
  const app = await open("./canvas-watch.tsx");
  await waitText(app, "Strap: 22");
  await app.waitUntil(() => readDebug(app) !== null);
  const before = readDebug(app);
  expect(before).not.toBeNull();
  expect(before!.ok).toBe(true);
  expect(before!.ops).toBeGreaterThan(0);
  expect(before!.texts).toContain("Strap 22mm");
  expect(before!.codes).toBe("");
  await app.waitUntil(() => {
    const current = readDebug(app);
    return current !== null && current.mounts >= 1;
  });
  const mounted = readDebug(app);
  expect(mounted!.mounts).toBe(1);

  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Watch dimensions",
    ),
  ).not.toBeNull();
  const layout = app.layout("label:Watch dimensions");
  expect(layout).not.toBeNull();
  expect(layout!.height).toBe(220);

  await app.press("label:StrapUp");
  await waitText(app, "Strap: 24");
  await app.waitUntil(() => {
    const current = readDebug(app);
    return (
      current !== null &&
      current.frames > before!.frames &&
      current.texts.includes("Strap 24mm")
    );
  });
  const after = readDebug(app);
  expect(after).not.toBeNull();
  expect(after!.ok).toBe(true);
  expect(after!.ops).toBeGreaterThan(0);
  expect(after!.texts).toContain("Strap 24mm");
  expect(after!.codes).toBe("");
  expect(after!.mounts).toBe(mounted!.mounts);
  expect(countLayoutType(app.layoutTree(), "canvas")).toBe(1);
});

test("Canvas renders a sunset simulator diagram and redraws on state change", async () => {
  const app = await open("./canvas-sunset.tsx");
  await waitText(app, "Time: 40");
  await app.waitUntil(() => readDebug(app) !== null);
  const before = readDebug(app);
  expect(before).not.toBeNull();
  expect(before!.ok).toBe(true);
  expect(before!.ops).toBeGreaterThan(0);
  expect(before!.texts).toContain("Time 40%");
  expect(before!.codes).toBe("");
  await app.waitUntil(() => {
    const current = readDebug(app);
    return current !== null && current.mounts >= 1;
  });
  const mounted = readDebug(app);
  expect(mounted!.mounts).toBe(1);

  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Sunset simulator",
    ),
  ).not.toBeNull();

  await app.press("label:Later");
  await waitText(app, "Time: 55");
  await app.waitUntil(() => {
    const current = readDebug(app);
    return (
      current !== null &&
      current.frames > before!.frames &&
      current.texts.includes("Time 55%")
    );
  });
  const after = readDebug(app);
  expect(after).not.toBeNull();
  expect(after!.ok).toBe(true);
  expect(after!.ops).toBeGreaterThan(0);
  expect(after!.texts).toContain("Time 55%");
  expect(after!.codes).toBe("");
  expect(after!.mounts).toBe(mounted!.mounts);
});

test("Canvas missing draw function shows labeled placeholder and keeps the answer", async () => {
  const app = await open("./canvas-missing.tsx");
  await waitText(app, "Before the diagram.");
  await waitText(app, "Missing diagram");
  await waitText(app, "After the diagram.");
  await waitText(app, "W_CANVAS_INVALID");
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Missing diagram",
    ),
  ).not.toBeNull();
  const layout = app.layout("label:Missing diagram");
  expect(layout).not.toBeNull();
  expect(layout!.height).toBe(140);
});

test("Canvas runaway draw loop shows labeled placeholder with E_LOGIC_BUDGET", async () => {
  const app = await open("./canvas-loop.tsx");
  await waitText(app, "Runaway loop");
  await waitText(app, "E_LOGIC_BUDGET");
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Runaway loop",
    ),
  ).not.toBeNull();
});

test("Canvas read-only violation shows placeholder and does not mutate state", async () => {
  const app = await open("./canvas-readonly.tsx");
  await waitText(app, "Secret: none");
  await waitText(app, "Read only diagram");
  await waitText(app, "W_LOGIC_WRITE_IN_EXPR");
  expect(app.texts().join("\n")).not.toContain("Secret: changed");
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Read only diagram",
    ),
  ).not.toBeNull();
});

test("Canvas raw color in draw function shows placeholder with W_CANVAS_INVALID", async () => {
  const app = await open("./canvas-rawcolor.tsx");
  await waitText(app, "Raw color diagram");
  await waitText(app, "W_CANVAS_INVALID");
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Raw color diagram",
    ),
  ).not.toBeNull();
});

test("Canvas respects allowLogic=false, never invokes draw, and shows a labeled placeholder", async () => {
  const app = await open("./canvas-disabled.tsx");
  await waitText(app, "Disabled diagram");
  await app.waitUntil(() => readDebug(app) !== null);
  const debug = readDebug(app);
  expect(debug).not.toBeNull();
  expect(debug!.ok).toBe(false);
  expect(debug!.ops).toBe(0);
  expect(debug!.texts).toBe("");
  expect(debug!.mounts).toBeLessThanOrEqual(1);
  expect(debug!.codes).toContain("W_CANVAS_INVALID");
  expect(app.texts().join("\n")).not.toContain("SHOULD_NOT_DRAW");
  expect(countLayoutType(app.layoutTree(), "canvas")).toBe(0);
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Disabled diagram",
    ),
  ).not.toBeNull();
});

test("Canvas renders multiple answers in one app independently", async () => {
  const app = await open("./canvas-multi.tsx");
  await waitText(app, "No logic or Canvas in this answer.");
  await app.waitUntil(() => {
    const tree = app.accessibility();
    return (
      findAccessibilityNode(
        tree,
        (node) => node.role === "image" && node.label === "First diagram",
      ) !== null &&
      findAccessibilityNode(
        tree,
        (node) => node.role === "image" && node.label === "Second diagram",
      ) !== null
    );
  });
  expect(app.texts().join("\n")).not.toContain("W_CANVAS_INVALID");
});


test("Canvas allowLogic=false and allowLogic=true siblings stay isolated with the same fn name", async () => {
  const app = await open("./canvas-isolation.tsx");
  await app.waitUntil(() => {
    const a = readDebug(app, "A:");
    const b = readDebug(app, "B:");
    return (
      a !== null &&
      b !== null &&
      a.frames > 0 &&
      b.frames > 0 &&
      b.texts.includes("B42")
    );
  });
  const a = readDebug(app, "A:");
  const b = readDebug(app, "B:");
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(a!.ok).toBe(false);
  expect(a!.ops).toBe(0);
  expect(a!.texts).toBe("");
  expect(a!.mounts).toBeLessThanOrEqual(1);
  expect(a!.codes).toContain("W_CANVAS_INVALID");
  expect(b!.ok).toBe(true);
  expect(b!.ops).toBeGreaterThan(0);
  expect(b!.texts).toContain("B42");
  expect(b!.mounts).toBe(1);
  expect(b!.codes).toBe("");
  expect(app.texts().join("\n")).not.toContain("SHOULD_NOT_DRAW");
  expect(countLayoutType(app.layoutTree(), "canvas")).toBe(1);
  const tree = app.accessibility();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Disabled isolation",
    ),
  ).not.toBeNull();
  expect(
    findAccessibilityNode(
      tree,
      (node) => node.role === "image" && node.label === "Enabled isolation",
    ),
  ).not.toBeNull();
});

test("Canvas answers with identical logic fence use their own store state", async () => {
  const app = await open("./canvas-isolation-state.tsx");
  const parse = (prefix: string) => {
    const line = app.texts().find((text) => text.startsWith(prefix));
    if (line === undefined) return null;
    const parsed = /^[AB]:Frames=(\d+) Texts=(.*) Codes=(.*)$/.exec(line);
    if (parsed === null) return null;
    return {
      frames: Number(parsed[1]),
      texts: parsed[2].trim(),
      codes: parsed[3].trim(),
    };
  };
  await app.waitUntil(() => {
    const a = parse("A:");
    const b = parse("B:");
    return (
      a !== null &&
      b !== null &&
      a.texts.includes("V10") &&
      b.texts.includes("V70")
    );
  });
  const a = parse("A:");
  const b = parse("B:");
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(a!.codes).toBe("");
  expect(b!.codes).toBe("");
  expect(a!.texts).toContain("V10");
  expect(b!.texts).toContain("V70");

  await app.press("label:ControlA");
  await app.waitUntil(() => {
    const current = parse("A:");
    return current !== null && current.texts.includes("V5");
  });
  const aAfter = parse("A:");
  const bAfter = parse("B:");
  expect(aAfter!.texts).toContain("V5");
  expect(bAfter!.texts).toContain("V70");
  expect(aAfter!.codes).toBe("");
  expect(bAfter!.codes).toBe("");
  expect(countLayoutType(app.layoutTree(), "canvas")).toBe(2);
});

test("default canvasComponent registration renders without host overrides", async () => {
  const app = await open("./canvas-default.tsx");
  await app.waitUntil(() => {
    const tree = app.accessibility();
    return (
      findAccessibilityNode(
        tree,
        (node) => node.role === "image" && node.label === "Default canvas",
      ) !== null
    );
  });
  await app.waitUntil(() => countLayoutType(app.layoutTree(), "canvas") === 1);
  expect(app.texts().join("\n")).not.toContain("Default canvas");
  expect(app.texts().join("\n")).not.toContain("W_CANVAS_INVALID");
  const layout = app.layout("label:Default canvas");
  expect(layout).not.toBeNull();
  expect(layout!.height).toBe(120);
});
