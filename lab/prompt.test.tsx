import { expect, test } from "nsh/test";
import {
  BUILTIN_COMPONENT_NAMES,
  BUILTIN_EXAMPLES,
  PROMPT_VERSION,
  builtinSpecs,
  buildSystemPrompt,
  checkAnswer,
  runCheckCli,
  validateComponentSpec,
  type ComponentSpec,
  type Diagnostic,
} from "nsh-intelligent-ui/prompt";
import {
  builtinSpecs as rootBuiltinSpecs,
  checkAnswer as rootCheckAnswer,
  CANVAS_COLOR_TOKENS,
  isValidCanvasColorValue,
  isValidCanvasRadius,
  isValidCanvasStrokeWidth,
} from "nsh-intelligent-ui";

function hasCode(diagnostics: readonly Diagnostic[], code: string): boolean {
  return diagnostics.some((diagnostic) => diagnostic.code === code);
}

function errorCount(diagnostics: readonly Diagnostic[]): number {
  return diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
}

const DRAW_BARS_LOGIC = `\`\`\`logic
function drawBars(w, h) {
  clear("background");
  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });
  rect(12, h - 40, 24, 40, { fill: "chart-1", radius: 4 });
}
\`\`\``;

test("builtinSpecs covers every SPEC §5 component with valid specs", () => {
  const specs = builtinSpecs();
  expect(specs).toHaveLength(16);
  expect(specs.map((spec) => spec.name)).toEqual([
    "Box",
    "Text",
    "Canvas",
    "Card",
    "Row",
    "Slider",
    "Switch",
    "Checkbox",
    "Input",
    "Select",
    "Button",
    "Stat",
    "Progress",
    "Chart",
    "Diff",
    "Image",
  ]);
  expect(BUILTIN_COMPONENT_NAMES).toEqual(specs.map((spec) => spec.name));
  for (const spec of specs) {
    expect(validateComponentSpec(spec)).toEqual([]);
    expect(spec.summary.length).toBeGreaterThan(0);
    expect(spec.examples !== undefined && spec.examples.length > 0).toBe(true);
    for (const example of spec.examples ?? []) {
      expect(errorCount(checkAnswer(example).diagnostics)).toBe(0);
    }
  }

  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const box = byName.get("Box");
  const text = byName.get("Text");
  const canvas = byName.get("Canvas");
  const slider = byName.get("Slider");
  const chart = byName.get("Chart");
  const image = byName.get("Image");
  const stat = byName.get("Stat");
  expect(box?.children).toBe("blocks");
  expect(text?.children).toBe("inline");
  expect(canvas?.children).toBe("none");
  expect(canvas?.props.draw?.required).toBe(true);
  expect(canvas?.props.label?.required).toBe(true);
  expect(canvas?.props.height?.default).toBe(180);
  expect(slider?.binding).toBe(true);
  expect(slider?.props.min?.required).toBe(true);
  expect(slider?.props.max?.required).toBe(true);
  expect(slider?.events?.onChange).toBeDefined();
  expect(stat?.source).toBe(true);
  expect(chart?.source).toBe(true);
  expect(chart?.props.type?.enum).toEqual([
    "line",
    "bar",
    "area",
    "pie",
    "scatter",
  ]);
  expect(chart?.props.height?.default).toBe(220);
  expect(image?.source).toBe(true);
  expect(image?.props.alt?.required).toBe(true);
  expect(image?.props.aspect?.default).toBe(16 / 9);

  // builtinSpecs returns a fresh list each call; mutating one cannot leak.
  const copy = builtinSpecs();
  copy.pop();
  expect(builtinSpecs()).toHaveLength(16);
  expect(rootBuiltinSpecs()).toHaveLength(16);
});

test("buildSystemPrompt is deterministic, versioned and includes hard rules", () => {
  const first = buildSystemPrompt();
  const second = buildSystemPrompt();
  expect(first).toBe(second);
  expect(first).toContain(PROMPT_VERSION);
  expect(first).toContain("iui/1");
  expect(first).toContain("Prompt version:");
  expect(first).toContain("Spec digest:");
  // No timestamp-like or random-looking lines.
  expect(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(first)).toBe(false);

  // Hard rules / guidance sections.
  expect(first).toContain("plain Markdown only");
  expect(first).toContain("at most 1-2 primary interactive blocks");
  expect(first).toContain("Never output HTML");
  expect(first).toContain("`class`");
  expect(first).toContain("`style`");
  expect(first).toContain("unique literal `id`");
  expect(first).toContain("Use `source` for uncertain or dynamic data");
  expect(first).toContain("Box");
  expect(first).toContain("Text");
  expect(first).toContain("Canvas");
  expect(first).toContain("```logic");
  expect(first).toContain("Place the `logic` block BEFORE");
  expect(first).toContain("32768 bytes");
  expect(first).toContain("maxCanvasOps");
  expect(first).toContain("chart-1");
  expect(first).toContain("W_CANVAS_INVALID");
  expect(first).toContain("No host tools are registered");
  expect(first).toContain("Two-city weather comparison");
  expect(first).toContain("bagel-scaling");
  expect(first).toContain("5k-chart");
  expect(first).toContain("chit-chat");
  expect(first).toContain("form");

  // All built-in component names are serialized from specs.
  for (const name of BUILTIN_COMPONENT_NAMES) {
    expect(first).toContain(`### ${name}`);
  }
  expect(first).toContain("`height`: number (optional; default: 180)");
  expect(first).toContain("`aspect`: number (optional; default: 1.7777777777777777)");
});

test("buildSystemPrompt serializes changed specs, tools, custom examples and locale", () => {
  const base = buildSystemPrompt();
  const modified: ComponentSpec[] = builtinSpecs().map((spec) =>
    spec.name === "Box"
      ? {
          ...spec,
          summary: "Modified box summary for snapshot test",
          props: {
            ...spec.props,
            density: { type: "enum", enum: ["compact", "cozy"], default: "cozy" },
          },
        }
      : spec,
  );
  const changed = buildSystemPrompt({ specs: modified });
  expect(changed).not.toBe(base);
  expect(changed).toContain("Modified box summary for snapshot test");
  expect(changed).toContain("`density`: enum");
  expect(changed).toContain("values: compact | cozy");
  expect(changed).toContain("default: \"cozy\"");
  expect(buildSystemPrompt({ specs: builtinSpecs() })).toBe(base);

  const customSpec: ComponentSpec = {
    name: "WeatherCard",
    summary: "Host weather card",
    props: {
      city: { type: "string", required: true, description: "City name" },
    },
    children: "none",
    examples: ['<WeatherCard city="Seattle" />'],
  };
  const withHost = buildSystemPrompt({
    specs: [...builtinSpecs(), customSpec],
    tools: {
      "weather.forecast": {
        description: "Fetch a city forecast",
        args: { city: "string" },
      },
      "image.search": "Search images",
    },
    examples: [
      {
        id: "custom-host",
        title: "Custom host example",
        markdown: "# Custom\n<WeatherCard city=\"Seattle\" />",
      },
    ],
    locale: "zh-CN",
  });
  expect(withHost).toContain("### WeatherCard");
  expect(withHost).toContain("`weather.forecast`: Fetch a city forecast");
  expect(withHost).toContain("args: {\"city\":\"string\"}");
  expect(withHost).toContain("`image.search`: Search images");
  expect(withHost).toContain("Custom host example");
  expect(withHost).toContain("default locale: zh-CN");
  expect(withHost).not.toContain("No host tools are registered");
  // Custom examples are appended after built-in examples.
  expect(withHost.indexOf("Custom host example")).toBeGreaterThan(
    withHost.indexOf("Example: Plain chit-chat"),
  );
  expect(buildSystemPrompt({ locale: "zh-CN" })).not.toBe(
    buildSystemPrompt({ locale: "en" }),
  );
  function weatherTool() {}
  const withFunctionTool = buildSystemPrompt({
    tools: [
      Object.assign(weatherTool, {
        description: "Function tool description",
        args: { city: "string" },
      }),
    ],
  });
  expect(withFunctionTool).toContain("`weatherTool`: Function tool description");
  expect(withFunctionTool).toContain("args: {\"city\":\"string\"}");
  // Fence-safe serialization: a custom example with ``` cannot escape.
  const tricky = buildSystemPrompt({
    examples: [{ title: "Tricky", markdown: "```\n<Box />\n```" }],
  });
  expect(tricky).toContain("````markdown");
});

test("BUILTIN_EXAMPLES cover the five golden scenarios and pass checkAnswer", () => {
  expect(BUILTIN_EXAMPLES.length).toBeGreaterThanOrEqual(5);
  const ids = BUILTIN_EXAMPLES.map((example) => example.id);
  for (const id of ["weather-compare", "bagel-scaling", "5k-chart", "chit-chat", "form"]) {
    expect(ids).toContain(id);
  }
  for (const example of BUILTIN_EXAMPLES) {
    const result = checkAnswer(example.markdown);
    expect(result.stats.valid).toBe(true);
    expect(errorCount(result.diagnostics)).toBe(0);
    expect(result.stats.chars).toBe(example.markdown.length);
  }
});

test("checkAnswer accepts a valid document with all component families", () => {
  const markdown = `${DRAW_BARS_LOGIC}

# Dashboard

<Box direction="row" gap="md">
  <Card title="Weather">
    <Stat label="Temperature" value={data.temperature} unit="°C" />
  </Card>
  <Card title="Pace">
    <Chart type="line" title="5K" data={[5.4, 5.2, 5.0]} />
  </Card>
</Box>

<Slider bind="bagels" initial={3} min={1} max={12} label="Bagels" />
<Switch bind="alerts" initial={false} label="Alerts" />
<Checkbox bind="agree" initial={false} label="Agree" />
<Input bind="name" initial="" label="Name" />
<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }]} />
<Button label="Save" onPress={() => set('saved', true)} />
<Progress label="Goal" value={state.done} max={10} />
<Diff before="a" after="b" />
<Image alt="Map" src="https://example.com/map.png" />
<Text>Total: {state.bagels * 60}</Text>
<Canvas draw="drawBars" label="Bars" height={180} />`;

  const result = checkAnswer(markdown);
  expect(result.stats.valid).toBe(true);
  expect(errorCount(result.diagnostics)).toBe(0);
  expect(result.stats.diagnostics.error).toBe(0);
  expect(result.stats.diagnostics.warning).toBe(0);
  expect(result.plans.length).toBeGreaterThanOrEqual(13);
  expect(result.stats.tags).toBe(result.plans.length);
  expect(result.stats.nodes).toBe(result.plans.length);
  expect(result.stats.logicBlocks).toBe(1);
  expect(result.stats.logicFunctions).toBe(1);
  expect(result.stats.logicFunctionNames).toEqual(["drawBars"]);
  expect(result.stats.chars).toBe(markdown.length);
  expect(result.stats.diagnostics.total).toBe(result.diagnostics.length);
  expect(result.stats.truncated).toBe(false);
  expect(rootCheckAnswer(markdown).stats.valid).toBe(true);
});

test("checkAnswer is pure: no tool calls, no actions, no state writes", () => {
  let toolCalls = 0;
  const tools = {
    "weather.forecast": () => {
      toolCalls += 1;
      throw new Error("tools must not be called by checkAnswer");
    },
  };
  const initial = { bagels: 3, saved: false };
  const markdown = `${DRAW_BARS_LOGIC}

<Stat id="temp" label="Temp" source="weather.forecast" value={data.temp} />
<Slider bind="bagels" initial={3} min={1} max={12} label="Bagels" />
<Button label="Save" onPress={() => set('saved', true)} />
<Text>{state.bagels * 2}</Text>
<Canvas draw="drawBars" label="Bars" />`;

  const result = checkAnswer(markdown, { tools, initial });
  expect(result.stats.valid).toBe(true);
  expect(toolCalls).toBe(0);
  expect(initial).toEqual({ bagels: 3, saved: false });
  expect(result.diagnostics).toHaveLength(0);
});

test("checkAnswer reports unknown components, reserved names, bad props and duplicate ids", () => {
  const unknown = checkAnswer("<Mystery />");
  expect(hasCode(unknown.diagnostics, "W_UNKNOWN_COMPONENT")).toBe(true);
  expect(unknown.stats.valid).toBe(true);

  const reserved = checkAnswer("<IUINode />");
  expect(hasCode(reserved.diagnostics, "W_RESERVED_NAME")).toBe(true);

  const badProps = checkAnswer(
    '<Box bogus="x" class="p-4" style="color: red" />\n<Slider label="X" min="low" max={10} />',
  );
  expect(hasCode(badProps.diagnostics, "W_UNKNOWN_PROP")).toBe(true);
  expect(hasCode(badProps.diagnostics, "W_PROP_TYPE")).toBe(true);

  const duplicate = checkAnswer(
    '<Stat id="dup" label="A" value={1} />\n<Stat id="dup" label="B" value={2} />',
  );
  expect(hasCode(duplicate.diagnostics, "W_DUPLICATE_ID")).toBe(true);
  expect(duplicate.plans.map((plan) => plan.key)).toEqual(["dup", "dup-2"]);

  const noId = checkAnswer(
    '<Stat source="weather.forecast" label="A" value={1} />',
  );
  expect(hasCode(noId.diagnostics, "W_SOURCE_NO_ID")).toBe(true);

  const missingRequired = checkAnswer("<Canvas draw=\"drawBars\" />");
  expect(hasCode(missingRequired.diagnostics, "W_PROP_REQUIRED")).toBe(true);
  expect(hasCode(missingRequired.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const badBind = checkAnswer(
    '<Slider bind="bad key" label="X" min={0} max={10} />',
  );
  expect(hasCode(badBind.diagnostics, "W_INVALID_ACTION")).toBe(true);

  const badAction = checkAnswer(
    '<Button label="Go" onPress={set(\'x\')} />',
  );
  expect(hasCode(badAction.diagnostics, "W_INVALID_ACTION")).toBe(true);

  const emptyButton = checkAnswer("<Button />");
  const buttonRequired = emptyButton.diagnostics.filter(
    (diagnostic) => diagnostic.code === "W_PROP_REQUIRED",
  );
  expect(buttonRequired).toHaveLength(2);
  expect(buttonRequired.map((diagnostic) => diagnostic.attr).sort()).toEqual([
    "label",
    "onPress",
  ]);
  const buttonNoPress = checkAnswer('<Button label="Go" />');
  expect(
    buttonNoPress.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "W_PROP_REQUIRED" && diagnostic.attr === "onPress",
    ),
  ).toBe(true);
});

test("checkAnswer validates expressions and inline expression policy", () => {
  const badAttr = checkAnswer('<Stat label="A" value={1 +} />');
  expect(hasCode(badAttr.diagnostics, "E_EXPR_PARSE")).toBe(true);
  expect(badAttr.stats.valid).toBe(false);
  expect(badAttr.stats.diagnostics.error).toBeGreaterThanOrEqual(1);

  const badInline = checkAnswer("Value: {1 +}");
  expect(hasCode(badInline.diagnostics, "E_EXPR_PARSE")).toBe(true);
  expect(badInline.stats.valid).toBe(false);

  const actionInline = checkAnswer("Value: {set('x', 1)}");
  expect(hasCode(actionInline.diagnostics, "W_INVALID_ACTION")).toBe(true);

  const disabledInline = checkAnswer("Value: {1 +}", {
    allowInlineExpressions: false,
  });
  expect(hasCode(disabledInline.diagnostics, "E_EXPR_PARSE")).toBe(false);
  expect(disabledInline.stats.valid).toBe(true);
  expect(disabledInline.diagnostics).toHaveLength(0);
});

test("checkAnswer checks tool names only when tools are supplied", () => {
  const markdown =
    '<Stat id="temp" label="Temp" source="missing.tool" value={1} />\n<Button label="Go" onPress={call(\'missing.call\')} />';
  const unchecked = checkAnswer(markdown);
  expect(hasCode(unchecked.diagnostics, "W_UNKNOWN_TOOL")).toBe(false);

  const checked = checkAnswer(markdown, {
    tools: { "weather.forecast": {} },
  });
  expect(hasCode(checked.diagnostics, "W_UNKNOWN_TOOL")).toBe(true);
  expect(checked.stats.diagnostics.warning).toBeGreaterThanOrEqual(2);
});

test("checkAnswer validates logic parse errors, unclosed fences, budgets and duplicates", () => {
  const valid = checkAnswer(`${DRAW_BARS_LOGIC}\n\n<Canvas draw="drawBars" label="Bars" />`);
  expect(valid.stats.valid).toBe(true);
  expect(valid.stats.logicBlocks).toBe(1);
  expect(valid.stats.logicFunctions).toBe(1);

  const parseError = checkAnswer("```logic\nfunction broken( {\n  return 1;\n}\n```");
  expect(hasCode(parseError.diagnostics, "E_LOGIC_PARSE")).toBe(true);
  expect(parseError.stats.valid).toBe(false);

  const unclosed = checkAnswer("```logic\nfunction x() {\n  return 1;\n}\n");
  expect(hasCode(unclosed.diagnostics, "E_LOGIC_PARSE")).toBe(true);
  expect(
    unclosed.diagnostics.some((diagnostic) =>
      diagnostic.message.includes("Unclosed logic fence"),
    ),
  ).toBe(true);

  const forbidden = checkAnswer(
    "```logic\nasync function x() {\n  return 1;\n}\n```",
  );
  expect(hasCode(forbidden.diagnostics, "E_LOGIC_PARSE")).toBe(true);

  const budget = checkAnswer(
    "```logic\nfunction big() {\n  const a = 1 + 2 + 3 + 4;\n  return a;\n}\n```",
    { budget: { logic: { maxLogicFuncNodes: 3 } } },
  );
  expect(hasCode(budget.diagnostics, "E_LOGIC_BUDGET")).toBe(true);
  expect(budget.stats.valid).toBe(false);

  const duplicate = checkAnswer(
    "```logic\nfunction f() { return 1; }\n```\n\n```logic\nfunction f() { return 2; }\n```",
  );
  expect(hasCode(duplicate.diagnostics, "W_DUPLICATE_LOGIC")).toBe(true);
  expect(duplicate.stats.logicFunctions).toBe(1);
  expect(duplicate.stats.logicBlocks).toBe(2);

  const disabled = checkAnswer("```logic\nfunction broken( {\n}\n```", {
    allowLogic: false,
  });
  expect(hasCode(disabled.diagnostics, "E_LOGIC_PARSE")).toBe(false);
  expect(disabled.stats.logicFunctions).toBe(0);
  expect(disabled.stats.valid).toBe(true);
});

test("checkAnswer validates Canvas draw references, labels and token colors", () => {
  const missingDrawFn = checkAnswer('<Canvas draw="notDefined" label="Chart" />');
  expect(hasCode(missingDrawFn.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const missingDraw = checkAnswer('<Canvas label="Chart" />');
  expect(hasCode(missingDraw.diagnostics, "W_CANVAS_INVALID")).toBe(true);
  expect(hasCode(missingDraw.diagnostics, "W_PROP_REQUIRED")).toBe(true);

  const exprLiteral = checkAnswer(
    `${DRAW_BARS_LOGIC}\n\n<Canvas draw={"drawBars"} label="Chart" />`,
  );
  expect(hasCode(exprLiteral.diagnostics, "W_CANVAS_INVALID")).toBe(false);
  expect(exprLiteral.stats.valid).toBe(true);

  const dynamicDraw = checkAnswer(
    `${DRAW_BARS_LOGIC}\n\n<Canvas draw={state.fn} label="Chart" />`,
  );
  // Dynamic draw expressions are accepted statically (documented limitation).
  expect(hasCode(dynamicDraw.diagnostics, "W_CANVAS_INVALID")).toBe(false);

  const rawHex = checkAnswer(
    '```logic\nfunction draw() {\n  rect(0, 0, 10, 10, { fill: "#ff0000" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(rawHex.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const rawRgb = checkAnswer(
    '```logic\nfunction draw() {\n  clear("rgb(0, 0, 0)");\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(rawRgb.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const rawHsl = checkAnswer(
    '```logic\nfunction draw() {\n  line(0, 0, 10, 10, { stroke: "hsl(0, 0%, 0%)" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(rawHsl.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const namedColor = checkAnswer(
    '```logic\nfunction draw() {\n  rect(0, 0, 10, 10, { fill: "red" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(namedColor.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const helperColor = checkAnswer(
    '```logic\nfunction helper() {\n  rect(0, 0, 10, 10, { fill: "#abc" });\n}\nfunction draw() {\n  helper();\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(helperColor.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const validTokens = checkAnswer(
    '```logic\nfunction draw(w, h) {\n  clear("background");\n  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });\n  circle(10, 10, 4, { fill: "chart-1" });\n  text(4, 12, "Hi", { fill: "foreground" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(validTokens.diagnostics, "W_CANVAS_INVALID")).toBe(false);
  expect(validTokens.stats.valid).toBe(true);

  // Hex-looking text content is not a color option and must stay valid.
  const textHash = checkAnswer(
    '```logic\nfunction draw() {\n  text(10, 10, "#dad");\n  text(10, 30, "#bed", { fill: "foreground" });\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(textHash.diagnostics, "W_CANVAS_INVALID")).toBe(false);
  expect(textHash.stats.valid).toBe(true);

  const stateWrite = checkAnswer(
    '```logic\nfunction draw() {\n  state.x = 1;\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(stateWrite.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const setInDraw = checkAnswer(
    '```logic\nfunction draw() {\n  set("x", 1);\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(setInDraw.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const emitInDraw = checkAnswer(
    '```logic\nfunction draw() {\n  emit("x");\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(emitInDraw.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const unknownCmd = checkAnswer(
    '```logic\nfunction draw() {\n  unknownCmd(1);\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(unknownCmd.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const missingHelper = checkAnswer(
    '```logic\nfunction draw() {\n  missingHelper();\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(missingHelper.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const helperWrite = checkAnswer(
    '```logic\nfunction helper() {\n  state.x = 1;\n}\nfunction draw() {\n  helper();\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(helperWrite.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const helperUnknown = checkAnswer(
    '```logic\nfunction helper() {\n  nope();\n}\nfunction draw() {\n  helper();\n}\n```\n\n<Canvas draw="draw" label="Chart" />',
  );
  expect(hasCode(helperUnknown.diagnostics, "W_CANVAS_INVALID")).toBe(true);
});

test("checkAnswer Canvas static validation shares runtime token/range rules", () => {
  // Pure shared helpers and recorder token list are the exact same source.
  for (const token of CANVAS_COLOR_TOKENS) {
    expect(isValidCanvasColorValue(token, false)).toBe(true);
    expect(isValidCanvasColorValue(token, true)).toBe(true);
  }
  expect(isValidCanvasColorValue("none", true)).toBe(true);
  expect(isValidCanvasColorValue("none", false)).toBe(false);
  expect(isValidCanvasColorValue("totally-not-a-token", true)).toBe(false);
  expect(isValidCanvasStrokeWidth(1)).toBe(true);
  expect(isValidCanvasStrokeWidth(8)).toBe(true);
  expect(isValidCanvasStrokeWidth(0)).toBe(false);
  expect(isValidCanvasStrokeWidth(9)).toBe(false);
  expect(isValidCanvasRadius(0)).toBe(true);
  expect(isValidCanvasRadius(24)).toBe(true);
  expect(isValidCanvasRadius(-1)).toBe(false);
  expect(isValidCanvasRadius(25)).toBe(false);

  const unknownToken = checkAnswer(
    '```logic\nfunction draw() { clear("totally-not-a-token"); }\n```\n<Canvas draw="draw" label="MyCanvas" height={80} />',
  );
  expect(hasCode(unknownToken.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  const badTextNone = checkAnswer(
    '```logic\nfunction draw() { text(2, 4, "Hi", { fill: "none" }); }\n```\n<Canvas draw="draw" label="C" />',
  );
  expect(hasCode(badTextNone.diagnostics, "W_CANVAS_INVALID")).toBe(true);

  for (const colorTokens of ["accent", "chart-5", "sidebar-ring", "muted-foreground"]) {
    const ok = checkAnswer(
      '```logic\nfunction draw() { rect(0, 0, 10, 10, { fill: "' + colorTokens + '", stroke: "' + colorTokens + '" }); }\n```\n<Canvas draw="draw" label="C" />',
    );
    expect(hasCode(ok.diagnostics, "W_CANVAS_INVALID")).toBe(false);
  }

  for (const badSnippet of [
    'rect(0,0,10,10,{ strokeWidth: 0 });',
    'line(0,0,5,5,{ strokeWidth: 99 });',
    'rect(0,0,10,10,{ radius: -1 });',
    'rect(0,0,10,10,{ radius: 50 });',
    'circle(1,1,-3);',
  ]) {
    const bad = checkAnswer(
      '```logic\nfunction draw() { ' + badSnippet + ' }\n```\n<Canvas draw="draw" label="C" />',
    );
    expect(hasCode(bad.diagnostics, "W_CANVAS_INVALID")).toBe(true);
  }

  const boundaryRanges = checkAnswer(
    '```logic\nfunction draw() { rect(0,0,10,10,{ strokeWidth: 8, radius: 24 }); circle(1,1,0,{ strokeWidth: 1 }); }\n```\n<Canvas draw="draw" label="C" />',
  );
  expect(hasCode(boundaryRanges.diagnostics, "W_CANVAS_INVALID")).toBe(false);

  const dynamicBounds = checkAnswer(
    '```logic\nfunction draw(w, sw, r) { rect(0,0,w,10,{ strokeWidth: sw, radius: r, fill: state.c }); }\n```\n<Canvas draw="draw" label="C" />',
  );
  expect(hasCode(dynamicBounds.diagnostics, "W_CANVAS_INVALID")).toBe(false);
});

test("checkAnswer flags Canvas commands in non-draw logic actions", () => {
  const direct = checkAnswer(
    '```logic\nfunction go() { set("ran", 1); clear("background"); }\n```\n<Button label="Go" onPress={() => go()} />',
  );
  expect(direct.diagnostics.filter((d) => d.code === "W_LOGIC_WRITE_IN_EXPR")).toHaveLength(1);

  const indirect = checkAnswer(
    '```logic\nfunction paintHelper() { rect(0,0,5,5,{ fill: "primary" }); }\nfunction onClick() { paintHelper(); }\n```\n<Button label="Go" onPress={() => onClick()} />',
  );
  expect(hasCode(indirect.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  // Pure draw helper only reachable from Canvas draw must NOT be flagged.
  const drawOnly = checkAnswer(
    '```logic\nfunction paintHelper() { rect(0,0,5,5,{ fill: "primary" }); }\nfunction drawMain() { paintHelper(); }\n```\n<Canvas draw="drawMain" label="Canvas" />',
  );
  expect(drawOnly.diagnostics).toEqual([]);

  // Pure non-Canvas action logic without Canvas commands passes.
  const pureAction = checkAnswer(
    '```logic\nfunction addOne() { set("n", state.n + 1); }\n```\n<Button label="Inc" onPress={() => addOne()} />',
  );
  expect(pureAction.diagnostics).toEqual([]);

  // Dual-use draw function also called from an action (action AST function node, or seq) is flagged.
  const paintLogic = 'function paint() { rect(0,0,5,5,{ fill: "primary" }); }';
  for (const handler of ['() => paint()', 'paint()', "seq(paint(), set('x', 1))"]) {
    const dual = checkAnswer(
      '```logic\n' + paintLogic + '\n```\n<Canvas draw="paint" label="C" />\n<Button label="Go" onPress={' + handler + '} />',
    );
    expect(hasCode(dual.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);
  }

  // Logic function shadowing a Canvas command name resolves to logic function, not command.
  const shadowed = checkAnswer(
    '```logic\nfunction clear(x) { return x + 1; }\nfunction go() { return clear(1); }\n```\n<Button label="Go" onPress={() => go()} />',
  );
  expect(hasCode(shadowed.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(false);
  expect(shadowed.diagnostics).toEqual([]);

  // Recursive cycle where Canvas command appears after cycle edge still resolved via fixed-point.
  const cyclic = checkAnswer(
    '```logic\nfunction a() { b(); }\nfunction b() { a(); clear("primary"); }\n```\n<Button label="Go" onPress={() => a()} />',
  );
  expect(hasCode(cyclic.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);
});

test("checkAnswer validates unknown logic calls and read-only inline purity", () => {
  const actionMissing = checkAnswer(
    '<Button label="Go" onPress={() => doesNotExist()} />',
  );
  expect(hasCode(actionMissing.diagnostics, "W_UNKNOWN_ACTION")).toBe(true);

  const inlineMissing = checkAnswer("Result: {alsoMissing(1)}");
  expect(hasCode(inlineMissing.diagnostics, "W_UNKNOWN_ACTION")).toBe(true);

  const logicMissing = checkAnswer(
    "```logic\nfunction a() {\n  return b();\n}\n```",
  );
  expect(hasCode(logicMissing.diagnostics, "W_UNKNOWN_ACTION")).toBe(true);

  const impureInline = checkAnswer(
    '```logic\nfunction bump() {\n  state.x = 1;\n  return state.x;\n}\n```\n\nValue: {bump()}',
  );
  expect(hasCode(impureInline.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const transitiveInline = checkAnswer(
    '```logic\nfunction helper() {\n  set("x", 1);\n}\nfunction outer() {\n  return helper();\n}\n```\n\nValue: {outer()}',
  );
  expect(hasCode(transitiveInline.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(
    true,
  );

  const canvasInline = checkAnswer(
    '```logic\nfunction draw() {\n  clear("background");\n}\n```\n\nValue: {draw()}',
  );
  expect(hasCode(canvasInline.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const pureInline = checkAnswer(
    "```logic\nfunction double(x) {\n  return x * 2;\n}\n```\n\nValue: {double(2)}",
  );
  expect(hasCode(pureInline.diagnostics, "W_UNKNOWN_ACTION")).toBe(false);
  expect(hasCode(pureInline.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(false);
  expect(pureInline.stats.valid).toBe(true);

  const impureAction = checkAnswer(
    '```logic\nfunction bump() {\n  state.x = 1;\n}\n```\n\n<Button label="Bump" onPress={() => bump()} />',
  );
  expect(hasCode(impureAction.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(false);
  expect(hasCode(impureAction.diagnostics, "W_UNKNOWN_ACTION")).toBe(false);
  expect(impureAction.stats.valid).toBe(true);

  const attrMissing = checkAnswer(
    '<Stat label="A" value={missingAttrFn(1)} />',
  );
  expect(hasCode(attrMissing.diagnostics, "W_UNKNOWN_ACTION")).toBe(true);

  const attrImpure = checkAnswer(
    '```logic\nfunction bump() {\n  state.x = 1;\n}\n```\n\n<Stat label="A" value={bump()} />',
  );
  expect(hasCode(attrImpure.diagnostics, "W_LOGIC_WRITE_IN_EXPR")).toBe(true);

  const actionArgMissing = checkAnswer(
    '<Button label="Go" onPress={() => set(\'x\', missingArgFn())} />',
  );
  expect(hasCode(actionArgMissing.diagnostics, "W_UNKNOWN_ACTION")).toBe(true);
});

test("checkAnswer tracks errors hidden by the diagnostic cap", () => {
  const markdown =
    Array.from({ length: 100 }, (_, index) => `<Mystery${index} />`).join("\n") +
    "\nValue: {1 +}";
  const result = checkAnswer(markdown);
  expect(result.stats.valid).toBe(false);
  expect(result.stats.diagnostics.error).toBe(1);
  expect(result.stats.diagnostics.total).toBeGreaterThan(100);
  expect(hasCode(result.diagnostics, "W_DIAGNOSTIC_LIMIT")).toBe(true);
  expect(result.diagnostics.length).toBeLessThanOrEqual(100);

  const cli = runCheckCli(["-"], {
    readFile: () => "",
    readStdin: () => markdown,
  });
  expect(cli.exitCode).toBe(1);
  expect(JSON.parse(cli.stdout).ok).toBe(false);

  const tiny = checkAnswer("<Mystery />\n{1 +}", {
    budget: { maxDiagnostics: 1 },
  });
  expect(tiny.stats.valid).toBe(false);
  expect(tiny.stats.diagnostics.error).toBe(1);
  expect(tiny.stats.diagnostics.retained).toBe(1);
  expect(tiny.diagnostics).toHaveLength(1);
});

test("checkAnswer caps diagnostics and stats reflect truncation", () => {
  const many = Array.from(
    { length: 20 },
    (_, index) => `<Mystery${index} bogus="x" />`,
  ).join("\n");
  const capped = checkAnswer(many, { budget: { maxDiagnostics: 5 } });
  expect(capped.diagnostics.length).toBeLessThanOrEqual(5);
  expect(hasCode(capped.diagnostics, "W_DIAGNOSTIC_LIMIT")).toBe(true);
  expect(capped.stats.diagnostics.retained).toBe(capped.diagnostics.length);
  expect(capped.stats.diagnostics.total).toBe(20);
  expect(capped.stats.valid).toBe(true);

  const truncated = checkAnswer("<Box>\n<Text>A</Text>\n</Box>", { maxNodes: 1 });
  expect(hasCode(truncated.diagnostics, "E_ANSWER_TOO_LARGE")).toBe(true);
  expect(truncated.stats.truncated).toBe(true);
  expect(truncated.stats.valid).toBe(false);
});

test("runCheckCli handles help, stdin, files, specs, exit codes and usage errors", () => {
  const help = runCheckCli(["--help"]);
  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain("Usage: bun server/check.ts");

  const noArgs = runCheckCli([]);
  expect(noArgs.exitCode).toBe(2);
  expect(noArgs.stderr).toContain("Missing input file");

  const unknownOption = runCheckCli(["--bogus", "-"]);
  expect(unknownOption.exitCode).toBe(2);
  expect(unknownOption.stderr).toContain("Unknown option");

  const missingSpecValue = runCheckCli(["--spec"]);
  expect(missingSpecValue.exitCode).toBe(2);

  const io = {
    readFile: (path: string) => {
      if (path === "missing.md") throw new Error("ENOENT");
      return "# File input\n";
    },
    readStdin: () => "",
  };
  const readError = runCheckCli(["missing.md"], io);
  expect(readError.exitCode).toBe(2);
  expect(readError.stderr).toContain("Failed to read");

  const validRun = runCheckCli(["--json", "-"], {
    readFile: () => "",
    readStdin: () => "Hello **world**.",
  });
  expect(validRun.exitCode).toBe(0);
  const validPayload = JSON.parse(validRun.stdout);
  expect(validPayload.ok).toBe(true);
  expect(validPayload.diagnostics).toEqual([]);
  expect(validPayload.stats.chars).toBe(16);

  const fileRun = runCheckCli(["--json", "ok.md"], io);
  expect(fileRun.exitCode).toBe(0);

  const warningRun = runCheckCli(["-"], {
    readFile: () => "",
    readStdin: () => "<Mystery />",
  });
  expect(warningRun.exitCode).toBe(0);
  const warningPayload = JSON.parse(warningRun.stdout);
  expect(warningPayload.ok).toBe(true);
  expect(hasCode(warningPayload.diagnostics, "W_UNKNOWN_COMPONENT")).toBe(true);

  const errorRun = runCheckCli(["-"], {
    readFile: () => "",
    readStdin: () => "Value: {1 +}",
  });
  expect(errorRun.exitCode).toBe(1);
  const errorPayload = JSON.parse(errorRun.stdout);
  expect(errorPayload.ok).toBe(false);
  expect(hasCode(errorPayload.diagnostics, "E_EXPR_PARSE")).toBe(true);

  const noLogicRun = runCheckCli(["--no-logic", "-"], {
    readFile: () => "",
    readStdin: () => "```logic\nfunction broken( {\n}\n```",
  });
  expect(noLogicRun.exitCode).toBe(0);
  expect(JSON.parse(noLogicRun.stdout).stats.logicFunctions).toBe(0);

  const customSpecs = JSON.stringify([
    {
      name: "Custom",
      summary: "Custom host component",
      props: {},
      children: "none",
    },
  ]);
  const customRun = runCheckCli(["--spec", customSpecs, "-"], {
    readFile: () => "",
    readStdin: () => "<Custom />\n<Box />",
  });
  expect(customRun.exitCode).toBe(0);
  const customPayload = JSON.parse(customRun.stdout);
  expect(hasCode(customPayload.diagnostics, "W_UNKNOWN_COMPONENT")).toBe(true);
  expect(customPayload.diagnostics).toHaveLength(1);

  const specFileRun = runCheckCli(["--spec", "specs.json", "-"], {
    readFile: (path) =>
      path === "specs.json"
        ? customSpecs
        : "",
    readStdin: () => "<Custom />",
  });
  expect(specFileRun.exitCode).toBe(0);
  expect(JSON.parse(specFileRun.stdout).diagnostics).toEqual([]);

  const badSpecRun = runCheckCli(["--spec", "{not json", "-"], {
    readFile: () => "",
    readStdin: () => "ok",
  });
  expect(badSpecRun.exitCode).toBe(2);
  expect(badSpecRun.stderr).toContain("Invalid JSON");
});
