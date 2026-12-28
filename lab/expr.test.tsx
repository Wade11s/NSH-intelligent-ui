import { computed, signal } from "nsh";
import { expect, test } from "nsh/test";
import {
  ActionExecutor,
  buildBindAction,
  buildBindPlan,
  clearActionCache,
  clearExpressionCache,
  createDiagnosticCollector,
  createReactiveState,
  E_EXPR_BUDGET,
  E_EXPR_PARSE,
  evaluateExpression,
  evaluateExpressionResult,
  evaluateSource,
  executeAction,
  executeActionSource,
  expressionCacheSize,
  ExprRuntimeError,
  initializeBoundCell,
  parseAction,
  parseExpression,
  W_ACTION_FAILED,
  W_EXPR_EVAL,
  W_INVALID_ACTION,
  W_LOGIC_WRITE_IN_EXPR,
  W_UNKNOWN_ACTION,
  W_UNKNOWN_TOOL,
  type ActionStateApi,
  type ExprAst,
  type Scope,
} from "nsh-intelligent-ui";

function makeScope(overrides: Partial<Scope> = {}): Scope {
  const defaultState: Record<string, unknown> = {
    count: 3,
    ratio: 0.25,
    name: "Ada",
    active: true,
    empty: "",
    zero: 0,
    nothing: null,
    missingKey: undefined,
    key: "name",
    "x-y": 7,
    items: [1, 2, 3],
    user: { name: "Ada", address: { city: "Seattle" } },
  };
  return {
    ...overrides,
    state: overrides.state ?? defaultState,
    data:
      overrides.data !== undefined
        ? overrides.data
        : { list: [10, 20], nested: { ok: true }, label: "data" },
    answer: overrides.answer ?? { done: false },
    props: overrides.props ?? { title: "Hi" },
  };
}

function valueOf(source: string, scope: Scope = makeScope(), options = {}): unknown {
  return evaluateSource(source, scope, options).value;
}

function makeMemoryState(initial: Record<string, unknown> = {}): {
  api: ActionStateApi;
  values: Map<string, unknown>;
} {
  const values = new Map<string, unknown>(Object.entries(initial));
  const initialValues = new Map<string, unknown>(Object.entries(initial));
  const api: ActionStateApi = {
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
  return { api, values };
}

test("parser produces a frozen AST and uses the shared 512-entry LRU cache", () => {
  clearExpressionCache();
  const parsed = parseExpression("1 + 2 * 3");
  expect(parsed.ok).toBe(true);
  expect(parsed.nodes).toBeGreaterThan(3);
  const ast = parsed.ast;
  expect(ast).toBeDefined();
  if (ast === undefined) return;
  expect(Object.isFrozen(ast)).toBe(true);
  if (ast.kind === "binary") {
    expect(Object.isFrozen(ast.left)).toBe(true);
    expect(Object.isFrozen(ast.right)).toBe(true);
  }
  expect(parsed.diagnostics).toHaveLength(0);
  expect(valueOf("1 + 2 * 3")).toBe(7);

  clearExpressionCache();
  expect(expressionCacheSize()).toBe(0);
  for (let i = 0; i < 513; i++) {
    expect(parseExpression(`${i} + 1`).ok).toBe(true);
  }
  expect(expressionCacheSize()).toBe(512);
  // The first entry was evicted; recompiling it keeps the cache bounded.
  expect(parseExpression("0 + 1").ok).toBe(true);
  expect(expressionCacheSize()).toBe(512);
  clearExpressionCache();
});

test("parse failures return diagnostics without throwing", () => {
  const empty = parseExpression("");
  expect(empty.ok).toBe(false);
  expect(empty.ast).toBeUndefined();
  expect(empty.diagnostics[0].code).toBe(E_EXPR_PARSE);

  const trailing = parseExpression("1 +");
  expect(trailing.ok).toBe(false);
  expect(trailing.diagnostics[0].code).toBe(E_EXPR_PARSE);

  const notString = parseExpression(123 as unknown as string);
  expect(notString.ok).toBe(false);
  expect(notString.diagnostics[0].code).toBe(E_EXPR_PARSE);
});

test("table-driven operators, literals, member access, and optional chaining", () => {
  const scope = makeScope();
  const cases: Array<[string, unknown]> = [
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["10 - 4", 6],
    ["7 % 4", 3],
    ["7 / 2", 3.5],
    ["-5", -5],
    ["- -5", 5],
    ["!false", true],
    ["!0", true],
    ["!\"x\"", false],
    ["\"a\" + \"b\"", "ab"],
    ["\"n=\" + 5", "n=5"],
    ["1 + \"2\"", "12"],
    ["\"x\" + true", "xtrue"],
    ["\"a\" + null", "anull"],
    ["1 < 2", true],
    ["2 <= 2", true],
    ["3 > 4", false],
    ["4 >= 4", true],
    ["\"a\" < \"b\"", true],
    ["\"10\" < \"9\"", true],
    ["1 == 1", true],
    ["1 == \"1\"", false],
    ["1 != \"1\"", true],
    ["null == null", true],
    ["null == 0", false],
    ["1 === 1", true],
    ["1 === \"1\"", false],
    ["1 !== \"1\"", true],
    ["state.missingKey === state.missingKey", true],
    ["state.missingKey == null", false],
    ["true && false", false],
    ["0 || \"fallback\"", "fallback"],
    ["\"a\" || \"b\"", "a"],
    ["null && state.count", null],
    ["state.count > 2 && state.active", true],
    ["!state.missingKey", true],
    ["state.count > 2 ? \"big\" : \"small\"", "big"],
    ["false ? 1 : true ? 2 : 3", 2],
    ["[1, 2, 3]", [1, 2, 3]],
    ["[]", []],
    ["[\"a\", true, null]", ["a", true, null]],
    ["({ a: 1, b: \"x\", c: [2, 3] })", { a: 1, b: "x", c: [2, 3] }],
    ["({ \"key\": 1, other: true })", { key: 1, other: true }],
    ["state.count", 3],
    ["state['x-y']", 7],
    ["state[state.key]", "Ada"],
    ["state.items[1]", 2],
    ["state.items.length", 3],
    ["state.user.address.city", "Seattle"],
    ["state.missingKey", undefined],
    ["state.missingKey.deep", undefined],
    ["data.list[0]", 10],
    ["props.title", "Hi"],
    ["answer.done", false],
    ["\"abc\".length", 3],
    ["\"abc\"[1]", "b"],
    ["state.user?.name", "Ada"],
    ["state.missingKey?.deep", undefined],
    ["state.nothing?.deep", undefined],
    ["state.user?.address?.city", "Seattle"],
    ["state.items?.[2]", 3],
    ["state.missingKey?.deep?.more", undefined],
    ["state.missingKey + 1", undefined],
    ["state.missingKey - 1", undefined],
    ["state.missingKey || 5", 5],
    ["round(1.2345, 2)", 1.23],
    ["round(1.5)", 2],
    ["floor(1.9)", 1],
    ["ceil(1.1)", 2],
    ["abs(-3)", 3],
    ["min(3, 1, 2)", 1],
    ["max(3, 1, 2)", 3],
    ["clamp(15, 0, 10)", 10],
    ["clamp(-2, 0, 10)", 0],
    ["format(1234.5, 1)", "1234.5"],
    ["format(2, 2)", "2.00"],
    ["percent(0.256, 1)", "25.6%"],
    ["percent(1)", "100%"],
    ["len(\"hello\")", 5],
    ["len([1, 2])", 2],
    ["len({ a: 1, b: 2 })", 2],
    ["join([\"a\", \"b\", 3], \"-\")", "a-b-3"],
    ["lower(\"AbC\")", "abc"],
    ["upper(\"AbC\")", "ABC"],
    ["str(42)", "42"],
    ["str([1, 2])", "1,2"],
    ["num(\" 42.5 \")", 42.5],
    ["num(true)", 1],
    ["not(0)", true],
    ["not(1)", false],
    ["Math.round(2.6)", 3],
    ["Math.floor(2.9)", 2],
    ["Math.ceil(2.1)", 3],
    ["Math.abs(-4)", 4],
    ["Math.min(4, 2)", 2],
    ["Math.max(4, 2)", 4],
    ["Math.pow(2, 3)", 8],
    ["Math.sqrt(9)", 3],
    ["len(state.items) + 1", 4],
  ];

  for (const [source, expected] of cases) {
    const result = evaluateSource(source, scope);
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toHaveLength(0);
    expect(result.value).toEqual(expected);
  }
});

test("undefined propagation and numeric edge cases record deduplicated diagnostics", () => {
  const scope = makeScope();
  expect(valueOf("str(state.missingKey)", scope)).toBeUndefined();
  expect(valueOf("lower(state.missingKey)", scope)).toBeUndefined();
  expect(valueOf("len(state.missingKey)", scope)).toBeUndefined();
  expect(valueOf("join(state.missingKey, ',')", scope)).toBeUndefined();
  expect(valueOf("state.missingKey?.x", scope)).toBeUndefined();

  const edgeCases = [
    "1 / 0",
    "0 / 0",
    "1 % 0",
    "Math.sqrt(-1)",
    "clamp(1, 5, 2)",
    "round(1.2, 20)",
    "format(1.2, -1)",
    "percent(1.2, 99)",
    "num(\"abc\")",
    "round()",
    "clamp(1, 2)",
    "join(1, ',')",
    "unknownFunction(1)",
    "Math.pi",
  ];
  for (const source of edgeCases) {
    const result = evaluateSource(source, scope);
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0].code).toBe(W_EXPR_EVAL);
  }

  // 1/0 reports once, then undefined propagates through the addition.
  const chained = evaluateSource("1 / 0 + 2", scope);
  expect(chained.value).toBeUndefined();
  expect(chained.diagnostics).toHaveLength(1);
  expect(chained.diagnostics[0].code).toBe(W_EXPR_EVAL);

  // Repeated evaluations dedupe through a shared collector.
  const collector = createDiagnosticCollector();
  evaluateSource("1 / 0", scope, { diagnostics: collector, key: "n1", attr: "value" });
  evaluateSource("1 / 0", scope, { diagnostics: collector, key: "n1", attr: "value" });
  expect(collector.size).toBe(1);
  expect(collector.hasCode(W_EXPR_EVAL)).toBe(true);

  // A failure anywhere in a container expression discards the whole value.
  const containerArray = evaluateSource("[1, 1 / 0]", scope);
  expect(containerArray.ok).toBe(false);
  expect(containerArray.value).toBeUndefined();
  expect(containerArray.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const containerObject = evaluateSource("({ a: 1, b: unknownVar })", scope);
  expect(containerObject.ok).toBe(false);
  expect(containerObject.value).toBeUndefined();
  expect(containerObject.diagnostics[0].code).toBe(W_EXPR_EVAL);
});

test("array traversal respects step/element/output caps and cycle guards", () => {
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  const big = Array.from({ length: 2000 }, (_, index) => index);
  const longStrings = Array.from({ length: 100 }, () => "x".repeat(100));
  const nested: unknown[] = [1, [2, [3]]];
  const scope = makeScope({
    state: { big, cyclic, longStrings, nested },
  });

  // Huge arrays hit the element cap before overflowing the default step budget.
  const cappedJoin = evaluateSource("join(state.big, ',')", scope);
  expect(cappedJoin.ok).toBe(false);
  expect(cappedJoin.value).toBeUndefined();
  expect(cappedJoin.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const cappedStr = evaluateSource("str(state.big)", scope);
  expect(cappedStr.ok).toBe(false);
  expect(cappedStr.value).toBeUndefined();
  expect(cappedStr.diagnostics[0].code).toBe(W_EXPR_EVAL);

  // A tighter step budget aborts traversal with E_EXPR_BUDGET.
  const stepBudget = evaluateSource("join(state.big, ',')", scope, {
    budget: { maxSteps: 10 },
  });
  expect(stepBudget.ok).toBe(false);
  expect(stepBudget.value).toBeUndefined();
  expect(stepBudget.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  // Output length cap applies to join.
  const longJoin = evaluateSource("join(state.longStrings, ',')", scope);
  expect(longJoin.ok).toBe(false);
  expect(longJoin.value).toBeUndefined();
  expect(longJoin.diagnostics[0].code).toBe(W_EXPR_EVAL);

  // Nested arrays still stringify within limits.
  expect(valueOf("str(state.nested)", scope)).toBe("1,2,3");

  // Cyclic arrays degrade cleanly to diagnostics without a RangeError.
  const cyclicStr = evaluateSource("str(state.cyclic)", scope);
  expect(cyclicStr.ok).toBe(false);
  expect(cyclicStr.value).toBeUndefined();
  expect(cyclicStr.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const cyclicJoin = evaluateSource("join(state.cyclic, ',')", scope);
  expect(cyclicJoin.ok).toBe(false);
  expect(cyclicJoin.value).toBeUndefined();
  expect(cyclicJoin.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const cyclicConcat = evaluateSource("state.cyclic + 'x'", scope);
  expect(cyclicConcat.ok).toBe(false);
  expect(cyclicConcat.value).toBeUndefined();
  expect(cyclicConcat.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const deepNested = evaluateSource("state.nested + 'x'", scope);
  expect(deepNested.ok).toBe(true);
  expect(deepNested.value).toBe("1,2,3x");
});

test("builtin allowlists narrow functions and host functions run read-only", () => {
  const scope = makeScope();
  const narrowed = evaluateSource("round(1.5)", scope, { allowFunctions: ["floor"] });
  expect(narrowed.ok).toBe(false);
  expect(narrowed.diagnostics[0].code).toBe(W_EXPR_EVAL);
  expect(narrowed.value).toBeUndefined();
  // Allowlist matching is exact per spelling.
  expect(evaluateSource("floor(1.5)", scope, { allowFunctions: ["floor"] }).value).toBe(1);
  expect(
    evaluateSource("Math.floor(1.5)", scope, { allowFunctions: ["floor"] }).ok,
  ).toBe(false);
  expect(
    evaluateSource("round(1.5)", scope, { allowFunctions: ["Math.round"] }).ok,
  ).toBe(false);
  expect(
    evaluateSource("Math.round(1.5)", scope, { allowFunctions: ["Math.round"] }).value,
  ).toBe(2);
  expect(
    evaluateSource("floor(1.5)", scope, { allowFunctions: ["floor", "Math.floor"] }).value,
  ).toBe(1);
  expect(
    evaluateSource("Math.floor(1.5)", scope, {
      allowFunctions: ["floor", "Math.floor"],
    }).value,
  ).toBe(1);

  let sawReadOnly = false;
  const withFunctions = makeScope({
    functions: {
      double: (args, context) => {
        sawReadOnly = context.readOnly;
        return Number(args[0]) * 2;
      },
      returnsFunction: () => () => 1,
      writes: (_args, context) => {
        context.report(W_LOGIC_WRITE_IN_EXPR, "no writes");
        return 1;
      },
      throwsTyped: () => {
        throw new ExprRuntimeError(W_LOGIC_WRITE_IN_EXPR, "blocked write");
      },
      throwsGeneric: () => {
        throw new Error("boom");
      },
    },
  });
  expect(valueOf("double(21)", withFunctions)).toBe(42);
  expect(sawReadOnly).toBe(true);

  const returnsFunction = evaluateSource("returnsFunction()", withFunctions);
  expect(returnsFunction.value).toBeUndefined();
  expect(returnsFunction.diagnostics[0].code).toBe(W_EXPR_EVAL);

  const writes = evaluateSource("writes()", withFunctions);
  expect(writes.value).toBeUndefined();
  expect(writes.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);

  const throwsTyped = evaluateSource("throwsTyped()", withFunctions);
  expect(throwsTyped.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);

  const throwsGeneric = evaluateSource("throwsGeneric()", withFunctions);
  expect(throwsGeneric.value).toBeUndefined();
  expect(throwsGeneric.diagnostics[0].code).toBe(W_EXPR_EVAL);
});

test("budgets reject over-long, over-deep, over-node, and over-step expressions", () => {
  const longSource = "1" + " ".repeat(5000);
  const overLong = parseExpression(longSource);
  expect(overLong.ok).toBe(false);
  expect(overLong.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const manyTerms = Array.from({ length: 200 }, () => "1").join(" + ");
  const overNodes = parseExpression(manyTerms);
  expect(overNodes.ok).toBe(false);
  expect(overNodes.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const deepParens = "(".repeat(30) + "1" + ")".repeat(30);
  const overDepth = parseExpression(deepParens);
  expect(overDepth.ok).toBe(false);
  expect(overDepth.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const overDepthArray = parseExpression("[[[[1]]]]", { budget: { maxDepth: 3 } });
  expect(overDepthArray.ok).toBe(false);
  expect(overDepthArray.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const scope = makeScope();
  const parsed = parseExpression("1 + 2 + 3 + 4");
  expect(parsed.ok).toBe(true);
  if (parsed.ast === undefined) return;
  const overSteps = evaluateExpressionResult(parsed.ast, scope, { budget: { maxSteps: 2 } });
  expect(overSteps.ok).toBe(false);
  expect(overSteps.value).toBeUndefined();
  expect(overSteps.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const overEvalNodes = evaluateExpressionResult(parsed.ast, scope, {
    budget: { maxNodes: 2 },
  });
  expect(overEvalNodes.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  const overEvalDepth = evaluateExpressionResult(parsed.ast, scope, {
    budget: { maxDepth: 2 },
  });
  expect(overEvalDepth.diagnostics[0].code).toBe(E_EXPR_BUDGET);

  // Custom budgets cannot bypass the parser's hard stack-safety limit.
  const hardParens = parseExpression("(".repeat(200) + "1" + ")".repeat(200), {
    budget: { maxDepth: 500 },
  });
  expect(hardParens.ok).toBe(false);
  expect(hardParens.diagnostics[0].code).toBe(E_EXPR_BUDGET);
});

test("malicious expressions are rejected with diagnostics and never execute", () => {
  let getterReads = 0;
  const guardedState: Record<string, unknown> = { safe: 1 };
  Object.defineProperty(guardedState, "x", {
    enumerable: true,
    get() {
      getterReads += 1;
      return 42;
    },
  });
  const scope = makeScope({ state: guardedState });

  const malicious = [
    "eval('1+1')",
    "new Function('return 1')()",
    "Function('return 1')()",
    "AsyncFunction('return 1')",
    "GeneratorFunction('return 1')",
    "state.constructor.constructor('return 1')()",
    "state['constructor']",
    "state['__proto__']",
    "state.__proto__",
    "({ __proto__: { polluted: true } })",
    "state.x = 1",
    "state.x += 1",
    "state.x++",
    "state.x--",
    "x = 1",
    "/abc/.test('abc')",
    "Date.now()",
    "new Date()",
    "Math.random()",
    "random()",
    "state.fn()",
    "state.toString",
    "state['toString']",
    "data.constructor",
    "`hello ${1}`",
    "import('fs')",
    "require('fs')",
    "setTimeout(() => 1, 0)",
    "() => 1",
    "function() { return 1; }",
    "this",
    "typeof state",
    "state &&= 1",
    "{ ...state }",
    "state[__proto__]",
  ];

  for (const source of malicious) {
    const result = evaluateSource(source, scope);
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0].code).toBe(E_EXPR_PARSE);
  }
  expect(getterReads).toBe(0);

  // Dynamic property names are blocked at evaluation time too.
  const dynamicScope = makeScope({ state: { key: "constructor", safe: 1 } });
  const dynamic = evaluateSource("state[state.key]", dynamicScope);
  expect(dynamic.value).toBeUndefined();
  expect(dynamic.diagnostics[0].code).toBe(W_EXPR_EVAL);
  expect(dynamicScope.state.safe).toBe(1);

  // Accessor properties on untrusted data are never invoked.
  let dataGetter = 0;
  const data: Record<string, unknown> = {};
  Object.defineProperty(data, "secret", {
    enumerable: true,
    get() {
      dataGetter += 1;
      return "leak";
    },
  });
  const dataScope = makeScope({ data });
  const accessor = evaluateSource("data.secret", dataScope);
  expect(accessor.value).toBeUndefined();
  expect(accessor.diagnostics[0].code).toBe(W_EXPR_EVAL);
  expect(dataGetter).toBe(0);

  // Object literal evaluation produces a plain object with no prototype pollution.
  const objectScope = makeScope();
  const objectResult = evaluateSource("({ a: 1 })", objectScope);
  expect(objectResult.value).toEqual({ a: 1 });
  expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
});

test("state reads create reactive dependencies inside NSH computed", () => {
  const count = signal(2);
  const state = createReactiveState((key) => (key === "count" ? count() : undefined));
  const scope: Scope = { state, data: undefined, answer: { done: false } };
  const parsed = parseExpression("state.count * 10");
  expect(parsed.ok).toBe(true);
  if (parsed.ast === undefined) return;
  const ast: ExprAst = parsed.ast;
  const derived = computed(() => evaluateExpression(ast, scope));
  expect(derived()).toBe(20);
  count.set(5);
  expect(derived()).toBe(50);
  count.set(7);
  expect(derived()).toBe(70);

  // Plain getter-based state objects also work.
  let reads = 0;
  const getterState: Record<string, unknown> = {};
  Object.defineProperty(getterState, "day", {
    enumerable: true,
    get() {
      reads += 1;
      return 172;
    },
  });
  expect(valueOf("state.day + 1", makeScope({ state: getterState }))).toBe(173);
  expect(reads).toBe(1);

  // Proxy state rejects writes.
  let wrote = false;
  try {
    (state as Record<string, unknown>).count = 99;
  } catch {
    wrote = true;
  }
  expect(wrote || state.count === 5).toBe(true);
});

test("action parser accepts direct actions, arrows, state paths, and bind sugar", () => {
  clearActionCache();
  const direct = parseAction("set('open', true)");
  expect(direct.ok).toBe(true);
  expect(direct.plan?.ast.kind).toBe("set");
  expect(Object.isFrozen(direct.plan)).toBe(true);

  const arrow0 = parseAction("() => set('open', true)");
  expect(arrow0.ok).toBe(true);
  expect(arrow0.plan?.params).toEqual([]);

  const arrow1 = parseAction("(v) => set('day', v)");
  expect(arrow1.ok).toBe(true);
  expect(arrow1.plan?.params).toEqual(["v"]);
  expect(arrow1.plan?.valueParam).toBe("v");

  const arrowShort = parseAction("v => toggle('open')");
  expect(arrowShort.ok).toBe(true);
  expect(arrowShort.plan?.valueParam).toBe("v");

  const arrowValue = parseAction("($value) => set('day', $value)");
  expect(arrowValue.ok).toBe(true);
  expect(arrowValue.plan?.valueParam).toBe("$value");

  const arrowEvent = parseAction("($event) => set('last', $event.value)");
  expect(arrowEvent.ok).toBe(true);
  expect(arrowEvent.plan?.eventParam).toBe("$event");

  const arrowTwo = parseAction("(v, e) => set('both', v + e.extra)");
  expect(arrowTwo.ok).toBe(true);
  expect(arrowTwo.plan?.valueParam).toBe("v");
  expect(arrowTwo.plan?.eventParam).toBe("e");

  const statePath = parseAction("set(state.x, 1)");
  expect(statePath.ok).toBe(true);
  expect(statePath.plan?.ast.kind).toBe("set");
  if (statePath.plan?.ast.kind === "set") {
    expect(statePath.plan.ast.path).toBe("x");
  }

  const computedStatePath = parseAction("set(state['x-y'], 2)");
  expect(computedStatePath.ok).toBe(true);
  if (computedStatePath.plan?.ast.kind === "set") {
    expect(computedStatePath.plan.ast.path).toBe("x-y");
  }

  const seq = parseAction("seq(set('a', 1), inc('a'), toggle('b'))");
  expect(seq.ok).toBe(true);
  expect(seq.plan?.ast.kind).toBe("seq");
  if (seq.plan?.ast.kind === "seq") {
    expect(seq.plan.ast.actions).toHaveLength(3);
  }

  const call = parseAction("call('weather', { city: 'Seattle' }, 'result')");
  expect(call.ok).toBe(true);
  if (call.plan?.ast.kind === "call") {
    expect(call.plan.ast.toolId).toBe("weather");
    expect(call.plan.ast.intoKey).toBe("result");
  }

  const callShort = parseAction("call('tool', 'intoKey')");
  expect(callShort.ok).toBe(true);
  if (callShort.plan?.ast.kind === "call") {
    expect(callShort.plan.ast.toolId).toBe("tool");
    expect(callShort.plan.ast.intoKey).toBe("intoKey");
    expect(callShort.plan.ast.args).toBeUndefined();
  }

  const emit = parseAction("emit('saved', { ok: true })");
  expect(emit.ok).toBe(true);
  expect(emit.plan?.ast.kind).toBe("emit");

  const logic = parseAction("resetGame()");
  expect(logic.ok).toBe(true);
  expect(logic.plan?.ast.kind).toBe("function");

  const invalid = [
    "",
    "set('a')",
    "set('a', 1); set('b', 2)",
    "set('bad key', 1)",
    "set('__proto__', 1)",
    "set('a', state.x = 1)",
    "eval('1')",
    "() => ",
    "(state) => set('x', 1)",
    "($foo) => set('x', $foo)",
    "(v, v) => set('x', v)",
    "set('a', 1, 2)",
    "call()",
    "call('', {})",
    "emit('')",
    "seq()",
    "state.x = 1",
    "unknownFn(1, 2, 3) => set('x', 1)",
  ];
  for (const source of invalid) {
    const result = parseAction(source);
    expect(result.ok).toBe(false);
    expect(result.plan).toBeUndefined();
    expect(result.diagnostics[0].code).toBe(W_INVALID_ACTION);
  }

  const overLong = parseAction("set('a', " + "1".repeat(9000) + ")");
  expect(overLong.ok).toBe(false);
  expect(overLong.diagnostics[0].code).toBe(W_INVALID_ACTION);

  // Action plans are cached with the same 512-entry bound.
  clearActionCache();
  for (let i = 0; i < 520; i++) {
    expect(parseAction(`set('k${i}', ${i})`).ok).toBe(true);
  }
  expect(parseAction("set('after', 1)").ok).toBe(true);
  clearActionCache();
});

test("action executor runs set/toggle/inc/reset/seq in order", async () => {
  const { api, values } = makeMemoryState({
    count: 1,
    flag: false,
    label: "x",
    day: 10,
  });
  const result = await executeActionSource(
    "seq(set('label', 'start'), inc('count', 2), toggle('flag'), set('day', state.day + 5), reset('label'))",
    {
      state: api,
      initialValues: { label: "initial" },
      data: undefined,
      answer: { done: false },
    },
  );
  expect(result.status).toBe("ok");
  expect(result.diagnostics).toHaveLength(0);
  expect(values.get("count")).toBe(3);
  expect(values.get("flag")).toBe(true);
  expect(values.get("day")).toBe(15);
  // reset uses the state API's reset hook (initial value "x").
  expect(values.get("label")).toBe("x");

  // Plain record state, toggle truthiness, inc default, reset via initialValues.
  const record: Record<string, unknown> = { count: 4, label: "hello" };
  const recordResult = await executeActionSource(
    "seq(inc('count'), toggle('label'), reset('count'), set('out', $value))",
    {
      state: record,
      value: "from-event",
      initialValues: { count: 1 },
    },
  );
  expect(recordResult.status).toBe("ok");
  expect(record.count).toBe(1);
  expect(record.label).toBe(false);
  expect(record.out).toBe("from-event");

  // Arrow parameter alias and $value/$event.
  const arrowPlan = parseAction("(v) => set('day', v + $event.step)");
  expect(arrowPlan.ok).toBe(true);
  if (arrowPlan.plan !== undefined) {
    const state: Record<string, unknown> = {};
    const arrowResult = await executeAction(arrowPlan.plan, {
      state,
      value: 100,
      event: { step: 2 },
    });
    expect(arrowResult.status).toBe("ok");
    expect(state.day).toBe(102);
  }

  // Action arguments can read state/data/props/answer and call pure functions.
  const scopeState: Record<string, unknown> = { a: 2 };
  const scopeResult = await executeActionSource(
    "set('out', round(state.a + data.n + props.k, 1))",
    {
      state: scopeState,
      data: { n: 3 },
      props: { k: 4 },
      answer: { done: false },
    },
  );
  expect(scopeResult.status).toBe("ok");
  expect(scopeState.out).toBe(9);

  // Invalid state paths are rejected at parse time; invalid inc targets fail softly.
  const badInc = await executeActionSource("inc('count', 2)", {
    state: { count: "nope" },
  });
  expect(badInc.status).toBe("failed");
  expect(badInc.diagnostics[0].code).toBe(W_ACTION_FAILED);
});

test("call action awaits tools, writes intoKey, and failures only record diagnostics", async () => {
  const calls: Array<{ args: Record<string, unknown>; hasSignal: boolean }> = [];
  const { api, values } = makeMemoryState({});
  const runtime = {
    state: api,
    tools: {
      double: async (args: Record<string, unknown>, options: { signal?: AbortSignal }) => {
        calls.push({ args, hasSignal: "signal" in options });
        return (args.n as number) * 2;
      },
      fail: async () => {
        throw new Error("network down");
      },
      failSync: () => {
        throw new Error("sync failure");
      },
    },
  };
  const result = await executeActionSource(
    "call('double', { n: 21 }, 'result')",
    runtime,
  );
  expect(result.status).toBe("ok");
  expect(values.get("result")).toBe(42);
  expect(calls).toHaveLength(1);
  expect(calls[0].args).toEqual({ n: 21 });
  expect(calls[0].hasSignal).toBe(true);

  const seqResult = await executeActionSource(
    "seq(call('double', { n: 5 }, 'x'), set('y', state.x + 1))",
    runtime,
  );
  expect(seqResult.status).toBe("ok");
  expect(values.get("x")).toBe(10);
  expect(values.get("y")).toBe(11);

  const failResult = await executeActionSource("call('fail', {}, 'out')", runtime);
  expect(failResult.status).toBe("failed");
  expect(failResult.diagnostics).toHaveLength(1);
  expect(failResult.diagnostics[0].code).toBe(W_ACTION_FAILED);
  expect(values.has("out")).toBe(false);

  const failSyncResult = await executeActionSource("call('failSync')", runtime);
  expect(failSyncResult.status).toBe("failed");
  expect(failSyncResult.diagnostics[0].code).toBe(W_ACTION_FAILED);

  const missingTool = await executeActionSource("call('missing', {}, 'missingOut')", runtime);
  expect(missingTool.status).toBe("failed");
  expect(missingTool.diagnostics[0].code).toBe(W_UNKNOWN_TOOL);
  expect(values.has("missingOut")).toBe(false);

  const badArgs = await executeActionSource("call('double', data, 'out')", {
    ...runtime,
    data: "not-an-object",
  });
  expect(badArgs.status).toBe("failed");
  expect(badArgs.diagnostics[0].code).toBe(W_ACTION_FAILED);

  // A failure inside seq records the diagnostic and continues the remaining actions.
  const continued = await executeActionSource(
    "seq(call('missing'), set('after', true))",
    runtime,
  );
  expect(continued.status).toBe("failed");
  expect(continued.diagnostics[0].code).toBe(W_UNKNOWN_TOOL);
  expect(values.get("after")).toBe(true);

  // Diagnostics also reach the external collector for both tool lookup and execution failures.
  const collector = createDiagnosticCollector();
  await executeActionSource("call('missing')", { ...runtime, diagnostics: collector });
  expect(collector.hasCode(W_UNKNOWN_TOOL)).toBe(true);
  await executeActionSource("call('fail')", { ...runtime, diagnostics: collector });
  expect(collector.hasCode(W_ACTION_FAILED)).toBe(true);
});

test("emit action reaches host callback and catches callback failures", async () => {
  const events: Array<{ name: string; payload?: unknown; key?: string }> = [];
  const state: Record<string, unknown> = { id: 7 };
  const result = await executeActionSource("emit('saved', { id: state.id })", {
    state,
    key: "n1",
    onEvent: (event) => {
      events.push(event);
    },
  });
  expect(result.status).toBe("ok");
  expect(events).toHaveLength(1);
  expect(events[0]).toEqual({ name: "saved", payload: { id: 7 }, key: "n1" });
  expect(state.id).toBe(7);

  const syncFail = await executeActionSource("emit('saved')", {
    state,
    onEvent: () => {
      throw new Error("host exploded");
    },
  });
  expect(syncFail.status).toBe("failed");
  expect(syncFail.diagnostics[0].code).toBe(W_ACTION_FAILED);

  const asyncFail = await executeActionSource("emit('saved')", {
    state,
    onEvent: async () => {
      throw new Error("host async failure");
    },
  });
  expect(asyncFail.status).toBe("failed");
  expect(asyncFail.diagnostics[0].code).toBe(W_ACTION_FAILED);

  const noHandler = await executeActionSource("emit('saved', 1)", { state });
  expect(noHandler.status).toBe("ok");
});

test("logic function actions and read-only action rejection", async () => {
  const state: Record<string, unknown> = { count: 1 };
  const functions = {
    resetGame: async (
      args: readonly unknown[],
      context: {
        setState(key: string, value: unknown): void;
        getState(key: string): unknown;
      },
    ) => {
      context.setState("count", Number(args[0] ?? 0));
      return context.getState("count");
    },
    throws: () => {
      throw new Error("logic failed");
    },
  };
  const result = await executeActionSource("resetGame(9)", { state, functions });
  expect(result.status).toBe("ok");
  expect(state.count).toBe(9);

  const unknown = await executeActionSource("missingAction()", { state, functions });
  expect(unknown.status).toBe("failed");
  expect(unknown.diagnostics[0].code).toBe(W_UNKNOWN_ACTION);

  const thrown = await executeActionSource("throws()", { state, functions });
  expect(thrown.status).toBe("failed");
  expect(thrown.diagnostics[0].code).toBe(W_ACTION_FAILED);

  // A logic function called inside an expression argument runs read-only.
  const writeAttempt = await executeActionSource("set('out', writer())", {
    state,
    functions: {
      writer: (_args: readonly unknown[], context: { setState(k: string, v: unknown): void }) => {
        context.setState("count", 100);
        return 1;
      },
    },
  });
  expect(writeAttempt.status).toBe("failed");
  expect(writeAttempt.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  expect(state.count).toBe(9);
  expect(Object.prototype.hasOwnProperty.call(state, "out")).toBe(false);

  // Read-only mode rejects actions outright.
  const readOnlyState: Record<string, unknown> = { count: 1 };
  for (const source of [
    "set('count', 2)",
    "toggle('count')",
    "inc('count')",
    "reset('count')",
    "emit('evt')",
    "call('tool')",
  ]) {
    const rejected = await executeActionSource(source, {
      state: readOnlyState,
      readOnly: true,
      tools: { tool: () => 1 },
    });
    expect(rejected.status).toBe("failed");
    expect(rejected.diagnostics[0].code).toBe(W_LOGIC_WRITE_IN_EXPR);
  }
  expect(readOnlyState.count).toBe(1);

  // ActionExecutor is reusable across events.
  const executor = new ActionExecutor({ state: readOnlyState });
  const execResult = await executor.executeSource("set('count', 42)");
  expect(execResult.status).toBe("ok");
  expect(readOnlyState.count).toBe(42);
});

test("bind sugar builds value/onChange plans and initializes only once", async () => {
  const bind = buildBindPlan("day", 172);
  expect(bind.ok).toBe(true);
  expect(bind.plan?.path).toBe("day");
  expect(bind.plan?.initial).toBe(172);

  const scope = makeScope({ state: { day: 200 } });
  if (bind.plan !== undefined) {
    expect(evaluateExpression(bind.plan.value, scope)).toBe(200);
    const { api, values } = makeMemoryState({});
    const initialized = initializeBoundCell(api, bind.plan.path, bind.plan.initial);
    expect(initialized).toBe(true);
    expect(values.get("day")).toBe(172);
    // Existing cell is never overridden.
    expect(initializeBoundCell(api, bind.plan.path, 999)).toBe(false);
    expect(values.get("day")).toBe(172);

    const changed = await executeAction(bind.plan.onChange, {
      state: api,
      value: 365,
    });
    expect(changed.status).toBe("ok");
    expect(values.get("day")).toBe(365);
  }

  const directBind = buildBindAction("open");
  expect(directBind.ok).toBe(true);
  expect(directBind.plan?.ast.kind).toBe("set");

  const invalid = buildBindPlan("bad key");
  expect(invalid.ok).toBe(false);
  expect(invalid.diagnostics[0].code).toBe(W_INVALID_ACTION);
  expect(buildBindAction("__proto__").ok).toBe(false);

  const record: Record<string, unknown> = { day: undefined };
  expect(initializeBoundCell(record, "day", 10)).toBe(false);
  const fresh: Record<string, unknown> = {};
  expect(initializeBoundCell(fresh, "day", 10)).toBe(true);
  expect(fresh.day).toBe(10);
});

test("action expression evaluation failures do not mutate state or invoke effects", async () => {
  const state: Record<string, unknown> = {};
  const result = await executeActionSource("set('x', 1 / 0)", { state });
  expect(result.status).toBe("failed");
  expect(result.diagnostics[0].code).toBe(W_EXPR_EVAL);
  expect(Object.prototype.hasOwnProperty.call(state, "x")).toBe(false);

  const unknownVar = await executeActionSource("set('u', unknownVar)", { state });
  expect(unknownVar.status).toBe("failed");
  expect(unknownVar.diagnostics[0].code).toBe(W_EXPR_EVAL);
  expect(Object.prototype.hasOwnProperty.call(state, "u")).toBe(false);

  const overBudget = await executeActionSource("set('y', 1 + 2 + 3)", {
    state,
    budget: { maxSteps: 1 },
  });
  expect(overBudget.status).toBe("failed");
  expect(overBudget.diagnostics[0].code).toBe(E_EXPR_BUDGET);
  expect(Object.prototype.hasOwnProperty.call(state, "y")).toBe(false);

  // seq continues after a failed set, but the failed set never writes.
  const seqResult = await executeActionSource(
    "seq(set('bad', unknownVar), set('good', 1))",
    { state },
  );
  expect(seqResult.status).toBe("failed");
  expect(Object.prototype.hasOwnProperty.call(state, "bad")).toBe(false);
  expect(state.good).toBe(1);

  // emit payload failures skip the host callback.
  let emitted = 0;
  const emitResult = await executeActionSource("emit('evt', unknownVar)", {
    state,
    onEvent: () => {
      emitted += 1;
    },
  });
  expect(emitResult.status).toBe("failed");
  expect(emitted).toBe(0);
  expect(emitResult.diagnostics[0].code).toBe(W_EXPR_EVAL);

  // Logic function args fail before the function is invoked.
  let called = 0;
  const fnResult = await executeActionSource("logicFn(unknownVar)", {
    state,
    functions: {
      logicFn: () => {
        called += 1;
      },
    },
  });
  expect(fnResult.status).toBe("failed");
  expect(called).toBe(0);
  expect(fnResult.diagnostics[0].code).toBe(W_EXPR_EVAL);

  // call args fail before the tool is invoked or intoKey is written.
  let toolCalled = 0;
  const callResult = await executeActionSource("call('tool', unknownVar, 'out')", {
    state,
    tools: {
      tool: () => {
        toolCalled += 1;
        return 1;
      },
    },
  });
  expect(callResult.status).toBe("failed");
  expect(toolCalled).toBe(0);
  expect(Object.prototype.hasOwnProperty.call(state, "out")).toBe(false);
  expect(callResult.diagnostics[0].code).toBe(W_EXPR_EVAL);
});

test("builtins enforce output length and step budgets on string/object work", () => {
  const small = evaluateSource("[len(data.a), len(data.s), len(data.o), upper(data.s), lower(data.s), num(' 12.5 ')]", makeScope({
    data: { a: [1, 2, 3], s: "AbC", o: { a: 1, b: 2 } },
  }));
  expect(small.ok).toBe(true);
  expect(small.value).toEqual([3, 3, 2, "ABC", "abc", 12.5]);

  const longStr = evaluateSource("upper(data.s)", makeScope({ data: { s: "x".repeat(5000) } }));
  expect(longStr.ok).toBe(false);
  expect(longStr.value).toBeUndefined();

  const lowerLong = evaluateSource("lower(data.s)", makeScope({ data: { s: "X".repeat(5000) } }));
  expect(lowerLong.ok).toBe(false);

  const numLong = evaluateSource("num(data.s)", makeScope({ data: { s: "9".repeat(5000) } }));
  expect(numLong.ok).toBe(false);

  const bigObj: Record<string, number> = {};
  for (let i = 0; i < 20000; i++) bigObj["p" + i] = i;
  const lenBudget = evaluateSource("len(data.o)", makeScope({ data: { o: bigObj } }), { maxSteps: 100 });
  expect(lenBudget.ok).toBe(false);
  expect(lenBudget.diagnostics.some((d) => d.code === E_EXPR_BUDGET)).toBe(true);
});

test("array string conversions never invoke element getters or inherited prototype indices", () => {
  let reads = 0;
  const arr: unknown[] = ["real"];
  Object.defineProperty(arr, 0, {
    get() {
      reads += 1;
      return "99SECRET";
    },
    enumerable: true,
  });
  for (const source of [
    "str(data.arr)",
    "join(data.arr, ',')",
    "data.arr + ''",
    "'prefix:' + data.arr",
    "str(data.wrap)",
  ]) {
    reads = 0;
    const scope = makeScope({ data: { arr, wrap: { inner: arr } } });
    const result = evaluateSource(source, scope);
    expect(reads).toBe(0);
    expect(result.ok).toBe(false); // accessor read reports W_EXPR_EVAL and degrades
    expect(JSON.stringify(result.value ?? null)).not.toContain("99SECRET");
    expect(result.diagnostics.some((d) => d.code === W_EXPR_EVAL)).toBe(true);
  }

  // Inherited numeric index on subclass prototype is never read for sparse holes.
  class SparseProtoArray extends Array<unknown> {}
  const proto = SparseProtoArray.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, "0", { value: "INHERITED_LEAK", configurable: true });
  try {
    const sparse = new SparseProtoArray(2);
    for (const source of ["str(data.s)", "join(data.s, '|')", "data.s + ''"]) {
      const result = evaluateSource(source, makeScope({ data: { s: sparse } }));
      expect(JSON.stringify(result.value ?? null)).not.toContain("INHERITED_LEAK");
    }
  } finally {
    delete proto["0"];
  }

  // Ordinary data arrays keep exact previous formatting.
  const normal = evaluateSource("[str(data.a), join(data.a, '-'), data.a + '']", makeScope({ data: { a: [1, "x", null] } }));
  expect(normal.ok).toBe(true);
  expect(normal.value).toEqual(["1,x,", "1-x-", "1,x,"]);
});

test("hardened nsh test VM blocks ambient dynamic code", () => {
  expect(() => (0, eval)("1 + 1")).toThrow();
  expect(() => Function("return 1")()).toThrow();
});
