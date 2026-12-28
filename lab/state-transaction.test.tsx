import { expect, test } from "nsh/test";
import {
  createAnswerStore,
  createLogicActionFunctions,
  executeActionSource,
  initializeBoundCell,
  LogicRuntime,
  W_ACTION_FAILED,
  type LogicStateApi,
} from "nsh-intelligent-ui";

test("logic state write rejected by store maxStateKeys fails transaction without partial commit or effects", async () => {
  const store = createAnswerStore({ maxStateKeys: 1 });
  store.set("existing", 1);
  const lr = new LogicRuntime();
  lr.registerBlock(`
    function f() { state.brandNew = 42; return state.brandNew; }
    function g() {
      state.existing = 99;
      emit("afterCommit", 1);
      state.tooMany = 7;
      return 5;
    }
  `);

  const single = lr.invokeSync("f", [], { mode: "action", state: store.stateApi });
  expect(single.ok).toBe(false);
  expect(single.committed).toBe(false);
  expect(store.has("brandNew")).toBe(false);
  expect(Object.keys(store.state)).toEqual(["existing"]);
  expect(store.get("existing")).toBe(1);

  let emits = 0;
  let toolCalls = 0;
  const multi = await lr.invoke("g", [], {
    mode: "action",
    state: store.stateApi,
    onEvent: () => {
      emits += 1;
    },
    tools: {
      noopTool: () => {
        toolCalls += 1;
        return 1;
      },
    },
  });
  expect(multi.ok).toBe(false);
  expect(multi.committed).toBe(false);
  expect(store.get("existing")).toBe(1); // rolled back from 99 to 1
  expect(store.has("tooMany")).toBe(false);
  expect(Object.keys(store.state)).toEqual(["existing"]);
  expect(emits).toBe(0);
  expect(toolCalls).toBe(0);
});

test("multi-key logic rollback removes phantom cells and restores pre-existing undefined values", () => {
  const store = createAnswerStore({ maxStateKeys: 3 });
  store.set("u", undefined);
  store.set("a", 1);
  const lr = new LogicRuntime();
  // pending order: a -> 2 (ok), tmp -> 9 (3rd key ok, reaches max 3), overflow -> 5 (4th key rejected)
  lr.registerBlock("function g() { state.u = 77; state.a = 2; state.tmp = 9; state.overflow = 5; }");
  const r = lr.invokeSync("g", [], { mode: "action", state: store.stateApi });
  expect(r.ok).toBe(false);
  expect(r.committed).toBe(false);
  expect(store.get("a")).toBe(1);
  expect(store.has("tmp")).toBe(false); // removed, not left with undefined cell
  expect(store.has("overflow")).toBe(false);
  expect(store.has("u")).toBe(true);
  expect(store.get("u")).toBeUndefined();
  expect(Object.keys(store.state).sort()).toEqual(["a", "u"]);
  // Freed budget slots are usable again after rollback.
  expect(store.set("later", 123)).toBe(true);
  expect(store.set("later2", 456)).toBe(false);
  store.dispose();
});

test("IU-Action stateSet and initializeBoundCell report store write rejection instead of ok", async () => {
  const store = createAnswerStore({ maxStateKeys: 1 });
  store.set("full", 1);

  const res = await executeActionSource("set('otherNew', 7)", {
    state: store.stateApi,
  });
  expect(res.status).toBe("failed");
  expect(res.diagnostics.some((d) => d.code === W_ACTION_FAILED)).toBe(true);
  expect(store.has("otherNew")).toBe(false);

  expect(initializeBoundCell(store.stateApi, "boundNew", 9)).toBe(false);
  expect(store.has("boundNew")).toBe(false);

  // Existing-key update and normal initialization still succeed.
  const okRes = await executeActionSource("set('full', 2)", { state: store.stateApi });
  expect(okRes.status).toBe("ok");
  expect(store.get("full")).toBe(2);
  store.dispose();
});

test("IU-Action -> logic bridge rolls back via explicit setState path with exact key presence", async () => {
  const store = createAnswerStore({ maxStateKeys: 2 });
  store.set("existing", 1);
  store.set("u", undefined);
  const lr = new LogicRuntime();
  // maxStateKeys = 2: store already holds existing and u; adding brandNew is rejected.
  lr.registerBlock(`
    function f() { state.u = 55; state.existing = 99; state.brandNew = 42; return 1; }
    function changeUndefined() { state.u = 55; }
    function copyUndefined() { state.copied = state.missingKey; }
  `);
  const functions = createLogicActionFunctions(lr);

  const r1 = await executeActionSource("f()", { state: store.stateApi, functions });
  expect(r1.status).toBe("failed");
  expect(store.get("existing")).toBe(1);
  expect(store.has("brandNew")).toBe(false);
  expect(store.has("u")).toBe(true);
  expect(store.get("u")).toBeUndefined(); // pre-existing undefined value restored
  expect(Object.keys(store.state).sort()).toEqual(["existing", "u"]);

  // u already occupies a key so updating u to 55 must succeed normally (no phantom new key).
  const r2 = await executeActionSource("changeUndefined()", { state: store.stateApi, functions });
  expect(r2.status).toBe("ok");
  expect(store.get("u")).toBe(55);

  // Setting undefined value via logic must not be misclassified as rejected write by has().
  const map = new Map<string, unknown>();
  const mapApi: LogicStateApi = {
    get: (k) => map.get(k),
    set: (k, v) => { map.set(k, v); },
    has: (k) => map.has(k),
  };
  const r3 = lr.invokeSync("copyUndefined", [], { mode: "action", state: mapApi });
  expect(r3.ok).toBe(true);
  expect(map.has("copied")).toBe(true);

  // Explicit getState/setState with plain-record fallback (hasOwn genuine has) handles undefined copy.
  const plainRecord: Record<string, unknown> = {};
  const r4 = lr.invokeSync("copyUndefined", [], {
    mode: "action",
    getState: (k) => plainRecord[k],
    setState: (k, v) => { plainRecord[k] = v; },
    state: plainRecord,
  });
  expect(r4.ok).toBe(true);
  expect(Object.prototype.hasOwnProperty.call(plainRecord, "copied")).toBe(true);
  store.dispose();
});

test("void-returning custom state adapters are not treated as write failures", async () => {
  const backing: Record<string, unknown> = { start: 1 };
  const legacyApi: LogicStateApi = {
    get: (k) => backing[k],
    set: (k, v) => {
      backing[k] = v;
    }, // returns void (undefined)
  };
  const lr = new LogicRuntime();
  lr.registerBlock("function f() { state.start = 5; state.next = 6; }");
  const r = lr.invokeSync("f", [], { mode: "action", state: legacyApi });
  expect(r.ok).toBe(true);
  expect(r.committed).toBe(true);
  expect(backing).toEqual({ start: 5, next: 6 });

  // Throwing custom adapter still rolls back previous values via fallback.
  let calls = 0;
  const map = new Map<string, unknown>([["a", 1]]);
  const throwingAdapter: LogicStateApi = {
    get: (k) => map.get(k),
    set: (k, v) => {
      calls += 1;
      if (calls === 2) throw new Error("boom");
      map.set(k, v);
    },
  };
  const lr2 = new LogicRuntime();
  lr2.registerBlock("function g() { state.b = 2; state.c = 3; }");
  const r2 = lr2.invokeSync("g", [], { mode: "action", state: throwingAdapter });
  expect(r2.ok).toBe(false);
  expect(map.get("a")).toBe(1);
});
