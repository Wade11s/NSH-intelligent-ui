import { describe, expect, test } from "bun:test";
import {
  createPaceTool,
  DEFAULT_PACE_RUNS,
  paceTool,
  PACE_DEFAULT_LIMIT,
  PACE_DISTANCE_KM,
  PACE_MAX_LIMIT,
  PACE_TOOL_NAME,
  PACE_TOOL_TIMEOUT_MS,
  type PaceHistoryResult,
} from "./pace.ts";
import { serverTools } from "./index.ts";
import { buildPromptTools, sanitizeToolError } from "../scheduler.ts";
import { checkAnswer } from "../../src/prompt/check.ts";

function makeCtx() {
  return {
    signal: new AbortController().signal,
    id: "pace",
    source: PACE_TOOL_NAME,
  };
}

describe("pace.history tool (offline, deterministic host dataset)", () => {
  test("default args return all eight runs in Chart-ready shape with summary", async () => {
    const tool = createPaceTool();
    const result = (await tool.run({}, makeCtx())) as PaceHistoryResult;
    expect(result.count).toBe(8);
    expect(result.data).toHaveLength(8);
    expect(result.distanceKm).toBe(5);
    expect(result.unit).toBe("min/km");
    expect(result.data[0]).toEqual({
      label: "Run 1",
      pace: 5.42,
      paceSec: 325,
      paceText: "5:25",
      distanceKm: 5,
    });
    expect(result.data[7]).toEqual({
      label: "Run 8",
      pace: 4.95,
      paceSec: 297,
      paceText: "4:57",
      distanceKm: 5,
    });
    // Chart normalizer reads `label` and numeric `pace`.
    for (const row of result.data) {
      expect(typeof row.label).toBe("string");
      expect(typeof row.pace).toBe("number");
      expect(Number.isFinite(row.pace)).toBe(true);
    }
    expect(result.averagePace).toBeCloseTo(5.16, 2);
    expect(result.averagePaceSec).toBe(310);
    expect(result.averagePaceText).toBe("5:10");
    expect(result.fastestPace).toBe(4.95);
    expect(result.fastestPaceText).toBe("4:57");
  });

  test("missing/undefined/null args and empty object default to eight runs", async () => {
    const tool = createPaceTool();
    for (const args of [undefined, null, {}]) {
      const result = (await tool.run(args, makeCtx())) as PaceHistoryResult;
      expect(result.count).toBe(8);
      expect(result.data.map((run) => run.label)).toEqual(
        DEFAULT_PACE_RUNS.map((run) => run.label),
      );
    }
  });

  test("limit returns the most recent N runs (oldest -> newest)", async () => {
    const tool = createPaceTool();
    const three = (await tool.run({ limit: 3 }, makeCtx())) as PaceHistoryResult;
    expect(three.count).toBe(3);
    expect(three.data.map((run) => run.label)).toEqual([
      "Run 6",
      "Run 7",
      "Run 8",
    ]);
    expect(three.data.map((run) => run.pace)).toEqual([5.08, 4.99, 4.95]);
    expect(three.fastestPace).toBe(4.95);
    expect(three.averagePace).toBeCloseTo(5.01, 2);

    const one = (await tool.run({ limit: 1 }, makeCtx())) as PaceHistoryResult;
    expect(one.data).toHaveLength(1);
    expect(one.data[0].label).toBe("Run 8");
    expect(one.averagePace).toBe(4.95);
  });

  test("invalid arguments throw the scheduler-allowlisted error without I/O", async () => {
    const tool = createPaceTool();
    const invalid: unknown[] = [
      "8",
      8,
      [],
      { limit: 0 },
      { limit: -1 },
      { limit: 9 },
      { limit: 1.5 },
      { limit: "3" },
      { limit: Number.NaN },
      { limit: Number.POSITIVE_INFINITY },
    ];
    for (const args of invalid) {
      let message = "";
      try {
        await tool.run(args, makeCtx());
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toBe("Invalid source arguments");
      expect(sanitizeToolError(new Error(message))).toBe(
        "Invalid source arguments",
      );
    }
  });

  test("tool metadata, timeout, exports and registration are wired", () => {
    expect(PACE_TOOL_NAME).toBe("pace.history");
    expect(PACE_DEFAULT_LIMIT).toBe(8);
    expect(PACE_MAX_LIMIT).toBe(8);
    expect(PACE_DISTANCE_KM).toBe(5);
    expect(PACE_TOOL_TIMEOUT_MS).toBe(4000);
    expect(paceTool.timeoutMs).toBe(4000);
    expect(paceTool.description).toContain("5K");
    expect(serverTools[PACE_TOOL_NAME]).toBe(paceTool);
    expect(Object.keys(serverTools).sort()).toEqual([
      "image.search",
      "pace.history",
      "weather.forecast",
    ]);
    const promptTools = buildPromptTools(serverTools);
    const paceSpec = promptTools.find((spec) => spec.name === "pace.history");
    expect(paceSpec).toBeDefined();
    expect(paceSpec!.description).toContain("Chart-ready");
    expect(JSON.stringify(paceSpec!.args)).toContain("limit");
  });

  test("deterministic across calls and does not mutate the shared dataset", async () => {
    const tool = createPaceTool();
    const first = (await tool.run({ limit: 4 }, makeCtx())) as PaceHistoryResult;
    first.data[0].pace = 99;
    const second = (await tool.run({ limit: 4 }, makeCtx())) as PaceHistoryResult;
    expect(second.data[0].pace).toBe(5.12);
    expect(DEFAULT_PACE_RUNS[4].pace).toBe(5.12);
  });

  test("Chart source tag with pace.history passes checkAnswer and resolves rows", async () => {
    const markdown =
      '<Chart id="pace" type="line" source="pace.history" args={{}} title="Last eight 5K paces" xLabel="Run" yLabel="Pace (min/km)" emptyText="No run data yet." />';
    const result = checkAnswer(markdown, {
      tools: { [PACE_TOOL_NAME]: {} },
    });
    expect(result.stats.valid).toBe(true);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(result.plans.map((plan) => plan.key)).toEqual(["pace"]);

    const payload = (await paceTool.run({}, makeCtx())) as PaceHistoryResult;
    expect(Array.isArray(payload.data)).toBe(true);
    expect(payload.data.length).toBe(8);
    expect(payload.data[0]).toHaveProperty("label");
    expect(payload.data[0]).toHaveProperty("pace");
  });
});
