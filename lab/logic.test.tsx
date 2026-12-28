import { expect, open, test } from "nsh/test";
import {
  compileModule,
  createDiagnosticCollector,
  createLogicActionFunctions,
  createReactiveState,
  createReadOnlyLogicFunctions,
  E_CANVAS_BUDGET,
  E_EXPR_BUDGET,
  E_LOGIC_BUDGET,
  E_LOGIC_PARSE,
  evaluateSource,
  executeActionSource,
  extractLogicFences,
  LogicRegistry,
  LogicRuntime,
  resolveLogicBudget,
  validateLogicBlocks,
  validateLogicSource,
  W_ACTION_FAILED,
  W_CANVAS_INVALID,
  W_DIAGNOSTIC_LIMIT,
  W_DUPLICATE_LOGIC,
  W_LOGIC_ERROR,
  W_LOGIC_WRITE_IN_EXPR,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_TOOL,
  type ActionStateApi,
  type Diagnostic,
  type LogicStateApi,
  type Scope,
} from "nsh-intelligent-ui";

function hasCode(diagnostics: readonly Diagnostic[], code: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.code === code);
}

function makeMemoryState(initial: Record<string, unknown> = {}): {
  api: LogicStateApi;
  values: Map<string, unknown>;
  initial: Map<string, unknown>;
} {
  const values = new Map<string, unknown>(Object.entries(initial));
  const initialValues = new Map<string, unknown>(Object.entries(initial));
  const api: LogicStateApi = {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    has: (key) => values.has(key),
    reset: (key) => {
      values.set(key, initialValues.get(key));
    },
    getInitial: (key) => initialValues.get(key),
  };
  return { api, values, initial: initialValues };
}

function actionStateFrom(api: LogicStateApi): ActionStateApi {
  return {
    get: (key) => api.get(key),
    set: (key, value) => api.set(key, value),
    has: (key) => api.has?.(key) ?? false,
    reset: (key) => api.reset?.(key),
    getInitial: (key) => api.getInitial?.(key),
  };
}

function runtimeWith(source: string, options = {}): LogicRuntime {
  const runtime = new LogicRuntime(options);
  const result = runtime.registerBlock(source);
  expect(result.ok).toBe(true);
  return runtime;
}

test("logic table: loops, if/else, scoping, break/continue, params, calls, state", () => {
  const runtime = runtimeWith(`
    function sumTo(n) {
      let total = 0;
      for (let i = 1; i <= n; i += 1) {
        total += i;
      }
      return total;
    }
    function classify(n) {
      if (n < 0) {
        return "neg";
      } else if (n === 0) {
        return "zero";
      } else {
        return "pos";
      }
    }
    function loopControl() {
      let acc = 0;
      let i = 0;
      while (i < 10) {
        i += 1;
        if (i === 3) { continue; }
        if (i === 7) { break; }
        acc += i;
      }
      return acc;
    }
    function shadow(x) {
      let y = x;
      if (true) {
        let y = 99;
        y += 1;
      }
      return y;
    }
    function helper(a, b) {
      return a * 10 + b;
    }
    function callHelper() {
      return helper(2, 3);
    }
    function greet(prefix) {
      return prefix + ", " + state.name + "!";
    }
    function stateMath() {
      return state.count * 2 + 1;
    }
  `);
  const state = makeMemoryState({ name: "Ada", count: 3 });
  const invoke = (name: string, args: unknown[] = []) =>
    runtime.invokeSync(name, args, { mode: "readonly", state: state.api });

  expect(invoke("sumTo", [10]).value).toBe(55);
  expect(invoke("classify", [-1]).value).toBe("neg");
  expect(invoke("classify", [0]).value).toBe("zero");
  expect(invoke("classify", [5]).value).toBe("pos");
  expect(invoke("loopControl").value).toBe(18);
  expect(invoke("shadow", [7]).value).toBe(7);
  expect(invoke("callHelper").value).toBe(23);
  expect(invoke("greet", ["Hello"]).value).toBe("Hello, Ada!");
  expect(invoke("stateMath").value).toBe(7);
});

test("logic function invocations have isolated lexical scopes", () => {
  const runtime = runtimeWith(`
    function innerRead() {
      return leakedVar;
    }
    function outerScope() {
      let leakedVar = 5;
      return innerRead();
    }
    function readIdx() {
      return idx;
    }
    function outerLoop() {
      let total = 0;
      for (let idx = 0; idx < 1; idx += 1) {
        total += readIdx();
      }
      return total;
    }
    function fact(n) {
      if (n <= 1) {
        return 1;
      }
      return n * fact(n - 1);
    }
    function blockScope() {
      let y = 1;
      if (true) {
        let y = 2;
      }
      return y;
    }
  `);
  const state = makeMemoryState();
  const leaked = runtime.invokeSync("outerScope", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(leaked.ok).toBe(false);
  expect(hasCode(leaked.diagnostics, W_LOGIC_ERROR)).toBe(true);
  expect(leaked.value).toBeUndefined();

  const loopLeak = runtime.invokeSync("outerLoop", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(loopLeak.ok).toBe(false);
  expect(hasCode(loopLeak.diagnostics, W_LOGIC_ERROR)).toBe(true);
  expect(loopLeak.value).toBeUndefined();

  const recursive = runtime.invokeSync("fact", [5], {
    mode: "readonly",
    state: state.api,
  });
  expect(recursive.ok).toBe(true);
  expect(recursive.value).toBe(120);

  const blockScoped = runtime.invokeSync("blockScope", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(blockScoped.ok).toBe(true);
  expect(blockScoped.value).toBe(1);
});

test("logic step budget aborts loops with E_LOGIC_BUDGET and rolls back writes", () => {
  const runtime = runtimeWith(
    `
    function spin() {
      state.count = 0;
      while (true) {
        state.count = state.count + 1;
      }
      return 1;
    }
    function forSpin() {
      let x = 0;
      for (let i = 0; i < 100000; i += 1) {
        x += i;
      }
      return x;
    }
  `,
    { maxLogicSteps: 200 },
  );
  const state = makeMemoryState({ count: 5 });
  const spin = runtime.invokeSync("spin", [], {
    mode: "action",
    state: state.api,
  });
  expect(spin.ok).toBe(false);
  expect(spin.committed).toBe(false);
  expect(hasCode(spin.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(state.values.get("count")).toBe(5);
  expect(spin.effects).toHaveLength(0);

  const forSpin = runtime.invokeSync("forSpin", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(forSpin.ok).toBe(false);
  expect(hasCode(forSpin.diagnostics, E_LOGIC_BUDGET)).toBe(true);
});

test("logic call depth limit aborts recursion with E_LOGIC_BUDGET and rollback", () => {
  const runtime = runtimeWith(
    `
    function recurse(n) {
      state.attempts = n;
      return recurse(n + 1);
    }
  `,
    { maxLogicCallDepth: 4 },
  );
  const state = makeMemoryState({ attempts: 0 });
  const result = runtime.invokeSync("recurse", [1], {
    mode: "action",
    state: state.api,
  });
  expect(result.ok).toBe(false);
  expect(hasCode(result.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(state.values.get("attempts")).toBe(0);
  expect(result.committed).toBe(false);
});

test("logic action mode commits transactional writes and dispatches effects", async () => {
  const runtime = runtimeWith(`
    function run() {
      state.count = state.count + 1;
      state.label = "ready";
      call("lookup", { q: state.count }, "result");
      emit("done", { count: state.count });
      return state.count;
    }
  `);
  const state = makeMemoryState({ count: 1, label: "idle" });
  const calls: Array<Record<string, unknown>> = [];
  const events: Array<{ name: string; payload?: unknown }> = [];
  const result = await runtime.invoke("run", [], {
    mode: "action",
    state: state.api,
    tools: {
      lookup: async (args) => {
        calls.push(args);
        return { value: 42 };
      },
    },
    onEvent: (event) => {
      events.push({ name: event.name, payload: event.payload });
    },
  });
  expect(result.ok).toBe(true);
  expect(result.committed).toBe(true);
  expect(result.value).toBe(2);
  expect(state.values.get("count")).toBe(2);
  expect(state.values.get("label")).toBe("ready");
  expect(state.values.get("result")).toEqual({ value: 42 });
  expect(calls).toEqual([{ q: 2 }]);
  expect(events).toEqual([{ name: "done", payload: { count: 2 } }]);
  expect(result.effects).toHaveLength(2);
});

test("logic action mode supports set/toggle/inc/reset and tool failure diagnostics", async () => {
  const runtime = runtimeWith(`
    function mutate() {
      set("a", 10);
      inc("a", 5);
      toggle("flag");
      reset("temp");
      return state.a;
    }
    function callFails() {
      state.saved = true;
      call("broken", { x: 1 });
      call("missing");
    }
  `);
  const state = makeMemoryState({ a: 0, flag: true, temp: "orig" });
  const mutated = await runtime.invoke("mutate", [], {
    mode: "action",
    state: state.api,
  });
  expect(mutated.ok).toBe(true);
  expect(mutated.value).toBe(15);
  expect(state.values.get("a")).toBe(15);
  expect(state.values.get("flag")).toBe(false);
  expect(state.values.get("temp")).toBe("orig");

  const failed = await runtime.invoke("callFails", [], {
    mode: "action",
    state: state.api,
    tools: {
      broken: async () => {
        throw new Error("boom");
      },
    },
  });
  expect(failed.ok).toBe(true);
  expect(state.values.get("saved")).toBe(true);
  expect(hasCode(failed.diagnostics, W_ACTION_FAILED)).toBe(true);
  expect(hasCode(failed.diagnostics, W_UNKNOWN_TOOL)).toBe(true);
});

test("logic action runtime errors and budget overflows roll back all writes/effects", async () => {
  const runtime = runtimeWith(
    `
    function writeThenError() {
      state.count = 99;
      call("shouldNotRun", {}, "ignored");
      emit("never", 1);
      return missingVariable + 1;
    }
    function writeThenBudget() {
      state.count = 99;
      call("shouldNotRun", {}, "ignored");
      emit("never", 1);
      while (true) {
        state.count = state.count + 1;
      }
      return 1;
    }
  `,
    { maxLogicSteps: 100 },
  );
  const state = makeMemoryState({ count: 5 });
  let toolCalls = 0;
  let emitted = 0;
  const tools = {
    shouldNotRun: async () => {
      toolCalls += 1;
      return "nope";
    },
  };
  const onEvent = () => {
    emitted += 1;
  };

  const errored = await runtime.invoke("writeThenError", [], {
    mode: "action",
    state: state.api,
    tools,
    onEvent,
  });
  expect(errored.ok).toBe(false);
  expect(hasCode(errored.diagnostics, W_LOGIC_ERROR)).toBe(true);
  expect(state.values.get("count")).toBe(5);
  expect(state.values.has("ignored")).toBe(false);
  expect(errored.effects).toHaveLength(0);
  expect(toolCalls).toBe(0);
  expect(emitted).toBe(0);

  const budget = await runtime.invoke("writeThenBudget", [], {
    mode: "action",
    state: state.api,
    tools,
    onEvent,
  });
  expect(budget.ok).toBe(false);
  expect(hasCode(budget.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(state.values.get("count")).toBe(5);
  expect(budget.effects).toHaveLength(0);
  expect(toolCalls).toBe(0);
  expect(emitted).toBe(0);
});

test("logic read-only and canvas modes enforce writes/actions/commands", () => {
  const runtime = runtimeWith(
    `
    function impure() {
      state.count = state.count + 1;
      set("count", 99);
      call("t", {}, "x");
      emit("e");
      return 1;
    }
    function pure(x) {
      return x + state.count;
    }
    function draw() {
      clear("background");
      rect(0, 0, 10, 10, { fill: "primary", radius: 2 });
      return 1;
    }
    function drawThenWrite() {
      rect(0, 0, 5, 5, { fill: "primary" });
      state.count = 42;
      return 1;
    }
    function badColor() {
      rect(0, 0, 5, 5, { fill: "#ff0000" });
      return 1;
    }
    function readonlyCall() {
      call("t", {}, "x");
      return 1;
    }
    function readonlyEmit() {
      emit("e");
      return 1;
    }
    function readonlyDraw() {
      rect(0, 0, 1, 1);
      return 1;
    }
    function drawThenAction() {
      clear();
      call("t", {}, "x");
      return 1;
    }
  `);
  const state = makeMemoryState({ count: 3 });

  const impure = runtime.invokeSync("impure", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(impure.ok).toBe(false);
  expect(impure.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(state.values.get("count")).toBe(3);
  expect(impure.effects).toHaveLength(0);

  const pure = runtime.invokeSync("pure", [2], {
    mode: "readonly",
    state: state.api,
  });
  expect(pure.ok).toBe(true);
  expect(pure.value).toBe(5);

  const readonlyDraw = runtime.invokeSync("draw", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(readonlyDraw.ok).toBe(false);
  expect(readonlyDraw.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(readonlyDraw.commands).toHaveLength(0);

  let sideEffects = 0;
  const readonlyTools = {
    t: async () => {
      sideEffects += 1;
      return 1;
    },
  };
  const readonlyOnEvent = () => {
    sideEffects += 1;
  };
  for (const fn of ["readonlyCall", "readonlyEmit", "readonlyDraw"]) {
    const rejected = runtime.invokeSync(fn, [], {
      mode: "readonly",
      state: state.api,
      tools: readonlyTools,
      onEvent: readonlyOnEvent,
      canvas: () => {
        sideEffects += 1;
      },
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
    expect(rejected.effects).toHaveLength(0);
    expect(rejected.commands).toHaveLength(0);
  }
  expect(sideEffects).toBe(0);

  const received: Array<{ op: string }> = [];
  const canvas = runtime.invokeSync("draw", [], {
    mode: "canvas",
    state: state.api,
    canvas: (command) => {
      received.push({ op: command.op });
    },
  });
  expect(canvas.ok).toBe(true);
  expect(canvas.commands.map((command) => command.op)).toEqual(["clear", "rect"]);
  expect(received.map((command) => command.op)).toEqual(["clear", "rect"]);
  expect(state.values.get("count")).toBe(3);

  const canvasWrite = runtime.invokeSync("drawThenWrite", [], {
    mode: "canvas",
    state: state.api,
    canvas: (command) => {
      received.push({ op: command.op });
    },
  });
  expect(canvasWrite.ok).toBe(false);
  expect(canvasWrite.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(canvasWrite.commands).toHaveLength(0);
  expect(received.map((command) => command.op)).toEqual(["clear", "rect"]);

  const invalidColor = runtime.invokeSync("badColor", [], {
    mode: "canvas",
    state: state.api,
  });
  expect(invalidColor.ok).toBe(false);
  expect(hasCode(invalidColor.diagnostics, W_CANVAS_INVALID)).toBe(true);

  const canvasAction = runtime.invokeSync("drawThenAction", [], {
    mode: "canvas",
    state: state.api,
    canvas: (command) => {
      received.push({ op: command.op });
    },
  });
  expect(canvasAction.ok).toBe(false);
  expect(canvasAction.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(canvasAction.commands).toHaveLength(0);
});

test("logic canvas op budget aborts and discards commands", () => {
  const runtime = runtimeWith(
    `
    function many() {
      let i = 0;
      while (i < 10) {
        rect(i, 0, 1, 1, { fill: "primary" });
        i += 1;
      }
      return i;
    }
  `,
    { maxCanvasOps: 3 },
  );
  const state = makeMemoryState();
  let sinkCalls = 0;
  const result = runtime.invokeSync("many", [], {
    mode: "canvas",
    state: state.api,
    canvas: () => {
      sinkCalls += 1;
    },
  });
  expect(result.ok).toBe(false);
  expect(hasCode(result.diagnostics, E_CANVAS_BUDGET)).toBe(true);
  expect(result.commands).toHaveLength(0);
  expect(sinkCalls).toBe(0);
});

test("logic functions are callable from IU-Expr read-only and reject writes", () => {
  const runtime = runtimeWith(`
    function pure(x) { return x * 2; }
    function impure() { state.count = state.count + 1; return 1; }
  `);
  const state = makeMemoryState({ count: 4 });
  const collector = createDiagnosticCollector();
  const functions = createReadOnlyLogicFunctions(runtime, {
    getState: (key) => state.api.get(key),
  });
  const scope: Scope = {
    state: createReactiveState((key) => state.api.get(key)),
    data: undefined,
    answer: { done: false },
    functions,
    diagnostics: collector,
  };
  const pure = evaluateSource("pure(21)", scope);
  expect(pure.ok).toBe(true);
  expect(pure.value).toBe(42);

  const impure = evaluateSource("impure()", scope);
  expect(impure.ok).toBe(false);
  expect(hasCode(impure.diagnostics, W_LOGIC_WRITE_IN_EXPR)).toBe(true);
  expect(state.values.get("count")).toBe(4);
});

test("logic calls from IU-Expr charge the outer step budget", () => {
  const runtime = runtimeWith(`
    function tick() {
      let i = 0;
      while (i < 10) {
        i += 1;
      }
      return i;
    }
  `);
  const state = makeMemoryState();
  const functions = createReadOnlyLogicFunctions(runtime, {
    getState: (key) => state.api.get(key),
  });
  const scope: Scope = {
    state: createReactiveState((key) => state.api.get(key)),
    data: undefined,
    answer: { done: false },
    functions,
  };
  const calls = Array.from({ length: 40 }, () => "tick()").join(", ");
  const result = evaluateSource(`[${calls}]`, scope, {
    budget: { maxSteps: 200 },
  });
  expect(result.ok).toBe(false);
  expect(hasCode(result.diagnostics, E_EXPR_BUDGET)).toBe(true);
  expect(result.steps).toBeLessThanOrEqual(250);

  const unknown = evaluateSource("laterFn()", scope);
  expect(unknown.ok).toBe(false);
  expect(hasCode(unknown.diagnostics, W_UNKNOWN_ACTION)).toBe(true);
});

test("uncompiled logic function calls are W_UNKNOWN_ACTION no-ops", async () => {
  const runtime = runtimeWith(`
    function early() {
      state.before = 1;
      laterFn();
      state.after = 2;
      return 7;
    }
    function returnUnknown() {
      return laterFn();
    }
  `);
  const state = makeMemoryState({});
  const result = await runtime.invoke("early", [], {
    mode: "action",
    state: state.api,
  });
  expect(result.ok).toBe(true);
  expect(result.value).toBe(7);
  expect(result.committed).toBe(true);
  expect(state.values.get("before")).toBe(1);
  expect(state.values.get("after")).toBe(2);
  expect(hasCode(result.diagnostics, W_UNKNOWN_ACTION)).toBe(true);

  const returned = runtime.invokeSync("returnUnknown", [], {
    mode: "readonly",
    state: state.api,
  });
  expect(returned.ok).toBe(true);
  expect(returned.value).toBeUndefined();
  expect(hasCode(returned.diagnostics, W_UNKNOWN_ACTION)).toBe(true);
});

test("logic functions are callable from IU-Action as transactional handlers", async () => {
  const runtime = runtimeWith(`
    function bump() {
      state.count = state.count + 1;
      call("lookup", { q: state.count }, "result");
      emit("bumped", state.count);
      return state.count;
    }
  `);
  const state = makeMemoryState({ count: 1 });
  const calls: Array<Record<string, unknown>> = [];
  const events: Array<{ name: string; payload?: unknown }> = [];
  const result = await executeActionSource("bump()", {
    state: actionStateFrom(state.api),
    functions: createLogicActionFunctions(runtime),
    exprFunctions: runtime.createExprFunctions({
      getState: (key) => state.api.get(key),
    }),
    tools: {
      lookup: async (args) => {
        calls.push(args);
        return 99;
      },
    },
    onEvent: (event) => {
      events.push({ name: event.name, payload: event.payload });
    },
  });
  expect(result.status).toBe("ok");
  expect(state.values.get("count")).toBe(2);
  expect(state.values.get("result")).toBe(99);
  expect(calls).toEqual([{ q: 2 }]);
  expect(events).toEqual([{ name: "bumped", payload: 2 }]);
});

test("forbidden logic syntax is rejected with E_LOGIC_PARSE", () => {
  const cases: Array<[string, string]> = [
    ["async", "async function f() { return 1; }"],
    ["await", "function f() { return await x; }"],
    ["arrow closure", "function f() { const g = (x) => x; return g(1); }"],
    ["function expression", "function f() { const g = function() { return 1; }; }"],
    ["nested function", "function outer() { function inner() { return 1; } }"],
    ["eval", "function f() { return eval('1'); }"],
    ["Function", "function f() { return Function('return 1')(); }"],
    ["setTimeout", "function f() { setTimeout('x', 1); }"],
    ["setInterval", "function f() { setInterval('x', 1); }"],
    ["regex", "function f() { return /abc/.test('abc'); }"],
    ["Date", "function f() { return Date.now(); }"],
    ["new", "function f() { const d = new Date(); }"],
    ["random", "function f() { return Math.random(); }"],
    ["import", "function f() { return import('x'); }"],
    ["require", "function f() { return require('x'); }"],
    ["fetch", "function f() { return fetch('http://example.com'); }"],
    ["localStorage", "function f() { return localStorage.getItem('x'); }"],
    ["document", "function f() { return document.title; }"],
    ["window", "function f() { return window.location; }"],
    ["class", "function f() { class A {} }"],
    ["delete", "function f() { delete state.x; }"],
    ["top-level statement", "const x = 1;"],
    ["action in expression", "function f() { const x = set('a', 1); }"],
    ["data root", "function f() { return data.x; }"],
    ["bare state", "function f() { return state; }"],
    ["forbidden state key", "function f() { state.__proto__ = 1; }"],
    ["computed forbidden state key", "function f() { return state['__proto__']; }"],
  ];
  for (const [label, source] of cases) {
    const result = compileModule(source);
    expect(`${label}:${result.ok}`).toBe(`${label}:false`);
    expect(hasCode(result.diagnostics, E_LOGIC_PARSE)).toBe(true);
  }
});

test("logic comments are masked inside expressions and action arguments", async () => {
  const runtime = runtimeWith(`
    function comments(x) {
      // leading comment
      let a = 1 /* inline */ + x;
      if (a > 2 // trailing condition comment
      ) {
        set("out", a /* value comment */);
      }
      call("tool", { // args comment
        value: a
      }, "into");
      return "http://example.com/" + a;
    }
  `);
  const state = makeMemoryState();
  const result = await runtime.invoke("comments", [2], {
    mode: "action",
    state: state.api,
    tools: {
      tool: async (args) => {
        expect(args).toEqual({ value: 3 });
        return 7;
      },
    },
  });
  expect(result.ok).toBe(true);
  expect(result.value).toBe("http://example.com/3");
  expect(state.values.get("out")).toBe(3);
  expect(state.values.get("into")).toBe(7);
});

test("logic registry merges blocks, later wins, duplicates warn, failures register none", () => {
  const registry = new LogicRegistry();
  const first = registry.registerBlock(`
    function value() { return 1; }
    function onlyA() { return "a"; }
  `);
  expect(first.ok).toBe(true);
  const second = registry.registerBlock(`
    function value() { return 2; }
    function onlyB() { return "b"; }
  `);
  expect(second.ok).toBe(true);
  expect(hasCode(second.diagnostics, W_DUPLICATE_LOGIC)).toBe(true);
  expect(registry.getFunctionNames().sort()).toEqual(["onlyA", "onlyB", "value"]);
  expect(registry.invokeSync("value", [], { mode: "readonly" }).value).toBe(2);
  expect(registry.invokeSync("onlyA", [], { mode: "readonly" }).value).toBe("a");

  const bad = registry.registerBlock(`
    function good() { return 1; }
    function bad() { let = 2; }
  `);
  expect(bad.ok).toBe(false);
  expect(hasCode(bad.diagnostics, E_LOGIC_PARSE)).toBe(true);
  expect(registry.hasFunction("good")).toBe(false);
  expect(registry.hasFunction("value")).toBe(true);
});

test("logic budgets: max functions, nodes, block bytes", () => {
  const maxFuncsRegistry = new LogicRegistry({ maxLogicFuncs: 2 });
  expect(
    maxFuncsRegistry.registerBlock(`
      function a() { return 1; }
      function b() { return 2; }
    `).ok,
  ).toBe(true);
  const overflow = maxFuncsRegistry.registerBlock(`
    function c() { return 3; }
  `);
  expect(overflow.ok).toBe(false);
  expect(hasCode(overflow.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(maxFuncsRegistry.functionCount()).toBe(2);

  const tooManyInBlock = compileModule(
    "function a() { return 1; } function b() { return 2; }",
    { maxLogicFuncs: 1 },
  );
  expect(tooManyInBlock.ok).toBe(false);
  expect(hasCode(tooManyInBlock.diagnostics, E_LOGIC_BUDGET)).toBe(true);

  const tooManyNodes = compileModule(
    "function big() { let a = 1; a += 1; a += 1; a += 1; return a; }",
    { maxLogicFuncNodes: 5 },
  );
  expect(tooManyNodes.ok).toBe(false);
  expect(hasCode(tooManyNodes.diagnostics, E_LOGIC_BUDGET)).toBe(true);

  const tooManyBytes = compileModule("function f() { return 1; }", {
    maxLogicBlockBytes: 10,
  });
  expect(tooManyBytes.ok).toBe(false);
  expect(hasCode(tooManyBytes.diagnostics, E_LOGIC_BUDGET)).toBe(true);

  const defaultBytes = compileModule(
    "function f() { return 1; }" + " ".repeat(33_000),
  );
  expect(defaultBytes.ok).toBe(false);
  expect(hasCode(defaultBytes.diagnostics, E_LOGIC_BUDGET)).toBe(true);
});

test("static validation helpers compile logic blocks without executing", () => {
  const markdown = [
    "Intro",
    "",
    "```logic",
    "function add(a, b) { return a + b; }",
    "function boom() { state.x = 1; return 1; }",
    "```",
    "",
    "```logic",
    "function broken( {",
    "```",
    "",
  ].join("\n");
  const fences = extractLogicFences(markdown);
  expect(fences).toHaveLength(2);
  expect(fences[0].closed).toBe(true);
  expect(fences[1].closed).toBe(true);

  const validated = validateLogicBlocks(markdown);
  expect(validated.ok).toBe(false);
  expect(hasCode(validated.diagnostics, E_LOGIC_PARSE)).toBe(true);
  expect(validated.functions).toEqual(["add", "boom"]);

  const single = validateLogicSource(
    "function pure(x) { return x + 1; }",
  );
  expect(single.ok).toBe(true);
  expect(single.functions).toEqual(["pure"]);
  expect(single.diagnostics).toHaveLength(0);

  const duplicateMarkdown = [
    "```logic",
    "function f() { return 1; }",
    "```",
    "```logic",
    "function f() { return 2; }",
    "```",
  ].join("\n");
  const duplicated = validateLogicBlocks(duplicateMarkdown);
  expect(duplicated.ok).toBe(true);
  expect(hasCode(duplicated.diagnostics, W_DUPLICATE_LOGIC)).toBe(true);

  const unclosed = validateLogicBlocks("```logic\nfunction f() { return 1; }\n");
  expect(unclosed.ok).toBe(false);
  expect(hasCode(unclosed.diagnostics, E_LOGIC_PARSE)).toBe(true);
  expect(unclosed.functions).toEqual([]);
});

test("validateLogicBlocks bounds returned diagnostics with maxDiagnostics", () => {
  const blocks: string[] = [];
  for (let i = 0; i < 20; i++) {
    blocks.push("```logic\nfunction bad" + i + "( {\n```");
  }
  const result = validateLogicBlocks(blocks.join("\n"), {
    maxDiagnostics: 5,
  });
  expect(result.ok).toBe(false);
  expect(result.diagnostics.length).toBeLessThanOrEqual(5);
  expect(hasCode(result.diagnostics, W_DIAGNOSTIC_LIMIT)).toBe(true);
});

test("logic budget hard caps align with SPEC nominal limits", () => {
  const resolved = resolveLogicBudget({
    maxLogicBlockBytes: 999_999,
    maxLogicFuncs: 9_999,
    maxLogicFuncNodes: 999_999,
    maxLogicSteps: 999_999,
    maxLogicCallDepth: 9_999,
    maxCanvasOps: 999_999,
  });
  expect(resolved.maxLogicBlockBytes).toBe(32_768);
  expect(resolved.maxLogicFuncs).toBe(100);
  expect(resolved.maxLogicFuncNodes).toBe(4_000);
  expect(resolved.maxLogicSteps).toBe(5_000);
  expect(resolved.maxLogicCallDepth).toBe(32);
  expect(resolved.maxCanvasOps).toBe(500);
});

test("worst-case 5000-step call is bounded and completes promptly", () => {
  const runtime = runtimeWith(`
    function spin() {
      let i = 0;
      while (true) {
        i += 1;
      }
      return i;
    }
  `);
  const start = performance.now();
  const result = runtime.invokeSync("spin", [], { mode: "readonly" });
  const elapsed = performance.now() - start;
  expect(result.ok).toBe(false);
  expect(hasCode(result.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(result.steps).toBeLessThanOrEqual(5200);
  expect(elapsed).toBeLessThan(1000);
});

test("IntelligentAnswer compiles logic blocks and wires expr/action calls", async () => {
  const app = await open("./logic-answer.tsx");
  await app.waitFor("text:Double: 42");
  await app.waitFor("text:Clicks: 0");
  await app.waitFor("text:W_UNKNOWN_ACTION");
  expect(app.texts().join("\n")).not.toContain("LOGIC_SOURCE_SHOULD_NOT_RENDER");
  await app.press("label:LogicBump");
  await app.waitFor("text:Clicks: 1");
  await app.press("label:LogicBump");
  await app.waitFor("text:Clicks: 2");
});

test("nested IU-Expr and IU-Logic calls share one hard step budget without overshoot", () => {
  const arr = Array.from({ length: 256 }, (_, i) => i);
  const joins = Array(19).fill('join(state.arr, ",")').join(", ");
  for (const order of ["joinFirst", "logicFirst"] as const) {
    const body = order === "joinFirst" ? `[${joins}, base()]` : `[base(), ${joins}]`;
    const lr = new LogicRuntime();
    lr.registerBlock(
      `function base() { let i = 0; while (i < 3600) { i += 1; } return i; }\nfunction run() { return ${body}; }`,
    );
    const r = lr.invokeSync("run", [], {
      mode: "readonly",
      state: { arr },
      budget: { maxLogicSteps: 5000 },
    });
    expect(r.ok).toBe(false);
    expect(hasCode(r.diagnostics, E_LOGIC_BUDGET)).toBe(true);
    expect(r.steps).toBeLessThanOrEqual(5100);
  }

  // Budget abort inside nested logic expression rolls back outer pending writes.
  const lr2 = new LogicRuntime();
  lr2.registerBlock(
    'function spin() { let i = 0; while (i < 100000) { i += 1; } return i; }\nfunction bad() { state.x = 1; spin(); return 2; }',
  );
  const mem = makeMemoryState({ x: 0 });
  const rb = lr2.invokeSync("bad", [], {
    mode: "action",
    state: mem.api,
    budget: { maxLogicSteps: 300 },
  });
  expect(rb.ok).toBe(false);
  expect(hasCode(rb.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(mem.values.get("x")).toBe(0);

  // Pure IU-Expr calling logic functions through ExprCallable context also shares budget.
  const lr3 = new LogicRuntime();
  lr3.registerBlock("function longLoop() { let i = 0; while (i < 100000) { i += 1; } return i; }");
  const pureExpr = evaluateSource(
    "join(arr, ',') + '|' + longLoop()",
    { state: { arr: Array.from({ length: 200 }, (_, i) => i) }, data: {}, answer: { done: false }, functions: lr3.createExprFunctions({ state: {} }) },
    { maxSteps: 500 },
  );
  expect(pureExpr.ok).toBe(false);
  expect(pureExpr.steps).toBeLessThanOrEqual(600);
});

test("builtin len/upper/lower/num stay inside logic budget without host watchdog escape", () => {
  // 120,000-key plain object (under 1 MiB JSON) previously ran ~1.2s+ per 5,000-step
  // loop in native code and tripped NSH's 2000 ms uncatchable call watchdog.
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$";
  const bigObj: Record<string, number> = {};
  for (let i = 0; i < 120000; i++) {
    bigObj[alpha[i & 63] + alpha[(i >> 6) & 63] + alpha[(i >> 12) & 63]] = i;
  }
  const runtime = new LogicRuntime();
  runtime.registerBlock(`
    function hammerLen(o) { let i = 0; while (i < 1000000) { let n = len(o); i += 1; } return i; }
    function hammerUpper(s) { let i = 0; while (i < 100000) { let t = upper(s); i += 1; } return i; }
    function hammerLower(s) { let i = 0; while (i < 100000) { let t = lower(s); i += 1; } return i; }
    function hammerNum(s) { let i = 0; while (i < 100000) { let t = num(s); i += 1; } return i; }
  `);

  const lenStart = performance.now();
  const lenResult = runtime.invokeSync("hammerLen", [bigObj], { mode: "readonly" });
  const lenElapsed = performance.now() - lenStart;
  expect(lenResult.ok).toBe(false);
  expect(hasCode(lenResult.diagnostics, E_LOGIC_BUDGET)).toBe(true);
  expect(lenElapsed).toBeLessThan(500);

  const bigText = "ß".repeat(200000);
  for (const fn of ["hammerUpper", "hammerLower"] as const) {
    const start = performance.now();
    const r = runtime.invokeSync(fn, [bigText], { mode: "readonly" });
    expect(r.ok).toBe(false);
    expect(performance.now() - start).toBeLessThan(200);
  }

  const numStart = performance.now();
  const numRes = runtime.invokeSync("hammerNum", ["1".repeat(5000)], { mode: "readonly" });
  expect(numRes.ok).toBe(false);
  expect(performance.now() - numStart).toBeLessThan(200);

  // Small-to-moderate intermediate case expansion (input <= maxOutputLength but
  // output > maxOutputLength, e.g. 'ß' expands 2x) is also rejected.
  const expandStart = performance.now();
  const expandRes = runtime.invokeSync("hammerUpper", ["ß".repeat(3000)], { mode: "readonly" });
  expect(expandRes.ok).toBe(false);
  expect(performance.now() - expandStart).toBeLessThan(200);

  // Normal small inputs remain unchanged.
  const small = runtime.invokeSync("hammerLen", [{ a: 1, b: 2 }], { mode: "readonly", budget: { maxLogicSteps: 5000 } });
  expect(small.ok).toBe(false); // still an infinite loop, bounded by steps
  const upperSmall = new LogicRuntime();
  upperSmall.registerBlock("function u(s) { return upper(s); }\nfunction l(s) { return lower(s); }");
  expect(upperSmall.invokeSync("u", ["abc"], { mode: "readonly" }).value).toBe("ABC");
  expect(upperSmall.invokeSync("l", ["ABC"], { mode: "readonly" }).value).toBe("abc");
});

test("IntelligentAnswer allowLogic=false keeps logic blocks hidden and disables functions", async () => {
  const app = await open("./logic-disabled.tsx");
  await app.waitFor("text:Secret: none");
  expect(app.texts().join("\n")).not.toContain("state.secret");
  await app.waitFor("text:W_UNKNOWN_ACTION");
  await app.press("label:HiddenBump");
  await app.waitFor("text:Secret: none");
});
