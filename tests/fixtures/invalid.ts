/**
 * Invalid / degraded fixtures: malformed tags, bad props, expression and
 * logic parse errors, budget errors and static purity/Canvas violations.
 */

import { CLEAN_EXPECT, type ScenarioFixture } from "./types";

const unclosedTag = [
  "# Before",
  "",
  '<Card title="Open">',
  "",
  "Body without closing tag.",
].join("\n");

const badPropType = [
  '<Slider bind="x" initial={2} min="abc" max={10} label="Broken min" />',
].join("\n");

const unknownComponent = [
  "<Mystery>Unknown component content</Mystery>",
  "",
  "After unknown component.",
].join("\n");

const badInlineExpr = "Value: {1 +}";

const badAttrExpr = '<Stat label="Bad attr" value={1 +} />';

const invalidChartJson = [
  "```chart",
  '{"type":"bar","title":"Broken","data":[1,2,',
  "```",
].join("\n");

const missingSliderProps = '<Slider bind="x" initial={1} label="No bounds" />';

const missingButtonPress = '<Button label="No action" />';

const duplicateId = [
  '<Stat id="dup" label="A" value={1} />',
  '<Stat id="dup" label="B" value={2} />',
].join("\n");

const reservedName = "<IUINode />";

const logicParse = [
  "Logic parse error below.",
  "",
  "```logic",
  "function broken( {",
  "  return 1;",
  "}",
  "```",
].join("\n");

const unclosedLogicFence = [
  "Unclosed logic fence below.",
  "",
  "```logic",
  "function x() {",
  "  return 1;",
  "}",
].join("\n");

const duplicateLogic = [
  "Duplicate logic functions below.",
  "",
  "```logic",
  "function f() { return 1; }",
  "```",
  "",
  "```logic",
  "function f() { return 2; }",
  "```",
].join("\n");

const forbiddenEval = [
  "Forbidden eval call below.",
  "",
  "```logic",
  "function f() { return eval('1'); }",
  "```",
].join("\n");

const stateWriteInExpr = [
  "```logic",
  "function bump() {",
  "  state.count = (state.count ? state.count : 0) + 1;",
  "  return state.count;",
  "}",
  "```",
  "",
  "Count: {bump()}",
].join("\n");

const canvasRawHex = [
  "```logic",
  "function draw() {",
  '  rect(0, 0, 10, 10, { fill: "#ff0000" });',
  "}",
  "```",
  "",
  '<Canvas draw="draw" label="Raw hex diagram" />',
].join("\n");

export const INVALID_FIXTURES: ScenarioFixture[] = [
  {
    id: "invalid-unclosed-tag",
    category: "invalid",
    title: "Unclosed component tag at end of input",
    markdown: unclosedTag,
    expect: {
      valid: false,
      codes: ["E_TAG_UNCLOSED"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Body without closing tag."],
      absentTextIncludes: ["<IUIGroup", "</IUIGroup>"],
      codes: ["E_TAG_UNCLOSED"],
    },
  },
  {
    id: "invalid-bad-prop-type",
    category: "invalid",
    title: "Slider min prop has wrong type",
    markdown: badPropType,
    expect: {
      valid: true,
      codes: ["W_PROP_TYPE", "W_PROP_REQUIRED"],
      minDiagnostics: 2,
      maxDiagnostics: 2,
    },
    runtime: {
      textIncludes: ['Component "Slider" needs "min"'],
      codes: ["W_PROP_TYPE", "W_PROP_REQUIRED"],
    },
  },
  {
    id: "invalid-unknown-component",
    category: "invalid",
    title: "Unknown component degrades to plain text",
    markdown: unknownComponent,
    expect: {
      valid: true,
      codes: ["W_UNKNOWN_COMPONENT"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Unknown component content", "After unknown component."],
      codes: ["W_UNKNOWN_COMPONENT"],
    },
  },
  {
    id: "invalid-bad-inline-expr",
    category: "invalid",
    title: "Inline expression parse failure",
    markdown: badInlineExpr,
    expect: {
      valid: false,
      codes: ["E_EXPR_PARSE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Value: {1 +}"],
      codes: ["E_EXPR_PARSE"],
    },
  },
  {
    id: "invalid-bad-attr-expr",
    category: "invalid",
    title: "Attribute expression parse failure",
    markdown: badAttrExpr,
    expect: {
      valid: false,
      codes: ["E_EXPR_PARSE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Bad attr", "Loading…"],
      codes: ["E_EXPR_PARSE"],
    },
  },
  {
    id: "invalid-chart-json",
    category: "invalid",
    title: "Invalid chart fenced JSON falls back to raw text",
    markdown: invalidChartJson,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ['{"type":"bar"', "Broken"],
      codes: [],
    },
  },
  {
    id: "invalid-missing-slider-props",
    category: "invalid",
    title: "Slider missing required min and max",
    markdown: missingSliderProps,
    expect: {
      valid: true,
      codes: ["W_PROP_REQUIRED"],
      minDiagnostics: 2,
      maxDiagnostics: 2,
    },
    runtime: {
      textIncludes: ['Component "Slider" needs "min"'],
      codes: ["W_PROP_REQUIRED"],
    },
  },
  {
    id: "invalid-missing-button-press",
    category: "invalid",
    title: "Button missing required onPress action",
    markdown: missingButtonPress,
    expect: {
      valid: true,
      codes: ["W_PROP_REQUIRED"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ['Component "Button" needs "onPress"'],
      codes: ["W_PROP_REQUIRED"],
    },
  },
  {
    id: "invalid-duplicate-id",
    category: "invalid",
    title: "Duplicate explicit node id is suffixed",
    markdown: duplicateId,
    expect: {
      valid: true,
      codes: ["W_DUPLICATE_ID"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["A", "B", "1", "2"],
      codes: ["W_DUPLICATE_ID"],
    },
  },
  {
    id: "invalid-reserved-name",
    category: "invalid",
    title: "Reserved IUI component prefix",
    markdown: reservedName,
    expect: {
      valid: true,
      codes: ["W_RESERVED_NAME"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      codes: ["W_RESERVED_NAME", "W_UNKNOWN_COMPONENT"],
    },
  },
  {
    id: "invalid-logic-parse",
    category: "invalid",
    title: "Logic block syntax error",
    markdown: logicParse,
    expect: {
      valid: false,
      codes: ["E_LOGIC_PARSE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Logic parse error below."],
      codes: ["E_LOGIC_PARSE"],
    },
  },
  {
    id: "invalid-unclosed-logic-fence",
    category: "invalid",
    title: "Unclosed logic fence at end of input",
    markdown: unclosedLogicFence,
    expect: {
      valid: false,
      codes: ["E_LOGIC_PARSE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Unclosed logic fence below."],
      codes: ["E_LOGIC_PARSE"],
    },
  },
  {
    id: "invalid-duplicate-logic",
    category: "invalid",
    title: "Duplicate logic function across two fences",
    markdown: duplicateLogic,
    expect: {
      valid: true,
      codes: ["W_DUPLICATE_LOGIC"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Duplicate logic functions below."],
      codes: ["W_DUPLICATE_LOGIC"],
    },
  },
  {
    id: "invalid-logic-forbidden-eval",
    category: "invalid",
    title: "Logic calling eval is rejected at parse time",
    markdown: forbiddenEval,
    expect: {
      valid: false,
      codes: ["E_LOGIC_PARSE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Forbidden eval call below."],
      codes: ["E_LOGIC_PARSE"],
    },
  },
  {
    id: "invalid-logic-state-write-in-expr",
    category: "invalid",
    title: "Impure logic function called from inline expression",
    markdown: stateWriteInExpr,
    expect: {
      valid: true,
      codes: ["W_LOGIC_WRITE_IN_EXPR"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Count:"],
      codes: ["W_LOGIC_WRITE_IN_EXPR"],
    },
  },
  {
    id: "invalid-canvas-raw-hex",
    category: "invalid",
    title: "Canvas draw function uses raw hex color",
    markdown: canvasRawHex,
    expect: {
      valid: true,
      codes: ["W_CANVAS_INVALID"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Raw hex diagram"],
      codes: ["W_CANVAS_INVALID"],
    },
  },
];
