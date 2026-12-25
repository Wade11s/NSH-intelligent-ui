import { expect, test } from "nsh/test";
import {
  ComponentRegistry,
  ComponentSpecError,
  createDiagnostic,
  createDiagnosticCollector,
  createIdTracker,
  createRegistry,
  defineComponentSpec,
  DIAGNOSTIC_CODES,
  DiagnosticCollector,
  E_CANVAS_BUDGET,
  E_EXPR_BUDGET,
  E_LOGIC_BUDGET,
  E_LOGIC_PARSE,
  getComponentDefaults,
  getPropDefault,
  isJsonValue,
  isReservedComponentName,
  isValidEventName,
  isValidNodeId,
  matchesPropType,
  MAX_DIAGNOSTICS,
  registerComponent,
  severityForCode,
  validateComponent,
  validateComponentName,
  validateComponentSpec,
  validateProps,
  W_CANVAS_INVALID,
  W_DIAGNOSTIC_LIMIT,
  W_DUPLICATE_ID,
  W_LOGIC_WRITE_IN_EXPR,
  W_PROP_REQUIRED,
  W_PROP_TYPE,
  W_RESERVED_NAME,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
  type ComponentSpec,
  type PropSpec,
} from "nsh-intelligent-ui";

const cardSpec = defineComponentSpec({
  name: "Card",
  summary: "Container card with a title",
  props: {
    title: { type: "string", description: "Card heading" },
    tone: {
      type: "enum",
      enum: ["default", "muted", "primary"],
      default: "default",
    },
  },
  children: "blocks",
});

const sliderSpec = defineComponentSpec({
  name: "Slider",
  summary: "Numeric slider",
  props: {
    label: { type: "string", required: true },
    min: { type: "number", default: 0 },
    max: { type: "number", default: 100 },
    bind: { type: "string" },
  },
  events: { onChange: {} },
  children: "none",
  binding: true,
});

const weatherSpec = defineComponentSpec({
  name: "Weather",
  summary: "Host-registered weather card",
  props: {
    city: { type: "string", required: true },
    units: { type: "enum", enum: ["c", "f"], default: "c" },
  },
});

test("diagnostic codes cover SPEC §3.8 and infer severity", () => {
  expect(DIAGNOSTIC_CODES).toHaveLength(30);
  expect(new Set(DIAGNOSTIC_CODES).size).toBe(30);
  expect(DIAGNOSTIC_CODES).toContain("E_TAG_UNCLOSED");
  expect(DIAGNOSTIC_CODES).toContain("E_FRAME_INVALID");
  expect(DIAGNOSTIC_CODES).toContain("W_CANVAS_INVALID");
  expect(DIAGNOSTIC_CODES).toContain("W_LOGIC_WRITE_IN_EXPR");
  expect(E_LOGIC_PARSE).toBe("E_LOGIC_PARSE");
  expect(E_LOGIC_BUDGET).toBe("E_LOGIC_BUDGET");
  expect(E_CANVAS_BUDGET).toBe("E_CANVAS_BUDGET");
  expect(E_EXPR_BUDGET).toBe("E_EXPR_BUDGET");
  expect(W_CANVAS_INVALID).toBe("W_CANVAS_INVALID");
  expect(W_LOGIC_WRITE_IN_EXPR).toBe("W_LOGIC_WRITE_IN_EXPR");
  expect(severityForCode("E_EXPR_PARSE")).toBe("error");
  expect(severityForCode("W_UNKNOWN_PROP")).toBe("warning");

  const diagnostic = createDiagnostic("W_UNKNOWN_PROP", "Unknown prop", {
    key: "n1",
    attr: "class",
  });
  expect(diagnostic).toEqual({
    code: "W_UNKNOWN_PROP",
    severity: "warning",
    message: "Unknown prop",
    key: "n1",
    attr: "class",
  });
});

test("diagnostic collector dedupes repeated diagnostics", () => {
  const collector = createDiagnosticCollector();
  expect(collector.maxDiagnostics).toBe(MAX_DIAGNOSTICS);

  const first = collector.add(
    createDiagnostic("W_EXPR_EVAL", "Expression failed", {
      key: "n1",
      attr: "value",
    }),
  );
  const duplicate = collector.add(
    createDiagnostic("W_EXPR_EVAL", "Expression failed", {
      key: "n1",
      attr: "value",
    }),
  );
  expect(first).toBe(true);
  expect(duplicate).toBe(false);
  expect(collector.size).toBe(1);
  expect(collector.list()).toHaveLength(1);

  // Same code but different key/attr is not a duplicate.
  expect(
    collector.report("W_EXPR_EVAL", "Expression failed", {
      key: "n2",
      attr: "value",
    }),
  ).toBe(true);
  expect(collector.size).toBe(2);
  expect(collector.hasCode("W_EXPR_EVAL")).toBe(true);
  expect(collector.suppressedCount).toBe(0);
});

test("diagnostic collector caps at max and merges into W_DIAGNOSTIC_LIMIT", () => {
  const collector = new DiagnosticCollector({ maxDiagnostics: 3 });
  collector.report("W_UNKNOWN_PROP", "prop a", { key: "n1", attr: "a" });
  collector.report("W_UNKNOWN_PROP", "prop b", { key: "n1", attr: "b" });
  collector.report("W_UNKNOWN_PROP", "prop c", { key: "n1", attr: "c" });
  expect(collector.size).toBe(3);
  expect(collector.limitReached).toBe(false);

  collector.report("W_UNKNOWN_PROP", "prop d", { key: "n1", attr: "d" });
  collector.report("W_UNKNOWN_PROP", "prop e", { key: "n1", attr: "e" });

  const list = collector.list();
  expect(list).toHaveLength(3);
  expect(list[0].message).toBe("prop a");
  expect(list[1].message).toBe("prop b");
  expect(list[2].code).toBe(W_DIAGNOSTIC_LIMIT);
  expect(list[2].severity).toBe("warning");
  expect(list[2].detail).toEqual({ limit: 3, suppressed: 3 });
  expect(collector.limitReached).toBe(true);
  expect(collector.suppressedCount).toBe(3);
});

test("default diagnostic cap is 100", () => {
  const collector = createDiagnosticCollector();
  for (let i = 0; i < 120; i++) {
    collector.report("W_UNKNOWN_PROP", `prop ${i}`, { key: "n1", attr: `p${i}` });
  }
  const list = collector.list();
  expect(list).toHaveLength(100);
  expect(list[98].message).toBe("prop 98");
  expect(list[99].code).toBe(W_DIAGNOSTIC_LIMIT);
  expect(collector.suppressedCount).toBe(21);
});

test("diagnostic collector stops growing bookkeeping after the cap", () => {
  const collector = new DiagnosticCollector({ maxDiagnostics: 5 });
  for (let i = 0; i < 5000; i++) {
    collector.report("W_UNKNOWN_PROP", `prop ${i}`, { attr: `p${i}` });
  }
  const list = collector.list();
  expect(list).toHaveLength(5);
  expect(list[3].message).toBe("prop 3");
  expect(list[4].code).toBe(W_DIAGNOSTIC_LIMIT);
  expect(collector.suppressedCount).toBe(4996);
  expect(collector.limitReached).toBe(true);

  collector.clear();
  expect(collector.size).toBe(0);
  expect(collector.suppressedCount).toBe(0);
  expect(collector.report("W_UNKNOWN_PROP", "again")).toBe(true);
});

test("component spec validation rejects malformed specs", () => {
  expect(validateComponentSpec(cardSpec)).toEqual([]);

  expect(() =>
    defineComponentSpec({
      name: "card",
      summary: "lowercase name",
      props: {},
    }),
  ).toThrow(ComponentSpecError);
  expect(() =>
    defineComponentSpec({
      name: "Card-Item",
      summary: "hyphenated name",
      props: {},
    }),
  ).toThrow(ComponentSpecError);
  expect(() =>
    defineComponentSpec({
      name: "IUINode",
      summary: "reserved prefix",
      props: {},
    }),
  ).toThrow(/reserved IUI prefix/);
  expect(() =>
    defineComponentSpec({
      name: "Broken",
      summary: "bad events",
      props: {},
      events: { press: {}, on: {}, onclick: {}, "on-click": {} },
    }),
  ).toThrow(/malformed event name/);
  expect(() =>
    defineComponentSpec({
      name: "BadEnum",
      summary: "enum without values",
      props: { tone: { type: "enum" } },
    }),
  ).toThrow(/non-empty string array/);
  expect(() =>
    defineComponentSpec({
      name: "BadProp",
      summary: "forbidden class prop",
      props: { class: { type: "string" } },
    }),
  ).toThrow(/forbidden/);

  expect(isReservedComponentName("IUIGroup")).toBe(true);
  expect(isReservedComponentName("Card")).toBe(false);
  expect(isValidEventName("onPress")).toBe(true);
  expect(isValidEventName("onChange")).toBe(true);
  expect(isValidEventName("onchange")).toBe(false);
  expect(isValidEventName("on")).toBe(false);
});

test("registry overrides implementation while keeping the spec", () => {
  const implA = () => "A";
  const implB = () => "B";
  const registry = createRegistry([{ spec: cardSpec, impl: implA }], {
    Card: implB,
  });

  expect(registry.has("Card")).toBe(true);
  expect(registry.getImpl("Card")).toBe(implB);
  expect(registry.getSpec("Card")).toBe(cardSpec);
  expect(registry.getSpec("Card")?.props.title.type).toBe("string");
  expect(registry.names()).toEqual(["Card"]);

  // Function-only overrides also work on record-shaped built-ins.
  const recordRegistry = createRegistry(
    { Card: cardSpec },
    { Card: () => "record override" },
  );
  expect(recordRegistry.getImpl("Card")).toBeDefined();
  expect(recordRegistry.getSpec("Card")).toBe(cardSpec);

  // Cannot change a built-in spec through overrides.
  expect(() =>
    createRegistry([cardSpec], {
      Card: { spec: weatherSpec, impl: implB },
    }),
  ).toThrow(/already exists/);
  // Cannot override an unknown component's implementation.
  expect(() =>
    createRegistry([cardSpec], { Missing: implB }),
  ).toThrow(/unknown component/);
});

test("registry adds spec + impl via registerComponent and overrides", () => {
  const weatherImpl = () => "weather";
  const registry = new ComponentRegistry();
  registerComponent(registry, { spec: cardSpec, impl: () => "card" });
  registerComponent(registry, { spec: weatherSpec, impl: weatherImpl });
  expect(registry.size).toBe(2);
  expect(registry.getImpl("Weather")).toBe(weatherImpl);
  expect(registry.getSpec("Weather")?.name).toBe("Weather");

  // Duplicate names are rejected.
  expect(() =>
    registry.registerComponent({ spec: cardSpec, impl: () => "again" }),
  ).toThrow(/already registered/);
  // Invalid specs are rejected.
  expect(() =>
    registry.registerComponent({
      spec: { name: "bad", summary: "invalid", props: {} },
      impl: () => "bad",
    }),
  ).toThrow(ComponentSpecError);

  // Overrides object can add a full component too.
  const added = createRegistry([cardSpec], {
    Weather: { spec: weatherSpec, impl: weatherImpl },
  });
  expect(added.getSpec("Weather")).toBe(weatherSpec);
  expect(added.getImpl("Weather")).toBe(weatherImpl);

  // Invalid specs in overrides are rejected.
  expect(() =>
    createRegistry(undefined, {
      Bad: {
        spec: { name: "Bad", summary: "x", props: {}, events: { click: {} } },
        impl: () => "bad",
      },
    }),
  ).toThrow(ComponentSpecError);
});

test("unknown component and reserved IUI prefix diagnostics", () => {
  const registry = createRegistry([cardSpec]);

  const unknown = validateComponent(registry, "Missing", { title: "x" });
  expect(unknown.known).toBe(false);
  expect(unknown.diagnostics).toHaveLength(1);
  expect(unknown.diagnostics[0].code).toBe(W_UNKNOWN_COMPONENT);

  const reserved = validateComponent(registry, "IUINode", {});
  expect(reserved.known).toBe(false);
  expect(reserved.reserved).toBe(true);
  expect(reserved.diagnostics).toHaveLength(1);
  expect(reserved.diagnostics[0].code).toBe(W_RESERVED_NAME);

  const nameDiagnostic = validateComponentName("IUIGroup");
  expect(nameDiagnostic?.code).toBe(W_RESERVED_NAME);
  expect(validateComponentName("Card")).toBeUndefined();
});

test("prop validation reports unknown, wrong type, and missing required", () => {
  const registry = createRegistry([cardSpec, sliderSpec]);

  const unknownProp = validateComponent(
    registry,
    "Card",
    { title: "Hello", class: "h-screen", style: "color:red" },
    { key: "n1" },
  );
  expect(unknownProp.known).toBe(true);
  expect(unknownProp.props.title).toBe("Hello");
  expect(unknownProp.props.tone).toBe("default");
  expect(unknownProp.props.class).toBeUndefined();
  expect(unknownProp.props.style).toBeUndefined();
  expect(unknownProp.unknownProps).toEqual(["class", "style"]);
  expect(unknownProp.diagnostics).toHaveLength(2);
  expect(unknownProp.diagnostics[0].code).toBe(W_UNKNOWN_PROP);
  expect(unknownProp.diagnostics[0].attr).toBe("class");
  expect(unknownProp.diagnostics[0].key).toBe("n1");

  const wrongType = validateComponent(
    registry,
    "Slider",
    { label: "Day", min: "one", max: 365, onChange: "set('day', 1)" },
    { key: "n2" },
  );
  expect(wrongType.diagnostics).toHaveLength(1);
  expect(wrongType.diagnostics[0].code).toBe(W_PROP_TYPE);
  expect(wrongType.diagnostics[0].attr).toBe("min");
  expect(wrongType.props.min).toBe(0);
  expect(wrongType.props.max).toBe(365);
  expect(wrongType.props.onChange).toBe("set('day', 1)");
  expect(wrongType.droppedProps).toEqual(["min"]);

  const wrongEnum = validateProps(cardSpec, { tone: "neon" });
  expect(wrongEnum.diagnostics).toHaveLength(1);
  expect(wrongEnum.diagnostics[0].code).toBe(W_PROP_TYPE);
  expect(wrongEnum.props.tone).toBe("default");

  const missing = validateComponent(registry, "Slider", { min: 1 }, { key: "n3" });
  expect(missing.missingRequired).toEqual(["label"]);
  expect(missing.diagnostics).toHaveLength(1);
  expect(missing.diagnostics[0].code).toBe(W_PROP_REQUIRED);
  expect(missing.diagnostics[0].attr).toBe("label");
  expect(missing.diagnostics[0].key).toBe("n3");

  const defaults = getComponentDefaults(cardSpec);
  expect(defaults).toEqual({ tone: "default" });
  const minProp: PropSpec = sliderSpec.props.min;
  expect(getPropDefault(minProp)).toBe(0);
});

test("inherited prototype keys are never treated as known props or events", () => {
  const registry = createRegistry([cardSpec, sliderSpec]);
  const supplied: Record<string, unknown> = {
    title: "Hello",
    constructor: "evil",
    toString: "evil",
    hasOwnProperty: "evil",
    valueOf: "evil",
    onClick: "set('x', 1)",
  };
  Object.defineProperty(supplied, "__proto__", {
    value: "evil",
    enumerable: true,
    configurable: true,
    writable: true,
  });

  const result = validateComponent(registry, "Card", supplied, { key: "n9" });
  expect(result.known).toBe(true);
  expect(result.props.title).toBe("Hello");
  expect(result.props.tone).toBe("default");
  expect(result.props.constructor).toBeUndefined();
  expect(result.props.toString).toBeUndefined();
  expect(result.props.hasOwnProperty).toBeUndefined();
  expect(result.props.onClick).toBeUndefined();
  expect(result.unknownProps).toContain("constructor");
  expect(result.unknownProps).toContain("toString");
  expect(result.unknownProps).toContain("hasOwnProperty");
  expect(result.unknownProps).toContain("__proto__");
  expect(result.unknownProps).toContain("onClick");
  expect(result.unknownProps).toHaveLength(6);
  expect(result.diagnostics).toHaveLength(6);
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.code).toBe(W_UNKNOWN_PROP);
  }

  // Events only count when they are own entries of spec.events.
  const allowedEvent = validateProps(sliderSpec, {
    label: "Day",
    onChange: "set('day', 1)",
    onUnknown: "set('day', 2)",
    constructor: "evil",
  });
  expect(allowedEvent.props.onChange).toBe("set('day', 1)");
  expect(allowedEvent.props.onUnknown).toBeUndefined();
  expect(allowedEvent.props.constructor).toBeUndefined();
  expect(allowedEvent.unknownProps).toEqual(["onUnknown", "constructor"]);
  expect(allowedEvent.diagnostics).toHaveLength(2);
  expect(allowedEvent.diagnostics[0].code).toBe(W_UNKNOWN_PROP);
});

test("JSON prop values accept only arrays and plain records", () => {
  const jsonProp: PropSpec = { type: "json" };

  expect(isJsonValue({ a: 1, b: [true, null, "x"] })).toBe(true);
  expect(isJsonValue([1, "two", { three: 3 }])).toBe(true);
  expect(matchesPropType(jsonProp, { ok: true })).toBe(true);

  const nullProto = Object.create(null);
  nullProto.a = 1;
  expect(isJsonValue(nullProto)).toBe(true);

  expect(isJsonValue(new Date())).toBe(false);
  expect(isJsonValue(new Map())).toBe(false);
  expect(isJsonValue(new Set())).toBe(false);
  expect(isJsonValue(/re/)).toBe(false);
  expect(matchesPropType(jsonProp, new Date())).toBe(false);
  expect(matchesPropType(jsonProp, new Map())).toBe(false);
  expect(matchesPropType(jsonProp, new Set())).toBe(false);

  // Nested non-plain values are rejected too.
  expect(isJsonValue({ when: new Date() })).toBe(false);
  expect(isJsonValue([new Map()])).toBe(false);
  expect(isJsonValue({ fn: () => 1 })).toBe(false);
  expect(isJsonValue({ n: Number.NaN })).toBe(false);

  // Cycles are rejected.
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  expect(isJsonValue(cyclic)).toBe(false);
});

test("duplicate ids keep the first and suffix later ones", () => {
  expect(isValidNodeId("chart-1")).toBe(true);
  expect(isValidNodeId("_a.b-c")).toBe(true);
  expect(isValidNodeId("1chart")).toBe(false);
  expect(isValidNodeId("")).toBe(false);

  const tracker = createIdTracker();
  const first = tracker.claim("chart");
  expect(first.key).toBe("chart");
  expect(first.valid).toBe(true);
  expect(first.generated).toBe(false);
  expect(first.duplicate).toBe(false);
  expect(first.diagnostic).toBeUndefined();

  const second = tracker.claim("chart");
  expect(second.key).toBe("chart-2");
  expect(second.valid).toBe(true);
  expect(second.duplicate).toBe(true);
  expect(second.diagnostic?.code).toBe(W_DUPLICATE_ID);
  expect(second.diagnostic?.attr).toBe("id");

  const third = tracker.claim("chart");
  expect(third.key).toBe("chart-3");
  expect(third.duplicate).toBe(true);

  expect(tracker.has("chart")).toBe(true);
  expect(tracker.has("chart-2")).toBe(true);
  expect(tracker.size).toBe(3);

  const longId = "a".repeat(64);
  expect(isValidNodeId(longId)).toBe(true);
  const longTracker = createIdTracker();
  longTracker.claim(longId);
  const longDuplicate = longTracker.claim(longId);
  expect(longDuplicate.duplicate).toBe(true);
  expect(longDuplicate.key.length).toBeLessThanOrEqual(64);
  expect(isValidNodeId(longDuplicate.key)).toBe(true);
});

test("invalid or missing ids fall back to generated keys without throwing", () => {
  const tracker = createIdTracker();
  const invalid = tracker.claim("bad id");
  expect(invalid.valid).toBe(false);
  expect(invalid.generated).toBe(true);
  expect(invalid.duplicate).toBe(false);
  expect(invalid.key).toBe("n1");
  expect(invalid.diagnostic).toBeUndefined();

  const missing = tracker.claim();
  expect(missing.valid).toBe(false);
  expect(missing.generated).toBe(true);
  expect(missing.key).toBe("n2");

  const numeric = tracker.claim(42);
  expect(numeric.valid).toBe(false);
  expect(numeric.generated).toBe(true);
  expect(numeric.key).toBe("n3");

  // Generated keys skip ids already taken explicitly.
  const explicit = tracker.claim("n4");
  expect(explicit.valid).toBe(true);
  expect(explicit.key).toBe("n4");
  const after = tracker.claim("not-valid!");
  expect(after.generated).toBe(true);
  expect(after.key).toBe("n5");

  tracker.reset();
  const fresh = tracker.claim(undefined);
  expect(fresh.key).toBe("n1");
});

test("registry lists specs for prompt generation", () => {
  const registry = createRegistry([cardSpec, sliderSpec], {
    Weather: { spec: weatherSpec, impl: () => "weather" },
  });
  const names = registry.listSpecs().map((spec: ComponentSpec) => spec.name);
  expect(names).toEqual(["Card", "Slider", "Weather"]);
  expect(registry.listEntries()).toHaveLength(3);
  expect(registry.getEntry("Weather")?.spec.summary).toBe(
    "Host-registered weather card",
  );
});
