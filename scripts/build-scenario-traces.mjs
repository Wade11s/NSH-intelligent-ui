#!/usr/bin/env bun
/**
 * Deterministically convert curated scenario replay traces
 * (tests/traces/scenario-*.jsonl) into the pure TS module
 * lab/scenario-traces-data.ts so `nsh test` (QuickJS, no fs) can import them.
 *
 * Usage:
 *   bun scripts/build-scenario-traces.mjs          # regenerate the TS module
 *   bun scripts/build-scenario-traces.mjs --check  # verify it is in sync
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const OUT = path.join(ROOT, "lab", "scenario-traces-data.ts");

const FILES = [
  ["weather-compare", "scenario-1-weather-compare.jsonl"],
  ["bagel-scaling", "scenario-2-bagel-scaling.jsonl"],
  ["pace-5k", "scenario-3-pace-5k.jsonl"],
  ["draft-diff", "scenario-4-draft-diff.jsonl"],
  ["quiz-form", "scenario-5a-quiz-form.jsonl"],
  ["chit-chat", "scenario-5b-chit-chat.jsonl"],
  ["image-search", "scenario-6-image-search.jsonl"],
  ["custom-primitive", "scenario-7-custom-primitive.jsonl"],
];

function loadTrace(file) {
  const full = path.join(ROOT, "tests", "traces", file);
  const text = readFileSync(full, "utf8");
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const parsed = lines.map((line) => JSON.parse(line));
  const header = parsed[0];
  if (header === null || typeof header !== "object" || header.type !== "trace.header") {
    throw new Error(`${file}: first line must be a trace.header`);
  }
  const entries = parsed.slice(1);
  let lastT = -1;
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") {
      throw new Error(`${file}: entry must be an object`);
    }
    if (typeof entry.t !== "number" || !Number.isFinite(entry.t) || entry.t < 0) {
      throw new Error(`${file}: entry missing non-negative t`);
    }
    if (entry.t < lastT) {
      throw new Error(`${file}: entries are not sorted by non-decreasing t`);
    }
    lastT = entry.t;
  }
  return { header, entries };
}

function build() {
  const traces = {};
  for (const [id, file] of FILES) {
    traces[id] = loadTrace(file);
  }
  const chunks = [];
  chunks.push("/**");
  chunks.push(" * GENERATED FILE — do not edit by hand.");
  chunks.push(" * Source: tests/traces/scenario-*.jsonl");
  chunks.push(" * Regenerate with: bun scripts/build-scenario-traces.mjs");
  chunks.push(" * Verify with:     bun scripts/build-scenario-traces.mjs --check");
  chunks.push(" */");
  chunks.push("");
  chunks.push("export interface ScenarioTraceEntry {");
  chunks.push("  t: number;");
  chunks.push("  type: string;");
  chunks.push("  [key: string]: unknown;");
  chunks.push("}");
  chunks.push("");
  chunks.push("export interface ScenarioTraceHeader {");
  chunks.push("  type: \"trace.header\";");
  chunks.push("  version: number;");
  chunks.push("  prompt: string;");
  chunks.push("  model: string;");
  chunks.push("  mode: string;");
  chunks.push("  id: string;");
  chunks.push("  [key: string]: unknown;");
  chunks.push("}");
  chunks.push("");
  chunks.push("export interface ScenarioTraceData {");
  chunks.push("  header: ScenarioTraceHeader;");
  chunks.push("  entries: ScenarioTraceEntry[];");
  chunks.push("}");
  chunks.push("");
  chunks.push("export const SCENARIO_TRACE_DATA: Record<string, ScenarioTraceData> = ");
  chunks.push(JSON.stringify(traces, null, 2) + ";");
  chunks.push("");
  chunks.push("export const SCENARIO_TRACE_IDS: string[] = Object.keys(SCENARIO_TRACE_DATA);");
  chunks.push("");
  return chunks.join("\n");
}

const check = process.argv.includes("--check");
const content = build();
if (check) {
  if (!existsSync(OUT)) {
    console.error(`[build-scenario-traces] missing ${OUT}`);
    process.exit(1);
  }
  const current = readFileSync(OUT, "utf8");
  if (current !== content) {
    console.error(
      "[build-scenario-traces] lab/scenario-traces-data.ts is out of sync with tests/traces/scenario-*.jsonl; run: bun scripts/build-scenario-traces.mjs",
    );
    process.exit(1);
  }
  console.log(
    `[build-scenario-traces] OK (${FILES.length} traces, ${Buffer.byteLength(content)} bytes)`,
  );
} else {
  writeFileSync(OUT, content, "utf8");
  console.log(
    `[build-scenario-traces] wrote lab/scenario-traces-data.ts (${FILES.length} traces, ${Buffer.byteLength(content)} bytes)`,
  );
}
