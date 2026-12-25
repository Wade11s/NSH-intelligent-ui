/**
 * Edge-case fixtures: empty/oversized inputs, Unicode, literal code regions,
 * deep nesting, budget boundaries and disabled feature flags.
 */

import { CLEAN_EXPECT, type ScenarioFixture } from "./types";

const emptyAnswer = "";

const whitespaceAnswer = ["   ", "", "\t ", "", "  "].join("\n");

const oversizedAnswer = Array(12)
  .fill("This sentence makes the answer much longer than the limit.")
  .join(" ");

const maxNodesAnswer = [
  "<Text>First node</Text>",
  "",
  "<Text>Second node</Text>",
  "",
  "<Text>Third node</Text>",
].join("\n");

const unicodeCjk = [
  "这是一段中文说明：全角标签 ＜Card＞ 只是文字，不会变成组件。",
  "",
  "标点符号：、。！？「」；emoji 🎉。",
].join("\n");

const multipleCodeBlocks = [
  "Here are three code samples:",
  "",
  "```js",
  "const el = <FakeTag />;",
  "```",
  "",
  "```ts",
  "const x: FakeTag = <FakeTag />;",
  "```",
  "",
  "```python",
  'html = "<FakeTag />"',
  "```",
].join("\n");

const deepNesting = [
  '<Box direction="column" gap="sm" pad="sm">',
  '  <Card title="Level 1">',
  '    <Box direction="column" gap="sm" pad="sm">',
  "      <Row columns={2} gap={8}>",
  '        <Box direction="column" gap="xs" pad="sm" surface="muted">',
  "          <Text>Deep text</Text>",
  '          <Stat label="Deep stat" value={42} />',
  "        </Box>",
  '        <Box direction="column" gap="xs" pad="sm" surface="muted">',
  "          <Text>Second column</Text>",
  "        </Box>",
  "      </Row>",
  "    </Box>",
  "  </Card>",
  "</Box>",
].join("\n");

const manyAttributes = [
  '<Slider bind="level" initial={4} min={0} max={10} step={2} label="Level" format="number" disabled={false} />',
  "",
  '<Input bind="note" initial="" label="Note" placeholder="Type here" multiline keyboardType="default" />',
  "",
  '<Select bind="mode" initial="a" label="Mode" placeholder="Pick one" options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]} />',
].join("\n");

const canvasUnknownDraw = '<Canvas draw="notDefined" label="Undefined draw" />';

const emptyLogicBlock = [
  "Comment-only logic block:",
  "",
  "```logic",
  "// no functions here",
  "```",
].join("\n");

const inlineDisabled = "Value: {1 +}";

const logicDisabled = [
  "Logic is disabled for this answer.",
  "",
  "```logic",
  "function broken( {",
  "  return 1;",
  "}",
  "```",
].join("\n");

export const EDGE_FIXTURES: ScenarioFixture[] = [
  {
    id: "edge-empty",
    category: "edge",
    title: "Empty answer string",
    markdown: emptyAnswer,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      codes: [],
    },
  },
  {
    id: "edge-whitespace",
    category: "edge",
    title: "Whitespace-only answer",
    markdown: whitespaceAnswer,
    expect: { ...CLEAN_EXPECT },
  },
  {
    id: "edge-oversized",
    category: "edge",
    title: "Oversized answer rejected by maxAnswerChars",
    markdown: oversizedAnswer,
    options: { maxAnswerChars: 150 },
    expect: {
      valid: false,
      codes: ["E_ANSWER_TOO_LARGE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
  },
  {
    id: "edge-max-nodes",
    category: "edge",
    title: "Node budget overflow rejected by maxNodes",
    markdown: maxNodesAnswer,
    options: { maxNodes: 2 },
    expect: {
      valid: false,
      codes: ["E_ANSWER_TOO_LARGE"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
  },
  {
    id: "edge-unicode-cjk",
    category: "edge",
    title: "Unicode, CJK punctuation and full-width angle brackets",
    markdown: unicodeCjk,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["全角标签", "emoji 🎉"],
      codes: [],
    },
  },
  {
    id: "edge-multiple-code-blocks",
    category: "edge",
    title: "Multiple fenced code blocks containing fake tags",
    markdown: multipleCodeBlocks,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Here are three code samples:"],
      codes: [],
    },
  },
  {
    id: "edge-deep-nesting",
    category: "edge",
    title: "Deep nested containers with primitives and Stat",
    markdown: deepNesting,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Deep text", "Deep stat", "42"],
      codes: [],
    },
  },
  {
    id: "edge-many-attributes",
    category: "edge",
    title: "Many valid attributes on input controls",
    markdown: manyAttributes,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Level", "Note", "Mode"],
      codes: [],
    },
  },
  {
    id: "edge-canvas-unknown-draw",
    category: "edge",
    title: "Canvas draw function not defined",
    markdown: canvasUnknownDraw,
    expect: {
      valid: true,
      codes: ["W_CANVAS_INVALID"],
      minDiagnostics: 1,
      maxDiagnostics: 1,
    },
    runtime: {
      textIncludes: ["Undefined draw"],
      codes: ["W_CANVAS_INVALID"],
    },
  },
  {
    id: "edge-empty-logic-block",
    category: "edge",
    title: "Comment-only logic block",
    markdown: emptyLogicBlock,
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Comment-only logic block:"],
      codes: [],
    },
  },
  {
    id: "edge-inline-disabled",
    category: "edge",
    title: "Inline expressions disabled leaves braces literal",
    markdown: inlineDisabled,
    options: { allowInlineExpressions: false },
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Value: {1 +}"],
      codes: [],
    },
  },
  {
    id: "edge-logic-disabled",
    category: "edge",
    title: "Logic disabled skips logic compilation",
    markdown: logicDisabled,
    options: { allowLogic: false },
    expect: { ...CLEAN_EXPECT },
    runtime: {
      textIncludes: ["Logic is disabled for this answer."],
      codes: [],
    },
  },
];
