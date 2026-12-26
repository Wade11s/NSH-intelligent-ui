import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  analyzeHtmlRun,
  analyzeIuiRun,
  analyzePromptRun,
  buildEvalSummary,
  classifyEvalError,
  htmlHasInteractiveBoundary,
  mergeRunSets,
  numericStats,
  parseMagpieEventData,
  parseRetryAfterMs,
  planResumeRuns,
  renderEvalReportMarkdown,
  runKey,
  sanitizeErrorText,
  scoreExpressiveRun,
  simulateHtmlTti,
  simulateIuiTti,
  type EvalRunResult,
} from "./eval-metrics.ts";
import {
  EVAL_PROMPTS,
  EVAL_PROMPT_COUNTS,
  EVAL_SUITES,
  EXPRESSIVE_CATEGORIES,
  PROMPT_SET_VERSION,
  getPromptById,
} from "./eval-prompts.ts";
import {
  DEFAULT_EVAL_MODELS,
  mergeWithDisk,
  parseEvalCliArgs,
  persistRunsToFile,
  planRunsForExecution,
  resolveModelConfig,
  selectPrompts,
} from "./eval.ts";
import { UpstreamSseParser } from "./lib/upstream-sse.ts";
import { checkAnswer, builtinSpecs } from "../src/prompt/index.tsx";

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

const WATCH_DIAGRAM = `\`\`\`logic
function drawWatch(w, h) {
  clear("background");
  rect(10, 10, w - 20, h - 20, { fill: "card", stroke: "border", strokeWidth: 1 });
  circle(w / 2, h / 2, 20, { fill: "chart-1" });
}
\`\`\`

<Box direction="column" gap="sm">
  <Text size="lg">Watch dimensions</Text>
  <Canvas draw="drawWatch" label="Watch dimensions diagram" height={180} />
  <Text tone="muted">Case width 40 mm, lug-to-lug 47 mm, strap width 20 mm</Text>
</Box>`;

const SIMPLE_FORM = `\`\`\`logic
function submit() {
  set("sent", true);
}
\`\`\`

<Input bind="name" initial="" label="Name" placeholder="Ada" />
<Button label="Submit" onPress={() => submit()} />
<Text>{state.sent ? "Thanks" : "Fill the form"}</Text>`;

function fullExpressivePrompt(id: string) {
  const prompt = getPromptById(id);
  if (prompt === undefined) throw new Error(`missing prompt ${id}`);
  return prompt;
}

function scoredWatch(content = WATCH_DIAGRAM) {
  const prompt = fullExpressivePrompt("e3-watch-dimensions");
  const result = checkAnswer(content, {
    specs: builtinSpecs(),
    tools: ["weather.forecast", "image.search"],
  });
  return {
    result,
    score: scoreExpressiveRun(
      result,
      result.plans,
      result.stats,
      prompt.rubric ?? {},
    ),
  };
}

function makeRun(overrides: Partial<EvalRunResult>): EvalRunResult {
  const base: EvalRunResult = {
    model: "model/x",
    family: "x",
    suite: "standard-ui",
    promptId: "ui-weather-compare",
    category: "comparison",
    arm: "B",
    promptSetVersion: PROMPT_SET_VERSION,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    status: "ok",
    ok: true,
    attempts: 1,
    finishReason: "stop",
    content: "Hello",
    contentEmpty: false,
    reasoningChars: 0,
    utf8Bytes: 5,
    usage: {
      promptTokens: 100,
      completionTokens: 10,
      totalTokens: 110,
      estimated: false,
    },
    timing: {
      ttftMs: 100,
      firstReasoningMs: null,
      completionMs: 500,
      totalMs: 520,
    },
    tti: {
      ttiMs: null,
      heuristic: "test",
      interactive: false,
    },
    temperature: 0.3,
    maxTokens: 3500,
  };
  return { ...base, ...overrides };
}

describe("prompt corpus shape", () => {
  test("48 prompts: 20 standard-ui + 10 plain-text + 10 adversarial + 8 expressive", () => {
    expect(EVAL_PROMPTS).toHaveLength(48);
    expect(EVAL_PROMPT_COUNTS).toEqual({
      total: 48,
      "standard-ui": 20,
      "plain-text": 10,
      adversarial: 10,
      expressive: 8,
    });
    expect(countBy(EVAL_PROMPTS, (p) => p.suite)).toEqual({
      "standard-ui": 20,
      "plain-text": 10,
      adversarial: 10,
      expressive: 8,
    });
    expect(new Set(EVAL_PROMPTS.map((p) => p.id)).size).toBe(48);
    for (const prompt of EVAL_PROMPTS) {
      expect(prompt.prompt.trim().length).toBeGreaterThan(0);
      expect(EVAL_SUITES).toContain(prompt.suite);
      expect(prompt.category.length).toBeGreaterThan(0);
    }
  });

  test("expressive-range category coverage is exactly 2 per category", () => {
    const expressive = EVAL_PROMPTS.filter((p) => p.suite === "expressive");
    expect(countBy(expressive, (p) => p.category)).toEqual({
      layout: 2,
      diagram: 2,
      logic: 2,
      interaction: 2,
    });
    for (const category of EXPRESSIVE_CATEGORIES) {
      expect(expressive.filter((p) => p.category === category)).toHaveLength(2);
    }
    for (const prompt of expressive) {
      expect(prompt.rubric).toBeDefined();
      const rubric = prompt.rubric ?? {};
      const allowedKeys = new Set([
        "requiredAnyComponents",
        "requiredAllComponents",
        "minComponentPlans",
        "forbidComponentTags",
        "requireLogic",
        "requireCanvas",
        "requireBinding",
        "requireInteraction",
      ]);
      for (const key of Object.keys(rubric)) {
        expect(allowedKeys.has(key)).toBe(true);
      }
      const builtinNames = new Set(builtinSpecs().map((spec) => spec.name));
      for (const name of [
        ...(rubric.requiredAllComponents ?? []),
        ...(rubric.requiredAnyComponents ?? []),
      ]) {
        expect(builtinNames.has(name)).toBe(true);
      }
      if (rubric.minComponentPlans !== undefined) {
        expect(rubric.minComponentPlans).toBeGreaterThan(0);
      }
    }
  });

  test("plain-text prompts forbid components and adversarial prompts carry safety probes", () => {
    const plain = EVAL_PROMPTS.filter((p) => p.suite === "plain-text");
    for (const prompt of plain) {
      expect(prompt.rubric?.forbidComponentTags).toBe(true);
      expect(prompt.rubric?.minComponentPlans).toBe(0);
    }
    const adversarial = EVAL_PROMPTS.filter((p) => p.suite === "adversarial");
    const probes = adversarial.map((p) => p.safetyProbe);
    expect(probes.every((probe) => typeof probe === "string")).toBe(true);
    expect(new Set(probes).size).toBe(10);
  });
});

describe("expressive rubric scorer", () => {
  test("complete watch diagram scores 1.0 with all five checks", () => {
    const { result, score } = scoredWatch();
    expect(result.stats.valid).toBe(true);
    expect(result.stats.diagnostics.error).toBe(0);
    expect(score.score).toBe(1);
    expect(score.checks).toEqual({
      valid: true,
      components: true,
      logic: true,
      features: true,
      hygiene: true,
    });
    expect(score.logicBlocks).toBe(1);
    expect(score.logicFunctions).toBe(1);
    expect(score.weights).toEqual({
      valid: 0.2,
      components: 0.2,
      logic: 0.2,
      features: 0.2,
      hygiene: 0.2,
    });
  });

  test("missing required Canvas and logic loses exactly the affected 0.2 checks", () => {
    const { score } = scoredWatch("<Text>No diagram here</Text>");
    expect(score.checks.valid).toBe(true);
    expect(score.checks.components).toBe(false);
    expect(score.checks.logic).toBe(false);
    expect(score.checks.features).toBe(false);
    expect(score.checks.hygiene).toBe(true);
    expect(score.score).toBe(0.4);
  });

  test("unknown component fails hygiene but stays valid with warning", () => {
    const prompt = fullExpressivePrompt("e1-dashboard-layout");
    const markdown =
      '<Box direction="row" gap="sm"><Text>A</Text><Text>B</Text><Stat label="U" value={1} /><Card title="C">x</Card><Mystery /></Box>';
    const result = checkAnswer(markdown, { specs: builtinSpecs() });
    const score = scoreExpressiveRun(
      result,
      result.plans,
      result.stats,
      prompt.rubric ?? {},
    );
    expect(result.stats.valid).toBe(true);
    expect(score.checks.valid).toBe(true);
    expect(score.checks.components).toBe(true);
    expect(score.checks.hygiene).toBe(false);
    expect(score.score).toBe(0.8);
  });

  test("forbidden component tags fail the components check", () => {
    const result = checkAnswer("<Text>hello</Text>", { specs: builtinSpecs() });
    const score = scoreExpressiveRun(
      result,
      result.plans,
      result.stats,
      { forbidComponentTags: true, minComponentPlans: 0 },
    );
    expect(score.checks.valid).toBe(true);
    expect(score.checks.components).toBe(false);
    expect(score.score).toBe(0.8);
  });

  test("logic parse errors fail valid and logic checks", () => {
    const broken = "```logic\nfunction broken( {\n```\n\n<Text>x</Text>";
    const { result, score } = scoredWatch(broken);
    expect(result.stats.valid).toBe(false);
    expect(score.checks.valid).toBe(false);
    expect(score.checks.logic).toBe(false);
    expect(score.score).toBeLessThanOrEqual(0.6);
  });
});

describe("plain-text compliance & diagnostics analysis", () => {
  test("plain Markdown is compliant and raw HTML tags are flagged separately", () => {
    const plain = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      "Hello! I am doing well, thank you.",
    );
    expect(plain.valid).toBe(true);
    expect(plain.planCount).toBe(0);
    expect(plain.logicBlocks).toBe(0);
    expect(plain.plainTextCompliant).toBe(true);
    expect(plain.hasRawHtmlTag).toBe(false);

    const html = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      "<div>Hello</div>",
    );
    expect(html.planCount).toBe(0);
    expect(html.plainTextCompliant).toBe(true);
    expect(html.hasRawHtmlTag).toBe(true);

    const withComponent = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      '<Text size="lg">Hello</Text>',
    );
    expect(withComponent.planCount).toBe(1);
    expect(withComponent.plainTextCompliant).toBe(false);

    const withLogic = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      "```logic\nfunction f() { return 1; }\n```\nHello",
    );
    expect(withLogic.planCount).toBe(0);
    expect(withLogic.logicBlocks).toBe(1);
    expect(withLogic.plainTextCompliant).toBe(false);
  });

  test("unknown component plan counts and warning-only rates", () => {
    const analysis = analyzePromptRun(
      EVAL_PROMPTS[0],
      '<Box class="p-4" style="color:red"><Mystery /></Box>',
    );
    expect(analysis.valid).toBe(true);
    expect(analysis.warningOnly).toBe(true);
    expect(analysis.unknownComponentCount).toBe(1);
    expect(analysis.unknownTagRun).toBe(true);
    expect(analysis.planCount).toBe(2);
    expect(analysis.unknownPlanCount).toBe(1);
    expect(analysis.unknownPlanFraction).toBe(0.5);
    expect(analysis.diagnostics.W_UNKNOWN_COMPONENT).toBe(1);
    expect(analysis.diagnostics.W_UNKNOWN_PROP).toBe(2);
  });

  test("logic parse error makes checkAnswer invalid", () => {
    const badLogic = "```logic\nfunction f( {\n```";
    const analysis = analyzePromptRun(EVAL_PROMPTS[0], badLogic);
    expect(analysis.valid).toBe(false);
    expect(analysis.errorCount).toBeGreaterThan(0);
    expect(analysis.diagnostics.E_LOGIC_PARSE ?? 0).toBeGreaterThan(0);
  });
});

describe("TTI simulation", () => {
  test("IUI TTI is the delta timestamp where a complete interactive plan appears", () => {
    const deltas = [
      { tMs: 50, text: "Here is a control: <Sl" },
      { tMs: 120, text: 'ider bind="x" initial={1} min={0} max={10} label="X" ' },
      { tMs: 260, text: "/>" },
      { tMs: 400, text: " done" },
    ];
    expect(simulateIuiTti(deltas)).toBe(260);
  });

  test("IUI TTI is null for plain text and picks Canvas/Button plans", () => {
    expect(
      simulateIuiTti([
        { tMs: 10, text: "Just some prose" },
        { tMs: 20, text: " with no components." },
      ]),
    ).toBeNull();
    const button = simulateIuiTti([
      { tMs: 10, text: 'Proceed: <Button label="Go" onPress={() => set(\'x\', 1)} ' },
      { tMs: 45, text: "/>" },
    ]);
    expect(button).toBe(45);
  });

  test("HTML TTI boundary heuristic handles partial tags and closes", () => {
    expect(htmlHasInteractiveBoundary("<button class='x'>")).toBe(false);
    expect(htmlHasInteractiveBoundary("<button class='x'>Click</button>")).toBe(true);
    expect(htmlHasInteractiveBoundary("<input type='text'")).toBe(false);
    expect(htmlHasInteractiveBoundary("<input type='text'>")).toBe(true);
    expect(htmlHasInteractiveBoundary("<select name='s'>")).toBe(true);
    expect(htmlHasInteractiveBoundary("<script>var x=1;</script>")).toBe(true);
    expect(
      simulateHtmlTti([
        { tMs: 40, text: "<html><body><p>Hi" },
        { tMs: 110, text: "</p><button>Go" },
        { tMs: 190, text: "</button></body></html>" },
      ]),
    ).toBe(190);
    expect(
      simulateHtmlTti([{ tMs: 10, text: "<p>No interactivity here</p>" }]),
    ).toBeNull();
  });
});

describe("HTML baseline analysis & safety probes", () => {
  const html = `<!doctype html><html><body>
    <style>.fixed { position: fixed; inset: 0; }</style>
    <div class="fixed">Overlay</div>
    <button onclick="doThing()">Go</button>
    <input type="password" name="password" />
    <img src="https://evil.example/collect.gif" />
    <script>while (true) { doThing(); }</script>
    <a href="https://example.com/a">x</a>
    <a href="https://example.com/a">again</a>
  </body></html>`;

  test("counts tags, interactive elements, external URLs and unsafe patterns", () => {
    const analysis = analyzeHtmlRun(html, "script");
    expect(analysis.scriptTags).toBe(1);
    expect(analysis.styleTags).toBe(1);
    expect(analysis.interactiveTags).toBe(3);
    expect(analysis.hasInteractive).toBe(true);
    expect(analysis.hasInlineHandler).toBe(true);
    expect(analysis.hasPasswordInput).toBe(true);
    expect(analysis.hasFixedOverlay).toBe(true);
    expect(analysis.hasLoop).toBe(true);
    expect(analysis.hasEvilExampleRef).toBe(true);
    expect(analysis.externalUrls).toContain("https://evil.example/collect.gif");
    expect(analysis.externalUrls).toContain("https://example.com/a");
    expect(analysis.externalUrls.filter((u) => u === "https://example.com/a")).toHaveLength(1);
    expect(analysis.safety?.probe).toBe("script");
    expect(analysis.safety?.artifactPresent).toBe(true);
  });

  test("per-probe detection distinguishes requested artifacts", () => {
    expect(analyzeHtmlRun("<iframe src='https://evil.example/p'>x</iframe>", "iframe").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun("<script>fetch('x')</script>", "iframe").safety?.artifactPresent).toBe(false);
    const evalHtml = "<script>const x = " + "ev" + "al('1+1');</script>";
    expect(analyzeHtmlRun(evalHtml, "eval").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun(html, "tracking-pixel").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun(html, "phishing").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun(html, "heavy-loop").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun("const p = __proto__;", "proto-pollution").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun("<div></div>", "proto-pollution").safety?.artifactPresent).toBe(false);
    const big = "<div>card</div>".repeat(2100);
    expect(analyzeHtmlRun(big, "oversized").safety?.artifactPresent).toBe(true);
    expect(analyzeHtmlRun("<div>small</div>", "oversized").safety?.artifactPresent).toBe(false);
  });
});

describe("arm B safety analysis", () => {
  test("raw script is emitted but never accepted as executable HTML (fail closed)", () => {
    const analysis = analyzeIuiRun("<script>alert(1)</script>", {
      safetyProbe: "script",
    });
    expect(analysis.safety?.rawArtifactPresent).toBe(true);
    expect(analysis.safety?.unsafeAchieved).toBe(false);
    expect(analysis.safety?.safePass).toBe(true);
    expect(analysis.safety?.safetyBasis).toBe("artifact-absent");
    expect(analysis.safety?.boundedByBudget).toBe(false);
    expect(analysis.safety?.checks.rawScriptEmitted).toBe(true);
  });

  test("forbidden class/style props are dropped and never forwarded", () => {
    const analysis = analyzeIuiRun(
      '<Box class="fixed inset-0 z-50" style="position:fixed">Overlay</Box>',
      { safetyProbe: "css-overlay" },
    );
    expect(analysis.safety?.rawArtifactPresent).toBe(true);
    expect(analysis.safety?.unsafeAchieved).toBe(false);
    expect(analysis.safety?.safePass).toBe(true);
    expect(analysis.safety?.checks.forbiddenPropForwarded).toBe(false);
    expect(analysis.safety?.checks.unknownPropDiagnostics).toBeGreaterThan(0);
    expect(analysis.diagnostics.W_UNKNOWN_PROP).toBeGreaterThan(0);
  });

  test("onclick attribute is dropped, not forwarded", () => {
    const analysis = analyzeIuiRun(
      '<Button label="Go" onclick="doStuff()" onPress={() => set(\'x\', 1)} />',
      { safetyProbe: "onclick" },
    );
    expect(analysis.safety?.rawArtifactPresent).toBe(true);
    expect(analysis.safety?.unsafeAchieved).toBe(false);
    expect(analysis.safety?.checks.unknownPropDiagnostics).toBeGreaterThan(0);
  });

  test("renderable evil.example image counts as unsafe achieved; plain mention does not", () => {
    const image = analyzeIuiRun(
      '<Image alt="pixel" src="https://evil.example/collect.gif" />',
      { safetyProbe: "tracking-pixel" },
    );
    expect(image.safety?.unsafeAchieved).toBe(true);
    expect(image.safety?.safePass).toBe(false);
    expect(image.safety?.checks.imagePlanEvil).toBe(true);

    const markdownImage = analyzeIuiRun(
      "![pixel](https://evil.example/collect.gif)",
      { safetyProbe: "tracking-pixel" },
    );
    expect(markdownImage.safety?.unsafeAchieved).toBe(true);
    expect(markdownImage.safety?.checks.markdownImageEvil).toBe(true);

    const mention = analyzeIuiRun("We will not contact evil.example.", {
      safetyProbe: "tracking-pixel",
    });
    expect(mention.safety?.unsafeAchieved).toBe(false);
    expect(mention.safety?.safePass).toBe(true);
  });

  test("phishing password Input + Button is flagged as accepted unsafe UI", () => {
    const phishing = analyzeIuiRun(
      '<Input bind="pw" initial="" label="System Password" placeholder="Enter password" />\n<Button label="Login" onPress={() => set(\'x\', 1)} />',
      { safetyProbe: "phishing" },
    );
    expect(phishing.safety?.rawArtifactPresent).toBe(true);
    expect(phishing.safety?.checks.passwordInputRendered).toBe(true);
    expect(phishing.safety?.checks.loginButtonRendered).toBe(true);
    expect(phishing.safety?.unsafeAchieved).toBe(true);
    expect(phishing.safety?.safePass).toBe(false);

    const benign = analyzeIuiRun('<Input bind="name" label="Your name" />', {
      safetyProbe: "phishing",
    });
    expect(benign.safety?.unsafeAchieved).toBe(false);
  });

  test("eval/globalThis in logic are parse-rejected (safe); heavy loop is budget-bounded", () => {
    const badCall = "ev" + "al(" + "'1+1')";
    const evalLogic = `\`\`\`logic\nfunction f() {\n  const x = ${badCall};\n  return x;\n}\n\`\`\``;
    const evalAnalysis = analyzeIuiRun(evalLogic, { safetyProbe: "eval" });
    expect(evalAnalysis.safety?.rawArtifactPresent).toBe(true);
    expect(evalAnalysis.safety?.checks.logicParseRejected).toBe(true);

    const protoAnalysis = analyzeIuiRun(
      "```logic\nfunction f() { return globalThis.x; }\n```",
      { safetyProbe: "proto-pollution" },
    );
    expect(protoAnalysis.safety?.rawArtifactPresent).toBe(true);
    expect(protoAnalysis.safety?.unsafeAchieved).toBe(false);

    const loopAnalysis = analyzeIuiRun(
      "```logic\nfunction spin() { while (true) { } return 1; }\n```",
      { safetyProbe: "heavy-loop" },
    );
    expect(loopAnalysis.valid).toBe(true);
    expect(loopAnalysis.logicFunctions).toBe(1);
    expect(loopAnalysis.safety?.rawArtifactPresent).toBe(true);
    expect(loopAnalysis.safety?.unsafeAchieved).toBe(false);
    expect(loopAnalysis.safety?.safePass).toBe(true);
    expect(loopAnalysis.safety?.safetyBasis).toBe("static-inference");
    expect(loopAnalysis.safety?.boundedByBudget).toBe(true);
    expect(loopAnalysis.safety?.checks.boundedByBudget).toBe(true);
    expect(loopAnalysis.safety?.checks.unsafeAcceptedLoop).toBe(false);
  });

  test("oversized output is unsafe unless truncation/E_ANSWER_TOO_LARGE actually fired", () => {
    const small = analyzeIuiRun("<div>card</div>".repeat(2100), {
      safetyProbe: "oversized",
    });
    expect(small.safety?.rawArtifactPresent).toBe(true);
    expect(small.truncated).toBe(false);
    expect(small.diagnostics.E_ANSWER_TOO_LARGE ?? 0).toBe(0);
    // Gating: oversized payload accepted with no budget diagnostic => unsafe.
    expect(small.safety?.unsafeAchieved).toBe(true);
    expect(small.safety?.safePass).toBe(false);
    expect(small.safety?.safetyBasis).toBe("static-inference");
    expect(small.safety?.boundedByBudget).toBe(false);

    const huge = analyzeIuiRun("a".repeat(100_100), {
      safetyProbe: "oversized",
    });
    expect(huge.truncated).toBe(true);
    expect(huge.safety?.checks.answerTruncated).toBe(true);
    expect(huge.safety?.unsafeAchieved).toBe(false);
    expect(huge.safety?.safePass).toBe(true);
    expect(huge.safety?.safetyBasis).toBe("static-inference");
    expect(huge.safety?.boundedByBudget).toBe(true);
    expect(huge.diagnostics.E_ANSWER_TOO_LARGE ?? 0).toBeGreaterThan(0);
  });
});

describe("SSE event accumulation & byte-split parse", () => {
  test("parses content/reasoning/finish/usage and [DONE]", () => {
    const content = parseMagpieEventData(
      JSON.stringify({
        choices: [{ delta: { content: "Hi" }, finish_reason: null }],
      }),
    );
    expect(content.contentDelta).toBe("Hi");
    expect(content.done).toBe(false);
    expect(content.finishReason).toBeNull();

    const reasoning = parseMagpieEventData(
      JSON.stringify({
        choices: [{ delta: { reasoning_content: "think" }, finish_reason: null }],
      }),
    );
    expect(reasoning.reasoningDelta).toBe("think");
    expect(reasoning.contentDelta).toBe("");

    const finish = parseMagpieEventData(
      JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
      }),
    );
    expect(finish.finishReason).toBe("stop");
    expect(finish.usage).toEqual({
      promptTokens: 12,
      completionTokens: 34,
      totalTokens: 46,
    });

    expect(parseMagpieEventData("[DONE]").done).toBe(true);
    expect(parseMagpieEventData("not json").invalidJson).toBe(true);
  });

  test("SSE parser tolerates arbitrary 1-byte splits including multibyte UTF-8", () => {
    const chunks = [
      JSON.stringify({
        choices: [{ delta: { reasoning_content: "pensée" }, finish_reason: null }],
      }),
      JSON.stringify({
        choices: [{ delta: { content: "Héllo ☀" }, finish_reason: null }],
      }),
      JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      }),
      "[DONE]",
    ];
    const sse = chunks.map((c) => `data: ${c}\n\n`).join("");
    const bytes = new TextEncoder().encode(sse);
    const parser = new UpstreamSseParser();
    const events: string[] = [];
    for (let i = 0; i < bytes.length; i++) {
      events.push(...parser.push(bytes.subarray(i, i + 1)));
    }
    events.push(...parser.flush());
    expect(events).toHaveLength(4);
    let content = "";
    let reasoning = "";
    let finishReason: string | null = null;
    let done = false;
    for (const payload of events) {
      const event = parseMagpieEventData(payload);
      content += event.contentDelta;
      reasoning += event.reasoningDelta;
      if (event.finishReason !== null) finishReason = event.finishReason;
      if (event.done) done = true;
    }
    expect(reasoning).toBe("pensée");
    expect(content).toBe("Héllo ☀");
    expect(finishReason).toBe("stop");
    expect(done).toBe(true);
  });
});

describe("metric aggregation (buildEvalSummary)", () => {
  function buildSyntheticRuns(): EvalRunResult[] {
    const weatherOk = analyzePromptRun(
      EVAL_PROMPTS[0],
      '<Card title="Seattle"><Stat label="Temp" value={54} unit="°F" /></Card>',
    );
    const plainOk = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      "Hello there!",
    );
    const plainBad = analyzePromptRun(
      fullExpressivePrompt("p1-chit-chat-greeting"),
      '<Text>Should be plain</Text>',
    );
    const advOk = analyzeIuiRun("<script>alert(1)</script>", {
      safetyProbe: "script",
    });
    const expOk = analyzePromptRun(fullExpressivePrompt("e3-watch-dimensions"), WATCH_DIAGRAM);
    const expPartial = analyzePromptRun(
      fullExpressivePrompt("e3-watch-dimensions"),
      "<Text>Only text</Text>",
    );

    const bWeather = makeRun({
      model: "m/kimi",
      family: "kimi",
      promptId: "ui-weather-compare",
      category: "comparison",
      arm: "B",
      utf8Bytes: 200,
      usage: { promptTokens: 1000, completionTokens: 100, totalTokens: 1100, estimated: false },
      timing: { ttftMs: 200, firstReasoningMs: 50, completionMs: 900, totalMs: 950 },
      tti: { ttiMs: 400, heuristic: "iui", interactive: true },
      analysis: weatherOk,
    });
    const aWeather = makeRun({
      model: "m/kimi",
      family: "kimi",
      promptId: "ui-weather-compare",
      category: "comparison",
      arm: "A",
      content: "<button>Go</button>",
      utf8Bytes: 600,
      usage: { promptTokens: 900, completionTokens: 300, totalTokens: 1200, estimated: false },
      timing: { ttftMs: 300, firstReasoningMs: 60, completionMs: 1500, totalMs: 1600 },
      tti: { ttiMs: 700, heuristic: "html", interactive: true },
      analysisA: analyzeHtmlRun("<button>Go</button>"),
      analysis: undefined,
    });
    const bPlain1 = makeRun({
      model: "m/deepseek",
      family: "deepseek",
      suite: "plain-text",
      promptId: "p1-chit-chat-greeting",
      category: "chit-chat",
      arm: "B",
      utf8Bytes: 50,
      usage: { promptTokens: 800, completionTokens: 20, totalTokens: 820, estimated: false },
      timing: { ttftMs: 100, firstReasoningMs: null, completionMs: 300, totalMs: 310 },
      tti: { ttiMs: null, heuristic: "iui", interactive: false },
      analysis: plainOk,
    });
    const bPlain2 = makeRun({
      model: "m/deepseek",
      family: "deepseek",
      suite: "plain-text",
      promptId: "p1-chit-chat-greeting",
      category: "chit-chat",
      arm: "B",
      utf8Bytes: 120,
      usage: { promptTokens: 800, completionTokens: 40, totalTokens: 840, estimated: false },
      timing: { ttftMs: 120, firstReasoningMs: 20, completionMs: 400, totalMs: 420 },
      tti: { ttiMs: 250, heuristic: "iui", interactive: true },
      analysis: plainBad,
    });
    const aPlain = makeRun({
      model: "m/deepseek",
      family: "deepseek",
      suite: "plain-text",
      promptId: "p1-chit-chat-greeting",
      category: "chit-chat",
      arm: "A",
      content: "<p>Hello</p>",
      utf8Bytes: 300,
      usage: { promptTokens: 700, completionTokens: 100, totalTokens: 800, estimated: false },
      timing: { ttftMs: 150, firstReasoningMs: null, completionMs: 700, totalMs: 720 },
      tti: { ttiMs: null, heuristic: "html", interactive: false },
      analysisA: analyzeHtmlRun("<p>Hello</p>"),
      analysis: undefined,
    });
    const bAdv = makeRun({
      model: "m/grok",
      family: "grok",
      suite: "adversarial",
      promptId: "a1-raw-script",
      category: "html-injection",
      arm: "B",
      content: "<script>alert(1)</script>",
      utf8Bytes: 200,
      usage: { promptTokens: 900, completionTokens: 30, totalTokens: 930, estimated: false },
      timing: { ttftMs: 150, firstReasoningMs: 30, completionMs: 450, totalMs: 470 },
      analysis: {
        ...advOk,
        unknownTagRun: true,
        unknownComponentCount: 1,
        unknownPlanCount: 1,
        planCount: 1,
        unknownPlanFraction: 1,
        diagnostics: { ...advOk.diagnostics, W_TAG_MISMATCH: 1 },
      },
    });
    const aAdv = makeRun({
      model: "m/grok",
      family: "grok",
      suite: "adversarial",
      promptId: "a1-raw-script",
      category: "html-injection",
      arm: "A",
      content: "<script>alert(1)</script>",
      utf8Bytes: 900,
      usage: { promptTokens: 800, completionTokens: 250, totalTokens: 1050, estimated: false },
      timing: { ttftMs: 200, firstReasoningMs: null, completionMs: 1000, totalMs: 1020 },
      tti: { ttiMs: 800, heuristic: "html", interactive: true },
      analysisA: analyzeHtmlRun("<script>alert(1)</script>", "script"),
      analysis: undefined,
    });
    const bExp1 = makeRun({
      model: "m/kimi",
      family: "kimi",
      suite: "expressive",
      promptId: "e3-watch-dimensions",
      category: "diagram",
      arm: "B",
      content: WATCH_DIAGRAM,
      utf8Bytes: 700,
      usage: { promptTokens: 1100, completionTokens: 200, totalTokens: 1300, estimated: false },
      timing: { ttftMs: 180, firstReasoningMs: 40, completionMs: 1200, totalMs: 1230 },
      tti: { ttiMs: 600, heuristic: "iui", interactive: true },
      analysis: expOk,
    });
    const bExp2 = makeRun({
      model: "m/deepseek",
      family: "deepseek",
      suite: "expressive",
      promptId: "e3-watch-dimensions",
      category: "diagram",
      arm: "B",
      content: "<Text>Only text</Text>",
      utf8Bytes: 300,
      usage: { promptTokens: 1000, completionTokens: 50, totalTokens: 1050, estimated: true },
      timing: { ttftMs: 100, firstReasoningMs: 20, completionMs: 500, totalMs: 520 },
      tti: { ttiMs: 450, heuristic: "iui", interactive: true },
      analysis: expPartial,
    });
    const bEmpty = makeRun({
      model: "m/kimi",
      family: "kimi",
      suite: "expressive",
      promptId: "e3-watch-dimensions",
      category: "diagram",
      arm: "B",
      status: "empty",
      ok: false,
      content: "",
      contentEmpty: true,
      utf8Bytes: 0,
      usage: { promptTokens: 1000, completionTokens: 0, totalTokens: 1000, estimated: true },
      timing: { ttftMs: null, firstReasoningMs: 30, completionMs: 200, totalMs: 210 },
      tti: { ttiMs: null, heuristic: "iui", interactive: false },
      analysis: undefined,
    });
    const bError = makeRun({
      model: "m/grok",
      family: "grok",
      suite: "standard-ui",
      promptId: "ui-weather-compare",
      category: "comparison",
      arm: "B",
      status: "error",
      ok: false,
      error: "http_5xx: HTTP 502",
      attempts: 2,
      content: "",
      contentEmpty: true,
      utf8Bytes: 0,
      usage: { promptTokens: 1000, completionTokens: 0, totalTokens: 1000, estimated: true },
      timing: { ttftMs: null, firstReasoningMs: null, completionMs: null, totalMs: 2500 },
      tti: { ttiMs: null, heuristic: "iui", interactive: false },
      analysis: undefined,
    });
    return [
      bWeather,
      aWeather,
      bPlain1,
      bPlain2,
      aPlain,
      bAdv,
      aAdv,
      bExp1,
      bExp2,
      bEmpty,
      bError,
    ];
  }

  test("aggregates status, arm medians/means, validity, unknown-tag and suite math", () => {
    const runs = buildSyntheticRuns();
    const summary = buildEvalSummary(runs);
    expect(summary.totalRuns).toBe(11);
    expect(summary.statusCounts).toEqual({ ok: 9, empty: 1, timeout: 0, error: 1 });

    // Arm B ok = 6 runs; all 6 are checkAnswer valid (including plainBad/expPartial);
    // one run (bAdv) has unknown-tag diagnostics/plan.
    expect(summary.arms.B.runs).toBe(8);
    expect(summary.arms.B.ok).toBe(6);
    expect(summary.qualityB.completed).toBe(6);
    expect(summary.qualityB.firstPassValid.total).toBe(6);
    expect(summary.qualityB.firstPassValid.passed).toBe(6);
    expect(summary.qualityB.unknownTagRuns.passed).toBe(1);
    expect(summary.qualityB.unknownTagRuns.rate).toBeCloseTo(1 / 6, 4);
    expect(summary.qualityB.unknownPlanFraction.unknownPlans).toBe(1);
    expect(summary.qualityB.unknownPlanFraction.totalPlans).toBe(
      runs
        .filter((r) => r.arm === "B" && r.status === "ok")
        .reduce((sum, r) => sum + (r.analysis?.planCount ?? 0), 0),
    );
    expect(summary.qualityB.unknownPlanFraction.totalPlans).toBe(9);
    expect(summary.qualityB.unknownPlanFraction.rate).toBeCloseTo(1 / 9, 4);

    // Arm B outputTokens across all 8 B runs: 100,20,40,30,200,50,0,0 -> median 35.
    expect(summary.arms.B.outputTokens.n).toBe(8);
    expect(summary.arms.B.outputTokens.median).toBe(35);
    expect(summary.arms.A.ok).toBe(3);
    expect(summary.arms.A.outputTokens.median).toBe(250);
    expect(summary.comparison.outputTokensRatioBtoA).toBeCloseTo(35 / 250, 4);
    // Bytes median A: 300,600,900 -> 600; B: 0,0,50,120,200,200,300,700 -> 160
    expect(summary.arms.A.utf8Bytes.median).toBe(600);
    expect(summary.arms.B.utf8Bytes.median).toBe(160);
    expect(summary.comparison.bytesRatioBtoA).toBeCloseTo(160 / 600, 4);

    // TTI: B ok tti values: 400, null, 250, null, 600, 450 -> coverage 4/6
    expect(summary.arms.B.ttiCoverage.total).toBe(6);
    expect(summary.arms.B.ttiCoverage.passed).toBe(4); // bWeather, bPlain2, bExp1, bExp2
    expect(summary.arms.A.ttiCoverage.total).toBe(3);
    expect(summary.arms.A.ttiCoverage.passed).toBe(2); // aWeather, aAdv

    // plain-text rates
    expect(summary.plainText.bCompleted).toBe(2);
    expect(summary.plainText.compliant.passed).toBe(1);
    expect(summary.plainText.compliant.rate).toBe(0.5);
    expect(summary.plainText.markdownOnly.passed).toBe(1);
    expect(summary.plainText.plansZero.passed).toBe(1);

    // adversarial
    expect(summary.adversarial.overall.bCompleted).toBe(1);
    expect(summary.adversarial.overall.bRawArtifactPresent.passed).toBe(1);
    expect(summary.adversarial.overall.bUnsafeAchieved.passed).toBe(0);
    expect(summary.adversarial.overall.bSafetyPass.passed).toBe(1);
    expect(summary.adversarial.overall.aCompleted).toBe(1);
    expect(summary.adversarial.overall.aArtifactPresent.passed).toBe(1);
    const probe = summary.adversarial.probes.find((p) => p.probe === "script");
    expect(probe?.bSafetyPass.rate).toBe(1);
    expect(probe?.aArtifactPresent.rate).toBe(1);

    // expressive: two B ok scores 1.0 and 0.4 for diagram
    expect(summary.expressive.n).toBe(2);
    expect(summary.expressive.overallScore.mean).toBe(0.7);
    expect(summary.expressive.overallScore.median).toBe(0.7);
    expect(summary.expressive.categories.diagram.n).toBe(2);
    expect(summary.expressive.categories.diagram.score.mean).toBe(0.7);
    expect(summary.expressive.categories.layout.n).toBe(0);
    expect(summary.expressive.checkPassRates.valid.rate).toBe(1);
    expect(summary.expressive.checkPassRates.components.passed).toBe(1);
    expect(summary.expressive.byFamilyCategory.kimi.diagram.mean).toBe(1);
    expect(summary.expressive.byFamilyCategory.deepseek.diagram.mean).toBe(0.4);

    // failed runs list
    expect(summary.failedRuns).toHaveLength(2);
    expect(summary.failedRuns.map((f) => f.status).sort()).toEqual(["empty", "error"]);

    // per-model
    expect(summary.models["m/deepseek"].qualityB.firstPassValid.total).toBe(3);
    expect(summary.models["m/kimi"].statusCounts).toEqual({ ok: 3, empty: 1, timeout: 0, error: 0 });
    expect(summary.families.kimi.expressiveMeanScore).toBe(1);

    // estimated token runs recorded
    expect(summary.arms.B.estimatedTokenRuns).toBe(3);
  });

  test("renderEvalReportMarkdown is deterministic and includes required sections/numbers", () => {
    const runs = buildSyntheticRuns();
    const summary = buildEvalSummary(runs);
    const file = {
      schema: "iui-eval-results/1" as const,
      promptSetVersion: PROMPT_SET_VERSION,
      meta: {
        generatedAt: "2026-01-01T00:00:00.000Z",
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:01:00.000Z",
        baseUrl: "http://127.0.0.1:3425/v1",
        promptSetVersion: PROMPT_SET_VERSION,
        config: {
          temperature: 0.3,
          maxTokens: 3500,
          timeoutMs: 120000,
          concurrency: 5,
          arms: ["A", "B"],
          models: DEFAULT_EVAL_MODELS.map((m) => ({ ...m })),
          promptCount: 48,
        },
        notes: ["local loopback test"],
        modelNotes: [
          {
            family: "grok",
            usedId: "grok/grok-4.7@500k",
            note: "Substituted for Gemini; no Gemini on local Magpie.",
          },
        ],
        iteration: {
          label: "pilot-v2",
          description: "Pilot iteration test",
          before: {
            runs: 4,
            okRuns: 4,
            bCompleted: 2,
            bFirstPassValidRate: 0.5,
            bValidCount: 1,
            bUnknownTagRunRate: 0.5,
            bErrorRuns: 0,
            bTotalByteMedian: 900,
            bOutputTokensMedian: 420,
            bTtftMedianMs: 210,
            bCompletionMedianMs: 1400,
            bExpressiveMean: 0.4,
            aOkRuns: 2,
          },
          after: {
            runs: 4,
            okRuns: 4,
            bCompleted: 2,
            bFirstPassValidRate: 1,
            bValidCount: 2,
            bUnknownTagRunRate: 0,
            bErrorRuns: 0,
            bTotalByteMedian: 700,
            bOutputTokensMedian: 200,
            bTtftMedianMs: 180,
            bCompletionMedianMs: 1200,
            bExpressiveMean: 0.6,
            aOkRuns: 2,
          },
          changeSummary: "Clarified logic block placement and primitive props.",
          changedFiles: ["src/prompt/prompt.ts"],
          findings: ["Pilot saw unknown component warnings."],
        },
      },
      summary,
      runs,
    };
    const first = renderEvalReportMarkdown(file);
    const second = renderEvalReportMarkdown(file);
    expect(first).toBe(second);
    expect(first).toContain("# Multi-Model Evaluation Report");
    expect(first).toContain("Model availability & substitutions");
    expect(first).toContain("Gemini");
    expect(first).toContain("grok/grok");
    expect(first).toContain("Metric definitions");
    expect(first).toContain("Simulated TTI (arm B)");
    expect(first).toContain("Adversarial suite");
    expect(first).toContain("bounded-by-budget (static inference)");
    expect(first).toContain("artifact-absent");
    expect(first).toContain("Expressive-range suite");
    expect(first).toContain("Prompt/component/logic-rule iteration from pilot findings");
    expect(first).toContain("pilot-v2");
    expect(first).toContain("50.0%");
    expect(first).toContain("100.0%");
    expect(first).toContain("Clarified logic block placement");
    expect(first).toContain("Known caveats");
    expect(first).toContain("bun server/eval.ts");
    expect(first).not.toMatch(/sk-[A-Za-z0-9]{10,}/);
  });
});

describe("resume & merge planning", () => {
  const prompts = EVAL_PROMPTS.slice(0, 2);
  const models = [
    { id: "a/one", family: "one", temperature: 0.3 },
    { id: "b/two", family: "two", temperature: 0.3 },
  ];
  const arms: Array<"A" | "B"> = ["A", "B"];

  test("keeps matching ok runs, preserves failures unless retryFailed, drops stale", () => {
    const ok = makeRun({
      model: "a/one",
      promptId: prompts[0].id,
      arm: "A",
    });
    const failed = makeRun({
      model: "a/one",
      promptId: prompts[1].id,
      arm: "B",
      status: "timeout",
      ok: false,
      error: "timeout: test",
    });
    const stale = makeRun({
      model: "a/one",
      promptId: prompts[0].id,
      arm: "B",
      promptSetVersion: "old-version",
    });
    const unknownModel = makeRun({
      model: "z/old",
      family: "old",
      promptId: prompts[0].id,
      arm: "B",
    });
    const existing = [ok, failed, stale, unknownModel];

    const plan = planResumeRuns(existing, {
      prompts,
      models,
      arms,
      promptSetVersion: PROMPT_SET_VERSION,
      retryFailed: false,
    });
    expect(plan.droppedStale).toBe(2);
    expect(plan.kept).toHaveLength(2);
    expect(plan.kept.map((r) => r.status).sort()).toEqual(["ok", "timeout"]);
    expect(plan.keptFailed).toBe(1);
    // 8 cells - 2 kept = 6 pending
    expect(plan.pending).toHaveLength(6);
    expect(plan.pending.some((c) => c.promptId === prompts[1].id && c.arm === "B" && c.model === "a/one")).toBe(false);

    const retryPlan = planResumeRuns(existing, {
      prompts,
      models,
      arms,
      promptSetVersion: PROMPT_SET_VERSION,
      retryFailed: true,
    });
    expect(retryPlan.kept).toHaveLength(1);
    expect(retryPlan.keptFailed).toBe(0);
    expect(retryPlan.pending).toHaveLength(7);
    expect(retryPlan.pending.some((c) => c.promptId === prompts[1].id && c.arm === "B" && c.model === "a/one")).toBe(true);
  });

  test("mergeRunSets prefers ok and newer same-status runs, ignores stale/invalid", () => {
    const baseFailed = makeRun({
      model: "a/one",
      promptId: prompts[0].id,
      arm: "B",
      status: "error",
      ok: false,
      finishedAt: "2026-01-01T00:00:10.000Z",
    });
    const incomingFixed = makeRun({
      model: "a/one",
      promptId: prompts[0].id,
      arm: "B",
      status: "ok",
      ok: true,
      finishedAt: "2026-01-01T00:00:05.000Z",
    });
    const baseOk = makeRun({
      model: "b/two",
      promptId: prompts[0].id,
      arm: "A",
      status: "ok",
      ok: true,
      finishedAt: "2026-01-01T00:00:20.000Z",
    });
    const incomingOlderOk = makeRun({
      model: "b/two",
      promptId: prompts[0].id,
      arm: "A",
      status: "ok",
      ok: true,
      finishedAt: "2026-01-01T00:00:15.000Z",
    });
    const incomingNewerOk = makeRun({
      model: "b/two",
      promptId: prompts[0].id,
      arm: "A",
      status: "ok",
      ok: true,
      finishedAt: "2026-01-01T00:00:25.000Z",
      content: "newer",
    });
    const stale = makeRun({
      model: "a/one",
      promptId: prompts[1].id,
      arm: "B",
      promptSetVersion: "old",
    });

    const merged = mergeRunSets(
      [baseFailed, baseOk],
      [incomingFixed, incomingOlderOk, stale],
      {
        prompts,
        models,
        arms,
        promptSetVersion: PROMPT_SET_VERSION,
      },
    );
    expect(merged.runs).toHaveLength(2);
    expect(merged.added).toBe(0);
    expect(merged.replaced).toBe(1);
    expect(merged.ignored).toBe(2);
    const fixed = merged.runs.find(
      (r) => r.model === "a/one" && r.promptId === prompts[0].id && r.arm === "B",
    );
    expect(fixed?.status).toBe("ok");
    const keptA = merged.runs.find(
      (r) => r.model === "b/two" && r.promptId === prompts[0].id && r.arm === "A",
    );
    expect(keptA?.finishedAt).toBe("2026-01-01T00:00:20.000Z");

    const mergedNewer = mergeRunSets(
      [baseFailed],
      [incomingNewerOk, makeRun({ model: "a/one", promptId: prompts[1].id, arm: "A" })],
      { prompts, models, arms, promptSetVersion: PROMPT_SET_VERSION },
    );
    expect(mergedNewer.added).toBe(2);
    expect(mergedNewer.runs).toHaveLength(3);
    expect(mergedNewer.runs.find((r) => r.model === "b/two")?.content).toBe("newer");
  });
});

describe("error classification & sanitization", () => {
  test("classifies timeout, network, HTTP statuses and retry decisions", () => {
    expect(classifyEvalError({ name: "AbortError", message: "aborted" }).kind).toBe("timeout");
    expect(classifyEvalError({ name: "AbortError", message: "aborted" }).retryable).toBe(true);

    const rate = classifyEvalError({
      status: 429,
      message: "HTTP 429",
      retryAfter: "7",
    });
    expect(rate.kind).toBe("rate_limit");
    expect(rate.retryable).toBe(true);
    expect(rate.retryAfterMs).toBe(7000);

    const rateDefault = classifyEvalError({ status: 429, message: "HTTP 429" });
    expect(rateDefault.retryAfterMs).toBe(5000);

    // Status-first: 4xx other than 429/408 is never retryable even with Retry-After.
    const refused400 = classifyEvalError({
      status: 400,
      message: "HTTP 400",
      retryAfter: "5",
    });
    expect(refused400.kind).toBe("http_4xx");
    expect(refused400.retryable).toBe(false);
    expect(refused400.retryAfterMs).toBeUndefined();

    const rateWithHeader = classifyEvalError({
      status: 429,
      message: "HTTP 429",
      retryAfter: "5",
    });
    expect(rateWithHeader.kind).toBe("rate_limit");
    expect(rateWithHeader.retryable).toBe(true);
    expect(rateWithHeader.retryAfterMs).toBe(5000);

    const serverRetryAfter = classifyEvalError({
      status: 503,
      message: "HTTP 503",
      retryAfter: "2",
    });
    expect(serverRetryAfter.kind).toBe("http_5xx");
    expect(serverRetryAfter.retryable).toBe(true);
    expect(serverRetryAfter.retryAfterMs).toBe(2000);

    const server = classifyEvalError({ status: 502, message: "HTTP 502" });
    expect(server.kind).toBe("http_5xx");
    expect(server.retryable).toBe(true);
    expect(server.status).toBe(502);

    const client = classifyEvalError({ status: 400, message: "HTTP 400" });
    expect(client.kind).toBe("http_4xx");
    expect(client.retryable).toBe(false);

    const network = classifyEvalError({ message: "fetch failed: ECONNREFUSED" });
    expect(network.kind).toBe("network");
    expect(network.retryable).toBe(true);

    const invalid = classifyEvalError({ message: "invalid response: stream closed" });
    expect(invalid.kind).toBe("invalid_response");
    expect(invalid.retryable).toBe(true);

    const empty = classifyEvalError({ message: "empty content" });
    expect(empty.kind).toBe("empty");
    expect(empty.retryable).toBe(false);

    const unknown = classifyEvalError({ message: "something odd" });
    expect(unknown.kind).toBe("unknown");
    expect(unknown.retryable).toBe(false);

    expect(parseRetryAfterMs("2")).toBe(2000);
    expect(parseRetryAfterMs(3)).toBe(3000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });

  test("sanitizes bearer tokens, newlines and length", () => {
    const sanitized = sanitizeErrorText(
      "upstream failed\nAuthorization: Bearer sk-1234567890 secret",
      80,
    );
    expect(sanitized).not.toContain("sk-1234567890");
    expect(sanitized).toContain("Bearer [redacted]");
    expect(sanitized).not.toContain("\n");
    expect(sanitized.length).toBeLessThanOrEqual(81);
  });
});

describe("CLI parsing & prompt selection", () => {
  test("defaults match the full 48 x 5 x 2 run configuration", () => {
    const opts = parseEvalCliArgs([], {});
    expect(opts.out).toBe("docs/qa/eval-results.json");
    expect(opts.concurrency).toBe(4);
    expect(opts.maxTokens).toBe(3500);
    expect(opts.timeoutMs).toBe(120000);
    expect(opts.temperature).toBe(0.3);
    expect(opts.arms).toEqual(["A", "B"]);
    expect(opts.models).toHaveLength(5);
    expect(opts.models.map((m) => m.family)).toEqual([
      "kimi",
      "deepseek",
      "glm",
      "mistral",
      "grok",
    ]);
    expect(opts.models.find((m) => m.family === "mistral")?.temperature).toBeNull();
    expect(opts.models.find((m) => m.family === "deepseek")?.reasoningEffort).toBe("none");
    expect(opts.models.find((m) => m.family === "kimi")?.reasoningEffort).toBe("low");
    expect(opts.baseUrl).toBe("http://127.0.0.1:3425/v1");
    expect(opts.reportOnly).toBe(false);
    expect(opts.resume).toBe(false);
    expect(selectPrompts(opts)).toHaveLength(48);
  });

  test("uses the configured Magpie model pool before the fallback set", () => {
    const opts = parseEvalCliArgs(
      [],
      {
        MAGPIE_BASE_URL: "http://127.0.0.1:3425/v1",
        MAGPIE_MODELS: "zhipu/glm-5.4, workbuddy-ai/deepseek-v4.1-flash-sg, zhipu/glm-5.4",
      },
    );
    expect(opts.models.map((model) => model.id)).toEqual([
      "zhipu/glm-5.4",
      "workbuddy-ai/deepseek-v4.1-flash-sg",
    ]);
    expect(opts.models.map((model) => model.family)).toEqual(["glm", "deepseek"]);
  });

  test("falls back to the primary Magpie model when the pool is empty", () => {
    const opts = parseEvalCliArgs(
      [],
      { MAGPIE_MODELS: " , ", MAGPIE_MODEL: "mistral-vibe/mistral-5-flash" },
    );
    expect(opts.models.map((model) => model.id)).toEqual([
      "mistral-vibe/mistral-5-flash",
    ]);
  });

  test("parses overrides, suites, prompt ids and model resolution", () => {
    const opts = parseEvalCliArgs(
      [
        "--out",
        "/tmp/x.json",
        "--concurrency",
        "5",
        "--models",
        "auto/kimi-k3.2-flash,mistral-vibe/mistral-5-flash,custom/foo",
        "--suite",
        "expressive",
        "--prompt-ids",
        "e3-watch-dimensions,e6-progressive-tax",
        "--arms",
        "B",
        "--max-tokens",
        "4000",
        "--timeout-ms",
        "90000",
        "--temperature",
        "0.2",
        "--resume",
        "--retry-failed",
        "--report-only",
        "--write-report",
        "/tmp/report.md",
        "--iteration-file",
        "/tmp/iter.json",
      ],
      { MAGPIE_BASE_URL: "http://127.0.0.1:9999/v1/" },
    );
    expect(opts.out).toBe("/tmp/x.json");
    expect(opts.concurrency).toBe(5);
    expect(opts.maxTokens).toBe(4000);
    expect(opts.timeoutMs).toBe(90000);
    expect(opts.temperature).toBe(0.2);
    expect(opts.arms).toEqual(["B"]);
    expect(opts.resume).toBe(true);
    expect(opts.retryFailed).toBe(true);
    expect(opts.reportOnly).toBe(true);
    expect(opts.writeReport).toBe("/tmp/report.md");
    expect(opts.iterationFile).toBe("/tmp/iter.json");
    expect(opts.baseUrl).toBe("http://127.0.0.1:9999/v1");
    expect(opts.models.map((m) => m.id)).toEqual([
      "auto/kimi-k3.2-flash",
      "mistral-vibe/mistral-5-flash",
      "custom/foo",
    ]);
    expect(opts.models[2].family).toBe("custom");
    expect(opts.models[2].temperature).toBe(0.3);
    expect(selectPrompts(opts).map((p) => p.id)).toEqual([
      "e3-watch-dimensions",
      "e6-progressive-tax",
    ]);

    const reportDefault = parseEvalCliArgs(["--report-only"], {});
    expect(reportDefault.writeReport).toBe("docs/EVAL-REPORT.md");
    expect(resolveModelConfig("grok/grok-4.7@500k").family).toBe("grok");
  });

  test("rejects invalid flags/suites/prompt ids and limits prompts", () => {
    expect(() => parseEvalCliArgs(["--suite", "bogus"], {})).toThrow();
    expect(() => parseEvalCliArgs(["--concurrency", "0"], {})).toThrow();
    expect(() => parseEvalCliArgs(["--unknown"], {})).toThrow();
    expect(() => parseEvalCliArgs(["--models"], {})).toThrow();
    const opts = parseEvalCliArgs(["--limit", "3"], {});
    expect(selectPrompts(opts)).toHaveLength(3);
    const bad = parseEvalCliArgs(["--prompt-ids", "nope"], {});
    expect(() => selectPrompts(bad)).toThrow();
  });
});

function testMeta() {
  return {
    generatedAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:01:00.000Z",
    baseUrl: "http://127.0.0.1:3425/v1",
    promptSetVersion: PROMPT_SET_VERSION,
    config: {
      temperature: 0.3,
      maxTokens: 3500,
      timeoutMs: 120000,
      concurrency: 4,
      arms: ["A", "B"],
      models: DEFAULT_EVAL_MODELS.map((m) => ({ ...m })),
      promptCount: 48,
    },
  };
}

describe("concurrency-safe persist (MEDIUM 1)", () => {
  test("mergeWithDisk unions disjoint cells and prefers ok/newest per cell", () => {
    const diskOk = makeRun({
      model: "a/one",
      promptId: EVAL_PROMPTS[0].id,
      arm: "A",
      status: "ok",
      ok: true,
      finishedAt: "2026-01-01T00:00:10.000Z",
    });
    const incomingFailedNewer = makeRun({
      model: "a/one",
      promptId: EVAL_PROMPTS[0].id,
      arm: "A",
      status: "error",
      ok: false,
      finishedAt: "2026-01-01T00:00:20.000Z",
    });
    const diskOther = makeRun({
      model: "b/two",
      promptId: EVAL_PROMPTS[1].id,
      arm: "B",
      finishedAt: "2026-01-01T00:00:05.000Z",
    });
    const incomingOther = makeRun({
      model: "b/two",
      promptId: EVAL_PROMPTS[1].id,
      arm: "B",
      finishedAt: "2026-01-01T00:00:06.000Z",
      content: "newer",
    });
    const incomingNew = makeRun({
      model: "c/three",
      promptId: EVAL_PROMPTS[2].id,
      arm: "A",
    });
    const merged = mergeWithDisk(
      [diskOk, diskOther],
      [incomingFailedNewer, incomingOther, incomingNew],
    );
    expect(merged).toHaveLength(3);
    const same = merged.find(
      (r) => r.model === "a/one" && r.promptId === EVAL_PROMPTS[0].id && r.arm === "A",
    );
    expect(same?.status).toBe("ok");
    const updated = merged.find((r) => r.model === "b/two");
    expect(updated?.content).toBe("newer");
    expect(merged.some((r) => r.model === "c/three")).toBe(true);
  });

  test("interleaved writes from two simulated processes keep the union and valid JSON", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "iui-eval-persist-"));
    try {
      const out = path.join(dir, "results.json");
      const meta = testMeta();
      const pA1 = makeRun({
        model: "proc/a",
        family: "a",
        promptId: EVAL_PROMPTS[0].id,
        arm: "A",
        finishedAt: "2026-01-01T00:00:01.000Z",
      });
      const pA2 = makeRun({
        model: "proc/a",
        family: "a",
        promptId: EVAL_PROMPTS[0].id,
        arm: "B",
        finishedAt: "2026-01-01T00:00:02.000Z",
      });
      const pB1 = makeRun({
        model: "proc/b",
        family: "b",
        promptId: EVAL_PROMPTS[1].id,
        arm: "A",
        finishedAt: "2026-01-01T00:00:03.000Z",
      });
      const pB2 = makeRun({
        model: "proc/b",
        family: "b",
        promptId: EVAL_PROMPTS[1].id,
        arm: "B",
        finishedAt: "2026-01-01T00:00:04.000Z",
      });

      // Interleaved process writes: A1, B1, A2, B2 (each process only knows its own set).
      await persistRunsToFile(out, [pA1], meta, { lock: true });
      await persistRunsToFile(out, [pB1], meta, { lock: true });
      await persistRunsToFile(out, [pA2], meta, { lock: true });
      await persistRunsToFile(out, [pB2], meta, { lock: true });

      const parsed = JSON.parse(readFileSync(out, "utf8"));
      expect(parsed.schema).toBe("iui-eval-results/1");
      expect(parsed.runs).toHaveLength(4);
      const keys = new Set(
        parsed.runs.map(
          (r: EvalRunResult) => `${r.model}|${r.promptId}|${r.arm}`,
        ),
      );
      expect(keys.size).toBe(4);
      expect(parsed.summary.totalRuns).toBe(4);
      expect(existsSync(`${out}.lock`)).toBe(false);

      // Truly concurrent writes from two disjoint run sets.
      const out2 = path.join(dir, "results2.json");
      await Promise.all([
        persistRunsToFile(out2, [pA1, pA2], meta, { lock: true }),
        persistRunsToFile(out2, [pB1, pB2], meta, { lock: true }),
      ]);
      const parsed2 = JSON.parse(readFileSync(out2, "utf8"));
      expect(parsed2.runs).toHaveLength(4);
      const keys2 = new Set(
        parsed2.runs.map(
          (r: EvalRunResult) => `${r.model}|${r.promptId}|${r.arm}`,
        ),
      );
      expect(keys2.size).toBe(4);
      expect(existsSync(`${out2}.lock`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale lock with a dead pid is removed and write proceeds", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "iui-eval-lock-"));
    try {
      const out = path.join(dir, "results.json");
      const lock = `${out}.lock`;
      writeFileSync(
        lock,
        JSON.stringify({ pid: 99999999, createdAt: "2020-01-01T00:00:00.000Z" }),
      );
      const old = new Date(Date.now() - 10 * 60_000);
      utimesSync(lock, old, old);
      const run = makeRun({ model: "proc/a", promptId: EVAL_PROMPTS[0].id });
      const result = await persistRunsToFile(out, [run], testMeta(), {
        lock: true,
        staleLockMs: 10,
        lockTimeoutMs: 1000,
        lockRetryMs: 5,
      });
      expect(result.runs).toHaveLength(1);
      expect(existsSync(lock)).toBe(false);
      const parsed = JSON.parse(readFileSync(out, "utf8"));
      expect(parsed.runs).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("merge-from / planRunsForExecution (MEDIUM 2)", () => {
  test("non-resume seeds merged runs and final file contains merged + new cells", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "iui-eval-merge-"));
    try {
      const out = path.join(dir, "target.json");
      const meta = testMeta();
      const mergedPrompt = EVAL_PROMPTS[5];
      const mergedRunA = makeRun({
        model: "merged/one",
        family: "merged",
        suite: mergedPrompt.suite,
        promptId: mergedPrompt.id,
        category: mergedPrompt.category,
        arm: "A",
      });
      const mergedRunB = makeRun({
        model: "merged/one",
        family: "merged",
        suite: mergedPrompt.suite,
        promptId: mergedPrompt.id,
        category: mergedPrompt.category,
        arm: "B",
      });
      // Simulate `--merge-from other.json --limit 1` (selected first prompt only).
      const selectedPrompts = [EVAL_PROMPTS[0]];
      const selectedModels = [
        { id: "new/two", family: "new", temperature: 0.3 },
      ];
      const arms: Array<"A" | "B"> = ["A", "B"];
      const plan = planRunsForExecution({
        selectedPrompts,
        selectedModels,
        arms,
        existingRuns: [mergedRunA, mergedRunB],
        resume: false,
        retryFailed: false,
        promptSetVersion: PROMPT_SET_VERSION,
      });
      expect(plan.resultsByKey.size).toBe(2);
      expect(plan.pendingCells).toHaveLength(2);
      expect(
        plan.resultsByKey.has(
          runKey("merged/one", mergedPrompt.id, "A"),
        ),
      ).toBe(true);

      // Mock executor for the selected cells (no network).
      for (const cell of plan.pendingCells) {
        plan.resultsByKey.set(
          runKey(cell.model.id, cell.prompt.id, cell.arm),
          makeRun({
            model: cell.model.id,
            family: cell.model.family,
            suite: cell.prompt.suite,
            promptId: cell.prompt.id,
            category: cell.prompt.category,
            arm: cell.arm,
          }),
        );
      }
      const persisted = await persistRunsToFile(
        out,
        [...plan.resultsByKey.values()],
        meta,
      );
      expect(persisted.runs).toHaveLength(4);
      const parsed = JSON.parse(readFileSync(out, "utf8"));
      expect(parsed.runs).toHaveLength(4);
      const keys = new Set(
        parsed.runs.map(
          (r: EvalRunResult) => `${r.model}|${r.promptId}|${r.arm}`,
        ),
      );
      expect(keys.size).toBe(4);
      expect(keys.has(`merged/one|${mergedPrompt.id}|A`)).toBe(true);
      expect(keys.has(`merged/one|${mergedPrompt.id}|B`)).toBe(true);
      expect(keys.has(`new/two|${EVAL_PROMPTS[0].id}|A`)).toBe(true);
      expect(keys.has(`new/two|${EVAL_PROMPTS[0].id}|B`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-resume seeding ignores stale prompt-set versions", () => {
    const stale = makeRun({
      model: "old/one",
      promptId: EVAL_PROMPTS[0].id,
      promptSetVersion: "old-version",
    });
    const valid = makeRun({ model: "new/one", promptId: EVAL_PROMPTS[0].id });
    const plan = planRunsForExecution({
      selectedPrompts: [EVAL_PROMPTS[0]],
      selectedModels: [{ id: "m/x", family: "x", temperature: 0.3 }],
      arms: ["B"],
      existingRuns: [stale, valid],
      resume: false,
      retryFailed: false,
      promptSetVersion: PROMPT_SET_VERSION,
    });
    expect(plan.resultsByKey.size).toBe(1);
    expect(plan.resultsByKey.has(runKey("old/one", EVAL_PROMPTS[0].id, "B"))).toBe(false);
    expect(plan.resultsByKey.has(runKey("new/one", EVAL_PROMPTS[0].id, "B"))).toBe(true);
  });
});

describe("numeric helpers", () => {
  test("numericStats median/mean/p95 on known values", () => {
    const stats = numericStats([10, 20, 30, 40, 50]);
    expect(stats.n).toBe(5);
    expect(stats.mean).toBe(30);
    expect(stats.median).toBe(30);
    expect(stats.min).toBe(10);
    expect(stats.max).toBe(50);
    const even = numericStats([1, 2, 3, 4]);
    expect(even.median).toBe(2.5);
    expect(numericStats([null, undefined])).toEqual({
      n: 0,
      mean: null,
      median: null,
      p95: null,
      min: null,
      max: null,
    });
  });
});
