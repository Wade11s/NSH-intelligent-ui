import { describe, expect, test } from "bun:test";
import { AnswerCompilerPass, runCompilerPass } from "./compiler-pass.ts";

const SOURCE_ANSWER =
  'Hi <Stat id="temp" label="Temperature" source="weather.forecast" args={{ city: "Seattle" }} value={data.temperature} /> done';

describe("AnswerCompilerPass", () => {
  test("feed emits each completed source tag once, with id/source/args", () => {
    const pass = new AnswerCompilerPass();
    const first = pass.feed('Hi <Stat id="temp" lab');
    expect(first.sourceTags).toEqual([]);
    const second = pass.feed(
      'el="Temperature" source="weather.forecast" args={{ city: "Seattle" }} value={data.temperature} /> done',
    );
    expect(second.sourceTags.length).toBe(1);
    const event = second.sourceTags[0];
    expect(event.id).toBe("temp");
    expect(event.component).toBe("Stat");
    expect(event.source).toBe("weather.forecast");
    expect(event.argsRaw).toBe('{ city: "Seattle" }');
    expect(event.argsAst).toBeDefined();
    expect(event.serverSafe).toBe(true);
    expect(event.plan.key).toBe("temp");
    // Further feeds do not re-emit the same tag.
    expect(pass.feed(" more").sourceTags).toEqual([]);
    expect(pass.text).toBe(SOURCE_ANSWER + " more");
  });

  test("source without a valid id is not emitted as an early trigger", () => {
    const pass = new AnswerCompilerPass();
    const feed = pass.feed(
      '<Stat label="Temperature" source="weather.forecast" value={data.temperature} />',
    );
    expect(feed.sourceTags).toEqual([]);
    const result = pass.finish();
    expect(result.diagnostics.some((d) => d.code === "W_SOURCE_NO_ID")).toBe(true);
  });

  test("serverSafe is false for runtime state/data refs and dynamic identifiers", () => {
    const statePass = new AnswerCompilerPass();
    const stateEvent = statePass.feed(
      '<Stat id="s" label="T" source="weather" args={{ city: state.city }} value={data.temperature} />',
    ).sourceTags[0];
    expect(stateEvent.serverSafe).toBe(false);

    const dataPass = new AnswerCompilerPass();
    const dataEvent = dataPass.feed(
      '<Stat id="d" label="T" source="weather" args={{ city: data.city }} value={data.temperature} />',
    ).sourceTags[0];
    expect(dataEvent.serverSafe).toBe(false);

    const noArgsPass = new AnswerCompilerPass();
    const noArgsEvent = noArgsPass.feed(
      '<Stat id="n" label="T" source="weather" value={data.temperature} />',
    ).sourceTags[0];
    expect(noArgsEvent.serverSafe).toBe(true);

    const pureCallPass = new AnswerCompilerPass();
    const pureCallEvent = pureCallPass.feed(
      '<Stat id="p" label="T" source="weather" args={{ n: round(2.5) }} value={data.temperature} />',
    ).sourceTags[0];
    expect(pureCallEvent.serverSafe).toBe(true);

    const freeIdPass = new AnswerCompilerPass();
    const freeIdEvent = freeIdPass.feed(
      '<Stat id="f" label="T" source="weather" args={{ n: mystery }} value={data.temperature} />',
    ).sourceTags[0];
    expect(freeIdEvent.serverSafe).toBe(false);
  });

  test("finish always runs checkAnswer even for plain Markdown", () => {
    const pass = new AnswerCompilerPass();
    pass.feed("Plain **Markdown** answer.");
    const result = pass.finish();
    expect(result.plans).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.stats.valid).toBe(true);
    expect(result.stats.chars).toBe("Plain **Markdown** answer.".length);
    expect(result.stats.tags).toBe(0);
  });

  test("valid logic block + Canvas parses cleanly", () => {
    const markdown = [
      "```logic",
      "function drawDemo(w, h) {",
      '  clear("background");',
      '  rect(0, 0, w, h, { fill: "card", stroke: "border", strokeWidth: 1 });',
      "}",
      "```",
      "",
      '<Canvas draw="drawDemo" label="Demo" height={180} />',
    ].join("\n");
    const result = runCompilerPass(markdown);
    expect(result.stats.valid).toBe(true);
    expect(result.stats.logicBlocks).toBe(1);
    expect(result.stats.logicFunctions).toBe(1);
    expect(result.diagnostics.map((d) => d.code)).not.toContain("E_LOGIC_PARSE");
  });

  test("malformed logic produces E_LOGIC_PARSE; bad Canvas draw produces W_CANVAS_INVALID", () => {
    const badLogic = ["```logic", "function broken( {", "}"] .concat(["```"]).join("\n");
    const logicResult = runCompilerPass(badLogic);
    expect(logicResult.stats.valid).toBe(false);
    expect(logicResult.diagnostics.map((d) => d.code)).toContain("E_LOGIC_PARSE");

    const badCanvas = [
      "```logic",
      "function drawDemo(w, h) {",
      '  clear("background");',
      "}",
      "```",
      "",
      '<Canvas draw="missingDraw" label="Demo" />',
    ].join("\n");
    const canvasResult = runCompilerPass(badCanvas);
    expect(canvasResult.diagnostics.map((d) => d.code)).toContain("W_CANVAS_INVALID");
    // Warning-only: stats.valid remains true.
    expect(canvasResult.stats.valid).toBe(true);
  });

  test("finish preserves E_ANSWER_TOO_LARGE and stats.truncated after StreamLexer caps retained text", () => {
    const pass = new AnswerCompilerPass({ maxAnswerChars: 100 });
    pass.feed("Hello " + "x".repeat(500));
    expect(pass.text.length).toBeLessThanOrEqual(100);
    const result = pass.finish();
    expect(result.stats.truncated).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "E_ANSWER_TOO_LARGE")).toBe(true);
    expect(result.stats.valid).toBe(false);
    expect(result.stats.chars).toBe(506);
    expect(result.stats.diagnostics.retained).toBe(result.diagnostics.length);
    expect(result.stats.diagnostics.total).toBeGreaterThanOrEqual(
      result.stats.diagnostics.retained,
    );
  });

  test("tools option validates source names", () => {
    const result = runCompilerPass(SOURCE_ANSWER, { tools: ["other.tool"] });
    expect(result.diagnostics.map((d) => d.code)).toContain("W_UNKNOWN_TOOL");
    const ok = runCompilerPass(SOURCE_ANSWER, {
      tools: ["weather.forecast"],
    });
    expect(ok.diagnostics.map((d) => d.code)).not.toContain("W_UNKNOWN_TOOL");
  });
});
