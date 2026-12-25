/**
 * Deterministic host 5K pace history source tool (SPEC §8.3 scenario 3; IU-034).
 *
 * Source registration name: `pace.history`.
 *
 * Arguments (plain JSON evaluated by the scheduler):
 * - `{ limit?: number }` — optional integer 1..8; returns the most recent
 *   `limit` runs (default 8). Omitted/null args return all 8 runs.
 *
 * Return JSON (Chart-friendly: the `data` array is directly normalized by the
 * built-in `Chart` component, which reads `label` for x and numeric `pace`
 * (min/km) for y):
 * ```ts
 * {
 *   data: Array<{
 *     label: string,      // "Run 1" .. "Run 8" (oldest -> newest)
 *     pace: number,       // min/km (e.g. 5.42), Chart y value
 *     paceSec: number,    // seconds per km (e.g. 325)
 *     paceText: string,   // "5:25"
 *     distanceKm: number, // 5
 *   }>,
 *   count: number,
 *   distanceKm: number, // 5
 *   unit: "min/km",
 *   averagePace: number,
 *   averagePaceSec: number,
 *   averagePaceText: string,
 *   fastestPace: number,
 *   fastestPaceText: string,
 * }
 * ```
 *
 * The dataset is a curated, realistic 5K training log owned by the host, so
 * the tool is deterministic and works offline. Invalid arguments throw the
 * scheduler-allowlisted `"Invalid source arguments"` error.
 */

import type { ToolDef } from "./types.ts";

export const PACE_TOOL_NAME = "pace.history";
export const PACE_TOOL_TIMEOUT_MS = 4000;
export const PACE_DEFAULT_LIMIT = 8;
export const PACE_MAX_LIMIT = 8;
export const PACE_DISTANCE_KM = 5;

export interface PaceRun {
  label: string;
  /** Minutes per kilometre (Chart y value). */
  pace: number;
  /** Seconds per kilometre. */
  paceSec: number;
  /** Human-readable mm:ss per kilometre. */
  paceText: string;
  distanceKm: number;
}

export interface PaceHistoryResult {
  data: PaceRun[];
  count: number;
  distanceKm: number;
  unit: "min/km";
  averagePace: number;
  averagePaceSec: number;
  averagePaceText: string;
  fastestPace: number;
  fastestPaceText: string;
}

export interface PaceToolOptions {
  /** Dataset override for tests; defaults to the curated 8-run 5K log. */
  runs?: readonly PaceRun[];
  /** Tool timeout surfaced to the scheduler (ms). */
  timeoutMs?: number;
}

function formatPace(totalSeconds: number): string {
  const rounded = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function roundHundredth(value: number): number {
  return Math.round(value * 100) / 100;
}

function makeRun(index: number, pace: number): PaceRun {
  const paceSec = Math.round(pace * 60);
  return {
    label: `Run ${index + 1}`,
    pace,
    paceSec,
    paceText: formatPace(paceSec),
    distanceKm: PACE_DISTANCE_KM,
  };
}

/** Curated, deterministic 8-run 5K training log (oldest -> newest). */
export const DEFAULT_PACE_RUNS: readonly PaceRun[] = Object.freeze([
  makeRun(0, 5.42),
  makeRun(1, 5.31),
  makeRun(2, 5.25),
  makeRun(3, 5.18),
  makeRun(4, 5.12),
  makeRun(5, 5.08),
  makeRun(6, 4.99),
  makeRun(7, 4.95),
]);

function parseLimit(args: unknown): number {
  if (args === undefined || args === null) return PACE_DEFAULT_LIMIT;
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid source arguments");
  }
  const record = args as Record<string, unknown>;
  const raw = record.limit;
  if (raw === undefined) return PACE_DEFAULT_LIMIT;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 1 ||
    raw > PACE_MAX_LIMIT
  ) {
    throw new Error("Invalid source arguments");
  }
  return raw;
}

function summarize(runs: readonly PaceRun[]): PaceHistoryResult {
  const selected = runs.slice(Math.max(0, runs.length - PACE_DEFAULT_LIMIT));
  let sumPace = 0;
  let sumSec = 0;
  let fastest = selected[0];
  for (const run of selected) {
    sumPace += run.pace;
    sumSec += run.paceSec;
    if (run.pace < fastest.pace) fastest = run;
  }
  const count = selected.length;
  const averagePace = roundHundredth(sumPace / count);
  const averagePaceSec = Math.round(sumSec / count);
  return {
    data: selected.map((run) => ({ ...run })),
    count,
    distanceKm: PACE_DISTANCE_KM,
    unit: "min/km",
    averagePace,
    averagePaceSec,
    averagePaceText: formatPace(averagePaceSec),
    fastestPace: fastest.pace,
    fastestPaceText: fastest.paceText,
  };
}

export function createPaceTool(options: PaceToolOptions = {}): ToolDef {
  const runs =
    Array.isArray(options.runs) && options.runs.length > 0
      ? options.runs
      : DEFAULT_PACE_RUNS;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : PACE_TOOL_TIMEOUT_MS;
  return {
    description:
      "Return the host 5K training log as Chart-ready rows (label + pace in min/km) plus averagePace and fastestPace summary fields.",
    args: {
      limit: "number (optional 1..8 most recent runs; default 8)",
    },
    timeoutMs,
    run: (args: unknown): PaceHistoryResult => {
      const limit = parseLimit(args);
      const source = runs.slice(Math.max(0, runs.length - PACE_MAX_LIMIT));
      return summarize(source.slice(Math.max(0, source.length - limit)));
    },
  };
}

export const paceTool: ToolDef = createPaceTool();
