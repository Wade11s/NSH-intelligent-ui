#!/usr/bin/env bun
/**
 * Multi-model evaluation harness for IUI vs an inline HTML/JS baseline
 * (Issue #23 / IU-040, SPEC §8.4).
 *
 * Usage:
 *   bun server/eval.ts [options]
 *
 * Options:
 *   --out <path>            Results JSON path (default: docs/qa/eval-results.json)
 *   --models <id1,id2>      Model ids (default: MAGPIE_MODELS, then MAGPIE_MODEL, then the fallback set)
 *   --limit <N>             Limit selected prompts to the first N
 *   --suite <name>          standard-ui | plain-text | adversarial | expressive
 *   --prompt-ids <ids>      Comma-separated prompt ids (subset of the corpus)
 *   --arms <A,B>            Arms to run (default: A,B; A=HTML baseline, B=IUI)
 *   --max-tokens <N>        max_tokens per request (default: 3500)
 *   --timeout-ms <N>        Per-attempt timeout (default: 120000)
 *   --temperature <x>       Temperature for providers that accept it (default: 0.3)
 *   --concurrency <N>       Parallel requests (default: 4)
 *   --base-url <url>        Magpie base URL (default: env MAGPIE_BASE_URL or loopback)
 *   --resume                Keep compatible completed runs from --out and run only missing/failed
 *   --retry-failed          With --resume, also rerun previously failed/empty runs
 *   --merge-from <path>     Merge runs from another results JSON before planning resume
 *   --iteration-file <path> JSON with EvalIterationMeta to embed in meta.iteration
 *   --report-only           Do not call any model; recompute summary and write report
 *   --write-report <path>   Write the Markdown report (report-only default: docs/EVAL-REPORT.md)
 *
 * The module is import-safe: network execution only happens under import.meta.main.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { buildSystemPrompt, builtinSpecs } from "../src/prompt/index.tsx";
import { StreamLexer } from "../src/stream/stream-lexer.ts";
import { UpstreamSseParser } from "./lib/upstream-sse.ts";
import {
  BASELINE_ARM_SYSTEM_PROMPT,
  EVAL_PROMPTS,
  EVAL_PROMPT_COUNTS,
  EVAL_PROMPT_TOOLS,
  EVAL_SUITES,
  PROMPT_SET_VERSION,
  type EvalPrompt,
  type EvalSuite,
} from "./eval-prompts.ts";
import {
  analyzeHtmlRun,
  analyzePromptRun,
  buildEvalSummary,
  classifyEvalError,
  firstInteractivePlan,
  htmlHasInteractiveBoundary,
  mergeRunSets,
  parseMagpieEventData,
  planResumeRuns,
  renderEvalReportMarkdown,
  runKey,
  sanitizeErrorText,
  utf8ByteLength,
  type EvalArm,
  type EvalErrorInfo,
  type EvalIterationMeta,
  type EvalModelConfig,
  type EvalResultsFile,
  type EvalRunResult,
  type EvalRunStatus,
  type EvalRunUsage,
  type MagpieUsage,
} from "./eval-metrics.ts";

// ---------------------------------------------------------------------------
// Default model configuration
// ---------------------------------------------------------------------------

/**
 * Fallback 5-family configuration used only when neither MAGPIE_MODELS nor
 * MAGPIE_MODEL is configured. When either environment variable is present, the
 * evaluation uses those model IDs verbatim so the report and test run cannot
 * silently switch to a different model family.
 */
export const DEFAULT_EVAL_MODELS: readonly EvalModelConfig[] = Object.freeze([
  Object.freeze({
    id: "auto/kimi-k3.2-flash",
    family: "kimi",
    temperature: 0.3,
    reasoningEffort: "low",
  }),
  Object.freeze({
    id: "workbuddy-ai/deepseek-v4.1-flash-sg",
    family: "deepseek",
    temperature: 0.3,
    reasoningEffort: "none",
  }),
  Object.freeze({
    id: "zhipu/glm-5.4",
    family: "glm",
    temperature: 0.3,
    reasoningEffort: "low",
  }),
  Object.freeze({
    id: "mistral-vibe/mistral-5-flash",
    family: "mistral",
    temperature: null,
    reasoningEffort: "low",
  }),
  Object.freeze({
    id: "grok/grok-4.7@500k",
    family: "grok",
    temperature: 0.3,
    reasoningEffort: "low",
  }),
]);

export const DEFAULT_MODEL_NOTES: ReadonlyArray<{
  family: string;
  requestedId?: string;
  usedId: string;
  note: string;
}> = Object.freeze([
  Object.freeze({
    family: "kimi",
    requestedId: "workbuddy/kimi-k3.2-flash",
    usedId: "auto/kimi-k3.2-flash",
    note: "Original workbuddy/kimi-k3.2-flash returned provider HTTP 401 (WorkBuddy account held signed out) at execution time; substituted the working same-family auto routing group model.",
  }),
  Object.freeze({
    family: "deepseek",
    requestedId: "workbuddy/deepseek-v4.1-flash",
    usedId: "workbuddy-ai/deepseek-v4.1-flash-sg",
    note: "Original workbuddy/deepseek-v4.1-flash returned provider HTTP 401 (WorkBuddy account held signed out) at execution time; substituted the working same-family workbuddy-ai model.",
  }),
  Object.freeze({
    family: "glm",
    usedId: "zhipu/glm-5.4",
    note: "No substitution; max_tokens 3500 used so reasoning does not starve content.",
  }),
  Object.freeze({
    family: "mistral",
    usedId: "mistral-vibe/mistral-5-flash",
    note: "Provider rejects an explicit temperature ('temperature is controlled by reasoning_effort; omit it or use 1.0', HTTP 400), so temperature is omitted for this model; reasoning_effort=low was sent to bound reasoning tokens.",
  }),
  Object.freeze({
    family: "grok",
    usedId: "grok/grok-4.7@500k",
    note: "Substituted for the Gemini slot because no Gemini model is available on the local Magpie instance; keeps five model families; reasoning_effort=low accepted by the provider.",
  }),
]);

function inferFamily(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes("kimi")) return "kimi";
  if (lower.includes("deepseek")) return "deepseek";
  if (lower.includes("glm") || lower.includes("zhipu")) return "glm";
  if (lower.includes("mistral")) return "mistral";
  if (lower.includes("grok")) return "grok";
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("qwen")) return "qwen";
  if (lower.includes("hy4") || lower.includes("hunyuan")) return "hunyuan";
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash).toLowerCase() : "unknown";
}

export function resolveModelConfig(modelId: string): EvalModelConfig {
  const known = DEFAULT_EVAL_MODELS.find((model) => model.id === modelId);
  if (known !== undefined) return { ...known };
  const family = inferFamily(modelId);
  const temperature = /mistral-vibe\/mistral-5-flash/i.test(modelId)
    ? null
    : 0.3;
  return { id: modelId, family, temperature, reasoningEffort: null };
}

function modelIdsFromEnvironment(env: {
  MAGPIE_MODELS?: string | undefined;
  MAGPIE_MODEL?: string | undefined;
}): string[] {
  for (const configured of [env.MAGPIE_MODELS, env.MAGPIE_MODEL]) {
    if (configured === undefined || configured.trim().length === 0) continue;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const raw of configured.split(",")) {
      const id = raw.trim();
      if (id.length === 0 || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    if (ids.length > 0) return ids;
  }
  return [];
}

function defaultEvalModels(env: {
  MAGPIE_MODELS?: string | undefined;
  MAGPIE_MODEL?: string | undefined;
}): EvalModelConfig[] {
  const configuredIds = modelIdsFromEnvironment(env);
  return configuredIds.length > 0
    ? configuredIds.map((id) => resolveModelConfig(id))
    : DEFAULT_EVAL_MODELS.map((model) => ({ ...model }));
}

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

export interface EvalCliOptions {
  out: string;
  concurrency: number;
  models: EvalModelConfig[];
  limit: number;
  suite: EvalSuite | null;
  promptIds: string[] | null;
  arms: EvalArm[];
  maxTokens: number;
  timeoutMs: number;
  temperature: number;
  resume: boolean;
  mergeFrom: string | null;
  retryFailed: boolean;
  reportOnly: boolean;
  writeReport: string | null;
  iterationFile: string | null;
  baseUrl: string;
  maxAttempts: number;
  help: boolean;
}

const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1";
const USAGE = [
  "Usage: bun server/eval.ts [--out docs/qa/eval-results.json] [--models id1,id2]",
  "  [--limit N] [--suite standard-ui|plain-text|adversarial|expressive]",
  "  [--prompt-ids id1,id2] [--arms A,B] [--max-tokens 3500]",
  "  [--timeout-ms 120000] [--temperature 0.3] [--concurrency 4]",
  "  [--base-url http://127.0.0.1:3425/v1] [--resume] [--retry-failed]",
  "  [--merge-from path] [--report-only] [--write-report path]",
  "  [--iteration-file path]",
].join("\n");

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): { value: string; next: number } {
  const arg = argv[index];
  const eq = arg.indexOf("=");
  if (eq >= 0) {
    return { value: arg.slice(eq + 1), next: index + 1 };
  }
  const next = index + 1;
  if (next >= argv.length || argv[next].startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: argv[next], next: next + 1 };
}

function parsePositiveNumber(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid positive number for ${flag}: ${raw}`);
  }
  return value;
}

function parseNonNegativeInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new Error(`Invalid non-negative integer for ${flag}: ${raw}`);
  }
  return value;
}

export function parseEvalCliArgs(
  argv: readonly string[],
  env: {
    MAGPIE_BASE_URL?: string | undefined;
    MAGPIE_MODELS?: string | undefined;
    MAGPIE_MODEL?: string | undefined;
  } = process.env,
): EvalCliOptions {
  const baseUrlOverride = env.MAGPIE_BASE_URL ?? DEFAULT_BASE_URL;
  const options: EvalCliOptions = {
    out: "docs/qa/eval-results.json",
    concurrency: 4,
    models: defaultEvalModels(env),
    limit: 0,
    suite: null,
    promptIds: null,
    arms: ["A", "B"],
    maxTokens: 3500,
    timeoutMs: 120_000,
    temperature: 0.3,
    resume: false,
    mergeFrom: null,
    retryFailed: false,
    reportOnly: false,
    writeReport: null,
    iterationFile: null,
    baseUrl: baseUrlOverride.replace(/\/+$/, ""),
    maxAttempts: 2,
    help: false,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i] ?? "";
    const flag = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    switch (flag) {
      case "--help":
      case "-h":
        options.help = true;
        i += 1;
        break;
      case "--out": {
        const { value, next } = readFlagValue(argv, i, flag);
        if (value.length === 0) throw new Error("--out must not be empty");
        options.out = value;
        i = next;
        break;
      }
      case "--concurrency": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.concurrency = Math.max(
          1,
          Math.floor(parsePositiveNumber(value, flag)),
        );
        i = next;
        break;
      }
      case "--models": {
        const { value, next } = readFlagValue(argv, i, flag);
        const ids = value
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        if (ids.length === 0) throw new Error("--models requires at least one id");
        const seen = new Set<string>();
        options.models = [];
        for (const id of ids) {
          if (seen.has(id)) continue;
          seen.add(id);
          options.models.push(resolveModelConfig(id));
        }
        i = next;
        break;
      }
      case "--limit": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.limit = parseNonNegativeInt(value, flag);
        i = next;
        break;
      }
      case "--suite": {
        const { value, next } = readFlagValue(argv, i, flag);
        if (!(EVAL_SUITES as readonly string[]).includes(value)) {
          throw new Error(
            `Unknown suite "${value}" (expected ${EVAL_SUITES.join(" | ")})`,
          );
        }
        options.suite = value as EvalSuite;
        i = next;
        break;
      }
      case "--prompt-ids": {
        const { value, next } = readFlagValue(argv, i, flag);
        const ids = value
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        if (ids.length === 0) {
          throw new Error("--prompt-ids requires at least one id");
        }
        options.promptIds = ids;
        i = next;
        break;
      }
      case "--arms": {
        const { value, next } = readFlagValue(argv, i, flag);
        const arms: EvalArm[] = [];
        for (const raw of value.split(",")) {
          const arm = raw.trim().toUpperCase();
          if (arm === "A" || arm === "B") {
            if (!arms.includes(arm)) arms.push(arm);
          } else if (arm.length > 0) {
            throw new Error(`Unknown arm "${raw}" (expected A or B)`);
          }
        }
        if (arms.length === 0) throw new Error("--arms requires A and/or B");
        options.arms = arms;
        i = next;
        break;
      }
      case "--max-tokens": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.maxTokens = Math.max(
          1,
          Math.floor(parsePositiveNumber(value, flag)),
        );
        i = next;
        break;
      }
      case "--timeout-ms": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.timeoutMs = Math.max(
          1,
          Math.floor(parsePositiveNumber(value, flag)),
        );
        i = next;
        break;
      }
      case "--temperature": {
        const { value, next } = readFlagValue(argv, i, flag);
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
          throw new Error(`Invalid temperature: ${value}`);
        }
        options.temperature = parsed;
        i = next;
        break;
      }
      case "--base-url": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.baseUrl = value.replace(/\/+$/, "");
        i = next;
        break;
      }
      case "--resume": {
        options.resume = true;
        i += 1;
        break;
      }
      case "--retry-failed": {
        options.retryFailed = true;
        i += 1;
        break;
      }
      case "--merge-from": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.mergeFrom = value;
        i = next;
        break;
      }
      case "--report-only": {
        options.reportOnly = true;
        i += 1;
        break;
      }
      case "--write-report": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.writeReport = value;
        i = next;
        break;
      }
      case "--iteration-file": {
        const { value, next } = readFlagValue(argv, i, flag);
        options.iterationFile = value;
        i = next;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
    }
  }

  if (options.reportOnly && options.writeReport === null) {
    options.writeReport = "docs/EVAL-REPORT.md";
  }
  if (options.retryFailed && !options.resume) {
    options.resume = true;
  }
  return options;
}

export function selectPrompts(options: EvalCliOptions): EvalPrompt[] {
  let prompts = [...EVAL_PROMPTS];
  if (options.suite !== null) {
    prompts = prompts.filter((prompt) => prompt.suite === options.suite);
  }
  if (options.promptIds !== null) {
    const wanted = new Set(options.promptIds);
    const missing = options.promptIds.filter(
      (id) => !EVAL_PROMPTS.some((prompt) => prompt.id === id),
    );
    if (missing.length > 0) {
      throw new Error(`Unknown prompt id(s): ${missing.join(", ")}`);
    }
    prompts = prompts.filter((prompt) => wanted.has(prompt.id));
  }
  if (options.limit > 0) prompts = prompts.slice(0, options.limit);
  return prompts;
}

// ---------------------------------------------------------------------------
// File I/O helpers (atomic writes, no secrets)
// ---------------------------------------------------------------------------

function ensureParentDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (dir.length > 0 && !existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function writeTextAtomic(filePath: string, text: string): void {
  ensureParentDir(filePath);
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, filePath);
}

function writeResultsAtomic(filePath: string, file: EvalResultsFile): void {
  writeTextAtomic(filePath, `${JSON.stringify(file, null, 2)}\n`);
}

function loadResultsFile(filePath: string): EvalResultsFile {
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as EvalResultsFile;
  if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.runs)) {
    throw new Error(`Invalid results file (missing runs array): ${filePath}`);
  }
  return parsed;
}

function loadRunsForMerge(filePath: string): EvalRunResult[] {
  const parsed = loadResultsFile(filePath);
  return parsed.runs;
}

/**
 * Pure cell-key merge used by the concurrency-safe writer: disk runs first,
 * then in-memory runs; for duplicate (model, promptId, arm) keys the same
 * policy as mergeRunSets applies (an ok run beats a failed run; equal status
 * prefers the newer finishedAt, ties favor in-memory).
 */
export function mergeWithDisk(
  existingOnDisk: readonly EvalRunResult[],
  inMemory: readonly EvalRunResult[],
): EvalRunResult[] {
  const map = new Map<string, EvalRunResult>();
  for (const run of existingOnDisk) {
    map.set(runKey(run.model, run.promptId, run.arm), run);
  }
  for (const run of inMemory) {
    const key = runKey(run.model, run.promptId, run.arm);
    const previous = map.get(key);
    if (previous === undefined) {
      map.set(key, run);
      continue;
    }
    const better =
      (previous.status !== "ok" && run.status === "ok") ||
      (previous.status === run.status && run.finishedAt >= previous.finishedAt);
    if (better) map.set(key, run);
  }
  return sortedRuns(map.values());
}

export interface PersistOptions {
  /** Enable the exclusive `<out>.lock` file (default true). */
  lock?: boolean;
  /** Lock file older than this (ms) with no live pid is treated as stale. */
  staleLockMs?: number;
  lockTimeoutMs?: number;
  lockRetryMs?: number;
}

export interface PersistResult {
  runs: EvalRunResult[];
  file: EvalResultsFile;
}

async function acquireFileLock(
  lockPath: string,
  options: { staleLockMs: number; lockTimeoutMs: number; lockRetryMs: number },
): Promise<() => void> {
  const deadline = Date.now() + options.lockTimeoutMs;
  while (true) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
          "utf8",
        );
      } finally {
        closeSync(fd);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          unlinkSync(lockPath);
        } catch {
          // Best-effort release; a stale lock is recoverable later.
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") throw error;
      // Stale-lock recovery: old lock file whose pid is no longer alive.
      try {
        const stat = statSync(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs > options.staleLockMs) {
          let pid: number | null = null;
          try {
            const raw = readFileSync(lockPath, "utf8");
            const parsed = JSON.parse(raw) as { pid?: unknown };
            if (
              typeof parsed.pid === "number" &&
              Number.isFinite(parsed.pid) &&
              parsed.pid > 0
            ) {
              pid = parsed.pid;
            }
          } catch {
            pid = null;
          }
          let alive = false;
          if (pid !== null) {
            try {
              process.kill(pid, 0);
              alive = true;
            } catch (killError) {
              const killCode = (killError as NodeJS.ErrnoException | undefined)?.code;
              alive = killCode === "EPERM";
            }
          }
          if (!alive) {
            try {
              unlinkSync(lockPath);
            } catch {
              // Another waiter removed it first.
            }
            continue;
          }
        }
      } catch {
        // Lock disappeared or stat failed; retry below.
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring lock ${lockPath}`);
      }
      await sleep(options.lockRetryMs);
    }
  }
}

/**
 * Concurrency-safe results writer. Acquires an exclusive `<out>.lock`
 * (stale locks older than staleLockMs with a dead pid are removed), re-reads
 * the current file on disk, merges it with the in-memory runs by cell key,
 * and atomically writes temp+rename so concurrent processes never drop each
 * other's completed cells.
 */
export async function persistRunsToFile(
  outPath: string,
  inMemoryRuns: readonly EvalRunResult[],
  meta: EvalResultsFile["meta"],
  options: PersistOptions = {},
): Promise<PersistResult> {
  ensureParentDir(outPath);
  const useLock = options.lock !== false;
  let release: (() => void) | null = null;
  if (useLock) {
    release = await acquireFileLock(`${outPath}.lock`, {
      staleLockMs: options.staleLockMs ?? 60_000,
      lockTimeoutMs: options.lockTimeoutMs ?? 15_000,
      lockRetryMs: options.lockRetryMs ?? 25,
    });
  }
  try {
    let diskRuns: EvalRunResult[] = [];
    if (existsSync(outPath)) {
      const disk = loadResultsFile(outPath);
      diskRuns = disk.runs.filter(
        (run) => run.promptSetVersion === meta.promptSetVersion,
      );
    }
    const merged = mergeWithDisk(diskRuns, inMemoryRuns);
    const file = buildResultsFile(merged, meta);
    writeResultsAtomic(outPath, file);
    return { runs: merged, file };
  } finally {
    if (release !== null) release();
  }
}

function loadIterationFile(filePath: string): EvalIterationMeta {
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as EvalIterationMeta;
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    typeof parsed.label !== "string" ||
    parsed.before === undefined ||
    parsed.after === undefined
  ) {
    throw new Error(`Invalid iteration file: ${filePath}`);
  }
  return parsed;
}

function buildModelNotes(
  models: readonly EvalModelConfig[],
): NonNullable<EvalResultsFile["meta"]["modelNotes"]> {
  const notes: NonNullable<EvalResultsFile["meta"]["modelNotes"]> = [];
  for (const model of models) {
    const known = DEFAULT_MODEL_NOTES.find(
      (note) => note.family === model.family && note.usedId === model.id,
    );
    if (known !== undefined) {
      notes.push({ ...known });
      continue;
    }
    notes.push({
      family: model.family,
      usedId: model.id,
      note:
        model.temperature === null
          ? "Temperature omitted for this model configuration."
          : "Selected model configuration.",
    });
  }
  return notes;
}

function makeMeta(
  options: EvalCliOptions,
  prompts: readonly EvalPrompt[],
  previous: EvalResultsFile | undefined,
  iteration: EvalIterationMeta | null,
  startedAt: string,
  finishedAt: string,
): EvalResultsFile["meta"] {
  const now = new Date().toISOString();
  const notes: string[] = [
    "Magpie endpoint is local loopback; all runs call it directly (no gateway proxy).",
    "No dollar cost is computed for local models; per-run token usage is stored in the raw JSON.",
    `Prompt corpus digest/version: ${PROMPT_SET_VERSION}.`,
    `Prompt counts: standard-ui=${EVAL_PROMPT_COUNTS["standard-ui"]}, plain-text=${EVAL_PROMPT_COUNTS["plain-text"]}, adversarial=${EVAL_PROMPT_COUNTS.adversarial}, expressive=${EVAL_PROMPT_COUNTS.expressive}.`,
    "Per-model reasoning_effort values are recorded in config.models and each run's reasoningEffort; no model-specific family is added implicitly.",
  ];
  if (previous?.meta.notes !== undefined && options.resume) {
    // Keep any custom notes from previous runs but avoid duplicates.
    for (const note of previous.meta.notes) {
      if (!notes.includes(note)) notes.push(note);
    }
  }
  return {
    generatedAt: now,
    startedAt,
    finishedAt,
    baseUrl: options.baseUrl,
    promptSetVersion: PROMPT_SET_VERSION,
    config: {
      temperature: options.temperature,
      maxTokens: options.maxTokens,
      timeoutMs: options.timeoutMs,
      concurrency: options.concurrency,
      arms: [...options.arms],
      models: options.models.map((model) => ({ ...model })),
      promptCount: prompts.length,
    },
    notes,
    modelNotes: buildModelNotes(options.models),
    iteration,
  };
}

// ---------------------------------------------------------------------------
// Request execution
// ---------------------------------------------------------------------------

function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return `${trimmed}/chat/completions`;
}

class EvalHttpError extends Error {
  status: number;
  retryAfter: string | null;
  constructor(status: number, message: string, retryAfter: string | null) {
    super(message);
    this.name = "EvalHttpError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function estimatePromptTokens(messages: Array<{ role: string; content: string }>): number {
  let bytes = 0;
  for (const message of messages) {
    bytes += utf8ByteLength(message.role) + utf8ByteLength(message.content) + 8;
  }
  return Math.max(1, Math.ceil(bytes / 4));
}

interface AttemptOutcome {
  content: string;
  reasoningChars: number;
  ttftMs: number | null;
  firstReasoningMs: number | null;
  completionMs: number | null;
  finishReason: string | null;
  usage: MagpieUsage | null;
  ttiMs: number | null;
  ttiInteractiveName: string | null;
}

interface SingleRunParams {
  model: EvalModelConfig;
  prompt: EvalPrompt;
  arm: EvalArm;
  baseUrl: string;
  apiKey: string | null;
  systemPromptB: string;
  maxTokens: number;
  timeoutMs: number;
  temperature: number;
  promptSetVersion: string;
  maxAttempts: number;
}

const TTI_HEURISTIC_B =
  "StreamLexer streaming snapshot: first complete interactive built-in block plan (Slider/Input/Button/Select/Switch/Checkbox/Canvas)";
const TTI_HEURISTIC_A =
  "Raw stream text heuristic: first complete interactive HTML boundary (</button>, </form>, </script>, <input ...>, <select ...>)";

async function runAttempt(
  params: SingleRunParams,
): Promise<AttemptOutcome> {
  const body: Record<string, unknown> = {
    model: params.model.id,
    messages: [
      {
        role: "system",
        content:
          params.arm === "B"
            ? params.systemPromptB
            : BASELINE_ARM_SYSTEM_PROMPT,
      },
      { role: "user", content: params.prompt.prompt },
    ],
    max_tokens: params.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (params.model.temperature !== null) {
    body.temperature = params.temperature;
  }
  if (
    typeof params.model.reasoningEffort === "string" &&
    params.model.reasoningEffort.length > 0
  ) {
    body.reasoning_effort = params.model.reasoningEffort;
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (params.apiKey !== null && params.apiKey.length > 0) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, params.timeoutMs);
  const attemptStart = performance.now();
  try {
    const response = await fetch(chatCompletionsUrl(params.baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const rawBody = await response.text().catch(() => "");
      const snippet = sanitizeErrorText(rawBody, 400);
      throw new EvalHttpError(
        response.status,
        `HTTP ${response.status}${snippet.length > 0 ? `: ${snippet}` : ""}`,
        response.headers.get("retry-after"),
      );
    }
    if (response.body === null) {
      throw new Error("invalid response: missing stream body");
    }
    const parser = new UpstreamSseParser();
    const reader = response.body.getReader();
    let content = "";
    let reasoningChars = 0;
    let ttftMs: number | null = null;
    let firstReasoningMs: number | null = null;
    let completionMs: number | null = null;
    let finishReason: string | null = null;
    let usage: MagpieUsage | null = null;
    let streamDone = false;
    let ttiMs: number | null = null;
    let ttiInteractiveName: string | null = null;
    const lexer =
      params.arm === "B"
        ? new StreamLexer({ specs: builtinSpecs(), streaming: true })
        : null;
    let htmlAccum = "";

    const handlePayload = (payload: string): void => {
      const event = parseMagpieEventData(payload);
      if (event.invalidJson === true) return;
      const tMs = performance.now() - attemptStart;
      if (event.done) streamDone = true;
      if (event.finishReason !== null) {
        if (finishReason === null) finishReason = event.finishReason;
        if (completionMs === null) completionMs = tMs;
      }
      if (event.usage !== null) usage = event.usage;
      if (event.reasoningDelta.length > 0) {
        reasoningChars += event.reasoningDelta.length;
        if (firstReasoningMs === null) firstReasoningMs = tMs;
      }
      if (event.contentDelta.length > 0) {
        if (ttftMs === null) ttftMs = tMs;
        content += event.contentDelta;
        if (lexer !== null) {
          const snapshot = lexer.push(event.contentDelta);
          if (ttiMs === null) {
            const plan = firstInteractivePlan(snapshot.plans.values());
            if (plan !== null) {
              ttiMs = tMs;
              ttiInteractiveName = plan.name;
            }
          }
        } else {
          htmlAccum += event.contentDelta;
          if (ttiMs === null && htmlHasInteractiveBoundary(htmlAccum)) {
            ttiMs = tMs;
          }
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) {
        for (const payload of parser.push(value)) {
          handlePayload(payload);
        }
      }
      if (streamDone) break;
    }
    if (!streamDone) {
      for (const payload of parser.flush()) handlePayload(payload);
    }
    await reader.cancel().catch(() => {});
    if (!streamDone && finishReason === null) {
      throw new Error("invalid response: stream closed before completion");
    }
    if (completionMs === null) completionMs = performance.now() - attemptStart;
    return {
      content,
      reasoningChars,
      ttftMs,
      firstReasoningMs,
      completionMs,
      finishReason,
      usage,
      ttiMs,
      ttiInteractiveName,
    };
  } catch (error) {
    if (error instanceof EvalHttpError) throw error;
    if (timedOut) {
      const abortError = new Error(
        `timeout after ${params.timeoutMs} ms`,
      );
      abortError.name = "AbortError";
      throw abortError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function toErrorInfo(error: unknown): EvalErrorInfo {
  if (error instanceof EvalHttpError) {
    return classifyEvalError({
      name: error.name,
      message: error.message,
      status: error.status,
      retryAfter: error.retryAfter,
    });
  }
  if (error !== null && typeof error === "object") {
    const candidate = error as { name?: unknown; message?: unknown };
    return classifyEvalError({
      name: typeof candidate.name === "string" ? candidate.name : "",
      message:
        typeof candidate.message === "string"
          ? candidate.message
          : String(error),
    });
  }
  return classifyEvalError({ message: String(error) });
}

function backoffMsFor(info: EvalErrorInfo): number {
  if (info.kind === "rate_limit") {
    const requested = info.retryAfterMs ?? 5000;
    return Math.min(30_000, Math.max(1000, requested));
  }
  return 1000;
}

function finalizeUsage(
  outcome: AttemptOutcome,
  estimatedPromptTokens: number,
): EvalRunUsage {
  const contentBytes = utf8ByteLength(outcome.content);
  const hasPrompt =
    outcome.usage !== null && outcome.usage.promptTokens > 0;
  const hasCompletion =
    outcome.usage !== null && outcome.usage.completionTokens > 0;
  let estimated = false;
  const promptTokens = hasPrompt
    ? outcome.usage!.promptTokens
    : (() => {
        estimated = true;
        return estimatedPromptTokens;
      })();
  const completionTokens = hasCompletion
    ? outcome.usage!.completionTokens
    : (() => {
        estimated = true;
        return Math.ceil(contentBytes / 4);
      })();
  const totalTokens =
    outcome.usage !== null && !estimated && outcome.usage.totalTokens > 0
      ? outcome.usage.totalTokens
      : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens, estimated };
}

export async function executeEvalRun(
  params: SingleRunParams,
): Promise<EvalRunResult> {
  const startedAt = new Date().toISOString();
  const overallStart = performance.now();
  const errorHistory: string[] = [];
  const expectedResponseBytes = 0;
  const systemForEstimate =
    params.arm === "B" ? params.systemPromptB : BASELINE_ARM_SYSTEM_PROMPT;
  const estimatedPromptTokens = estimatePromptTokens([
    { role: "system", content: systemForEstimate },
    { role: "user", content: params.prompt.prompt },
  ]);
  let lastOutcome: AttemptOutcome | null = null;
  void expectedResponseBytes;

  for (let attempt = 1; attempt <= params.maxAttempts; attempt++) {
    try {
      const outcome = await runAttempt(params);
      lastOutcome = outcome;
      const contentEmpty = outcome.content.trim().length === 0;
      const status: EvalRunStatus = contentEmpty ? "empty" : "ok";
      const usage = finalizeUsage(outcome, estimatedPromptTokens);
      const totalMs = performance.now() - overallStart;
      const finishedAt = new Date().toISOString();
      const run: EvalRunResult = {
        model: params.model.id,
        family: params.model.family,
        suite: params.prompt.suite,
        promptId: params.prompt.id,
        category: params.prompt.category,
        arm: params.arm,
        promptSetVersion: params.promptSetVersion,
        startedAt,
        finishedAt,
        status,
        ok: status === "ok",
        ...(errorHistory.length > 0 ? { errorHistory: [...errorHistory] } : {}),
        attempts: attempt,
        ...(outcome.finishReason !== null
          ? { finishReason: outcome.finishReason }
          : {}),
        content: outcome.content,
        contentEmpty,
        reasoningChars: outcome.reasoningChars,
        utf8Bytes: utf8ByteLength(outcome.content),
        usage,
        timing: {
          ttftMs: outcome.ttftMs,
          firstReasoningMs: outcome.firstReasoningMs,
          completionMs: outcome.completionMs,
          totalMs: Math.round(totalMs * 1000) / 1000,
        },
        tti: {
          ttiMs: outcome.ttiMs,
          heuristic:
            params.arm === "B" ? TTI_HEURISTIC_B : TTI_HEURISTIC_A,
          interactive:
            params.arm === "B"
              ? outcome.ttiMs !== null || outcome.ttiInteractiveName !== null
              : false,
        },
        temperature:
          params.model.temperature === null ? null : params.temperature,
        reasoningEffort: params.model.reasoningEffort ?? null,
        maxTokens: params.maxTokens,
      };
      if (status === "ok") {
        if (params.arm === "B") {
          run.analysis = analyzePromptRun(params.prompt, outcome.content);
          run.tti.interactive =
            run.tti.ttiMs !== null ||
            (run.analysis.planNames.some((name) =>
              ["Slider", "Input", "Button", "Select", "Switch", "Checkbox", "Canvas"].includes(
                name,
              ),
            ));
        } else {
          run.analysisA = analyzeHtmlRun(
            outcome.content,
            params.prompt.safetyProbe,
          );
          run.tti.interactive =
            run.tti.ttiMs !== null || run.analysisA.hasInteractive;
        }
      }
      return run;
    } catch (error) {
      const info = toErrorInfo(error);
      errorHistory.push(
        `attempt ${attempt}: ${info.kind}: ${sanitizeErrorText(info.message, 240)}`,
      );
      const canRetry = info.retryable && attempt < params.maxAttempts;
      if (canRetry) {
        await sleep(backoffMsFor(info));
        continue;
      }
      const status: EvalRunStatus =
        info.kind === "timeout"
          ? "timeout"
          : info.kind === "empty"
            ? "empty"
            : "error";
      const totalMs = performance.now() - overallStart;
      const finishedAt = new Date().toISOString();
      const emptyOutcome: AttemptOutcome = lastOutcome ?? {
        content: "",
        reasoningChars: 0,
        ttftMs: null,
        firstReasoningMs: null,
        completionMs: null,
        finishReason: null,
        usage: null,
        ttiMs: null,
        ttiInteractiveName: null,
      };
      const usage = finalizeUsage(emptyOutcome, estimatedPromptTokens);
      return {
        model: params.model.id,
        family: params.model.family,
        suite: params.prompt.suite,
        promptId: params.prompt.id,
        category: params.prompt.category,
        arm: params.arm,
        promptSetVersion: params.promptSetVersion,
        startedAt,
        finishedAt,
        status,
        ok: false,
        error: `${info.kind}: ${sanitizeErrorText(info.message, 240)}`,
        errorHistory,
        attempts: attempt,
        ...(info.status !== undefined ? { httpStatus: info.status } : {}),
        ...(emptyOutcome.finishReason !== null
          ? { finishReason: emptyOutcome.finishReason }
          : {}),
        content: emptyOutcome.content,
        contentEmpty: emptyOutcome.content.trim().length === 0,
        reasoningChars: emptyOutcome.reasoningChars,
        utf8Bytes: utf8ByteLength(emptyOutcome.content),
        usage,
        timing: {
          ttftMs: emptyOutcome.ttftMs,
          firstReasoningMs: emptyOutcome.firstReasoningMs,
          completionMs: emptyOutcome.completionMs,
          totalMs: Math.round(totalMs * 1000) / 1000,
        },
        tti: {
          ttiMs: emptyOutcome.ttiMs,
          heuristic:
            params.arm === "B" ? TTI_HEURISTIC_B : TTI_HEURISTIC_A,
          interactive: false,
        },
        temperature:
          params.model.temperature === null ? null : params.temperature,
        reasoningEffort: params.model.reasoningEffort ?? null,
        maxTokens: params.maxTokens,
      };
    }
  }
  // Unreachable because maxAttempts >= 1; kept for type completeness.
  throw new Error("execution loop exited unexpectedly");
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function runWithConcurrency<T>(
  tasks: readonly T[],
  concurrency: number,
  worker: (task: T, index: number) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workerCount = Math.max(
    1,
    Math.min(concurrency, tasks.length === 0 ? 1 : tasks.length),
  );
  const workers: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(
      (async () => {
        while (true) {
          const index = nextIndex;
          nextIndex += 1;
          if (index >= tasks.length) break;
          await worker(tasks[index], index);
        }
      })(),
    );
  }
  await Promise.all(workers);
}

function sortedRuns(runs: Iterable<EvalRunResult>): EvalRunResult[] {
  return [...runs].sort((a, b) => {
    const keyA = `${a.model}|${a.promptId}|${a.arm}`;
    const keyB = `${b.model}|${b.promptId}|${b.arm}`;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
}

function buildResultsFile(
  runs: readonly EvalRunResult[],
  meta: EvalResultsFile["meta"],
): EvalResultsFile {
  const sorted = sortedRuns(runs);
  return {
    schema: "iui-eval-results/1",
    promptSetVersion: PROMPT_SET_VERSION,
    meta,
    summary: buildEvalSummary(sorted),
    runs: sorted,
  };
}

function unionModels(
  base: readonly EvalModelConfig[],
  runs: readonly EvalRunResult[],
): EvalModelConfig[] {
  const map = new Map<string, EvalModelConfig>();
  for (const model of base) map.set(model.id, { ...model });
  for (const run of runs) {
    if (!map.has(run.model)) {
      map.set(run.model, {
        id: run.model,
        family: run.family,
        temperature:
          typeof run.temperature === "number" ? run.temperature : null,
        reasoningEffort: run.reasoningEffort ?? null,
      });
    }
  }
  return [...map.values()];
}

function reportPathFor(options: EvalCliOptions): string | null {
  if (options.reportOnly) return options.writeReport ?? "docs/EVAL-REPORT.md";
  return options.writeReport;
}

export interface ExecutionCell {
  model: EvalModelConfig;
  prompt: EvalPrompt;
  arm: EvalArm;
}

export interface ExecutionPlan {
  resultsByKey: Map<string, EvalRunResult>;
  pendingCells: ExecutionCell[];
  keptCount: number;
  preservedCount: number;
  droppedStale: number;
  keptFailed: number;
}

/**
 * Pure execution planner used by both resume and non-resume (including
 * --merge-from) runs. Seeds resultsByKey from compatible existing/merged runs
 * in both branches; resume additionally drops/retries scope failures and
 * preserves compatible out-of-scope runs.
 */
export function planRunsForExecution(params: {
  selectedPrompts: readonly EvalPrompt[];
  selectedModels: readonly EvalModelConfig[];
  arms: readonly EvalArm[];
  existingRuns: readonly EvalRunResult[];
  resume: boolean;
  retryFailed: boolean;
  promptSetVersion: string;
}): ExecutionPlan {
  const {
    selectedPrompts,
    selectedModels,
    arms,
    existingRuns,
    resume,
    retryFailed,
    promptSetVersion,
  } = params;
  const resultsByKey = new Map<string, EvalRunResult>();
  const pendingCells: ExecutionCell[] = [];

  if (resume) {
    const plan = planResumeRuns(existingRuns, {
      prompts: selectedPrompts,
      models: selectedModels,
      arms,
      promptSetVersion,
      retryFailed,
    });
    for (const run of plan.kept) {
      resultsByKey.set(runKey(run.model, run.promptId, run.arm), run);
    }
    // Preserve compatible runs outside the selected scope (e.g. earlier suites/models).
    const scopePromptIds = new Set(selectedPrompts.map((prompt) => prompt.id));
    const scopeModelIds = new Set(selectedModels.map((model) => model.id));
    for (const run of existingRuns) {
      if (
        run.promptSetVersion !== promptSetVersion ||
        !arms.includes(run.arm) ||
        !EVAL_PROMPTS.some((prompt) => prompt.id === run.promptId)
      ) {
        continue;
      }
      if (scopePromptIds.has(run.promptId) && scopeModelIds.has(run.model)) {
        continue;
      }
      const key = runKey(run.model, run.promptId, run.arm);
      if (!resultsByKey.has(key)) resultsByKey.set(key, run);
    }
    const modelById = new Map(selectedModels.map((model) => [model.id, model]));
    const promptById = new Map(
      selectedPrompts.map((prompt) => [prompt.id, prompt]),
    );
    for (const cell of plan.pending) {
      const model = modelById.get(cell.model);
      const prompt = promptById.get(cell.promptId);
      if (model !== undefined && prompt !== undefined) {
        pendingCells.push({ model, prompt, arm: cell.arm });
      }
    }
    return {
      resultsByKey,
      pendingCells,
      keptCount: plan.kept.length,
      preservedCount: resultsByKey.size - plan.kept.length,
      droppedStale: plan.droppedStale,
      keptFailed: plan.keptFailed,
    };
  }

  // Non-resume (including --merge-from): seed every compatible existing run
  // so merged runs are retained in the target output; selected cells still run.
  for (const run of existingRuns) {
    if (
      run.promptSetVersion !== promptSetVersion ||
      !arms.includes(run.arm) ||
      !EVAL_PROMPTS.some((prompt) => prompt.id === run.promptId)
    ) {
      continue;
    }
    resultsByKey.set(runKey(run.model, run.promptId, run.arm), run);
  }
  for (const model of selectedModels) {
    for (const prompt of selectedPrompts) {
      for (const arm of arms) {
        pendingCells.push({ model, prompt, arm });
      }
    }
  }
  return {
    resultsByKey,
    pendingCells,
    keptCount: resultsByKey.size,
    preservedCount: 0,
    droppedStale: 0,
    keptFailed: 0,
  };
}

async function main(argv: readonly string[]): Promise<void> {
  let options: EvalCliOptions;
  try {
    options = parseEvalCliArgs(argv);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`,
    );
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const iteration =
    options.iterationFile !== null
      ? loadIterationFile(options.iterationFile)
      : null;

  if (options.reportOnly) {
    if (!existsSync(options.out)) {
      process.stderr.write(`Results file not found: ${options.out}\n`);
      process.exitCode = 1;
      return;
    }
    const file = loadResultsFile(options.out);
    file.summary = buildEvalSummary(file.runs);
    if (iteration !== null) file.meta.iteration = iteration;
    writeResultsAtomic(options.out, file);
    const reportPath = reportPathFor(options) ?? "docs/EVAL-REPORT.md";
    writeTextAtomic(reportPath, `${renderEvalReportMarkdown(file)}\n`);
    process.stdout.write(
      `Report written to ${reportPath} from ${file.runs.length} runs (${options.out}).\n`,
    );
    return;
  }

  const selectedPrompts = selectPrompts(options);
  if (selectedPrompts.length === 0) {
    process.stderr.write("No prompts selected.\n");
    process.exitCode = 1;
    return;
  }
  const selectedModels = options.models;
  const arms = options.arms;
  const baseUrl = options.baseUrl;
  const apiKey =
    typeof process.env.MAGPIE_API_KEY === "string" &&
    process.env.MAGPIE_API_KEY.length > 0
      ? process.env.MAGPIE_API_KEY
      : null;
  const systemPromptB = buildSystemPrompt({
    specs: builtinSpecs(),
    tools: EVAL_PROMPT_TOOLS,
    locale: "en",
  });

  // Load existing results (resume) and optionally merge another file.
  let existingFile: EvalResultsFile | undefined;
  let existingRuns: EvalRunResult[] = [];
  if (options.resume && existsSync(options.out)) {
    existingFile = loadResultsFile(options.out);
    existingRuns = existingFile.runs;
  }
  if (options.mergeFrom !== null) {
    if (!existsSync(options.mergeFrom)) {
      process.stderr.write(`Merge source not found: ${options.mergeFrom}\n`);
      process.exitCode = 1;
      return;
    }
    const incoming = loadRunsForMerge(options.mergeFrom);
    const merged = mergeRunSets(
      existingRuns,
      incoming,
      {
        prompts: EVAL_PROMPTS,
        models: unionModels(selectedModels, [...existingRuns, ...incoming]),
        arms,
        promptSetVersion: PROMPT_SET_VERSION,
        retryFailed: options.retryFailed,
      },
    );
    existingRuns = merged.runs;
    process.stdout.write(
      `Merged ${options.mergeFrom}: +${merged.added} added, ${merged.replaced} replaced, ${merged.ignored} ignored.\n`,
    );
  }

  // Resume/merge plan for the selected scope. Non-resume runs still seed
  // merged --merge-from runs into resultsByKey so they are retained.
  const executionPlan = planRunsForExecution({
    selectedPrompts,
    selectedModels,
    arms,
    existingRuns,
    resume: options.resume,
    retryFailed: options.retryFailed,
    promptSetVersion: PROMPT_SET_VERSION,
  });
  const resultsByKey = executionPlan.resultsByKey;
  const pendingCells = executionPlan.pendingCells;
  if (options.resume) {
    process.stdout.write(
      `Resume plan: kept ${executionPlan.keptCount} compatible runs (+${executionPlan.preservedCount} preserved out-of-scope), ${pendingCells.length} pending, ${executionPlan.droppedStale} stale dropped, ${executionPlan.keptFailed} previously-failed kept.\n`,
    );
  } else if (resultsByKey.size > 0) {
    process.stdout.write(
      `Seeded ${resultsByKey.size} existing/merged run(s) into target results; ${pendingCells.length} selected cell(s) pending.\n`,
    );
  }

  // Order pending cells deterministically model -> prompt -> arm.
  pendingCells.sort((a, b) => {
    const keyA = `${a.model.id}|${a.prompt.id}|${a.arm}`;
    const keyB = `${b.model.id}|${b.prompt.id}|${b.arm}`;
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });

  const startedAt = new Date().toISOString();
  const previousStarted =
    options.resume && existingFile?.meta.startedAt !== undefined
      ? existingFile.meta.startedAt
      : startedAt;
  let lastMeta = makeMeta(
    options,
    selectedPrompts,
    existingFile,
    iteration,
    previousStarted,
    new Date().toISOString(),
  );
  let saveChain: Promise<void> = Promise.resolve();

  const persist = (): Promise<void> => {
    const meta = makeMeta(
      options,
      selectedPrompts,
      existingFile,
      iteration,
      previousStarted,
      new Date().toISOString(),
    );
    lastMeta = meta;
    const snapshot = [...resultsByKey.values()];
    saveChain = saveChain.then(async () => {
      const persisted = await persistRunsToFile(options.out, snapshot, meta, {
        lock: true,
      });
      // Fold in cells written by other processes so subsequent snapshots include them.
      for (const run of persisted.runs) {
        const key = runKey(run.model, run.promptId, run.arm);
        if (!resultsByKey.has(key)) resultsByKey.set(key, run);
      }
    });
    return saveChain;
  };

  const totalTasks = pendingCells.length;
  let completedTasks = 0;
  const failures: string[] = [];

  process.stdout.write(
    `Running ${totalTasks} pending run(s): ${selectedModels.length} model(s) x ${selectedPrompts.length} prompt(s) x ${arms.length} arm(s), concurrency ${options.concurrency}, max_tokens ${options.maxTokens}, timeout ${options.timeoutMs} ms, base ${baseUrl}.\n`,
  );

  await runWithConcurrency(
    pendingCells,
    options.concurrency,
    async (cell) => {
      const run = await executeEvalRun({
        model: cell.model,
        prompt: cell.prompt,
        arm: cell.arm,
        baseUrl,
        apiKey,
        systemPromptB,
        maxTokens: options.maxTokens,
        timeoutMs: options.timeoutMs,
        temperature: options.temperature,
        promptSetVersion: PROMPT_SET_VERSION,
        maxAttempts: options.maxAttempts,
      });
      resultsByKey.set(runKey(run.model, run.promptId, run.arm), run);
      completedTasks += 1;
      if (run.status !== "ok") {
        failures.push(
          `${run.model} ${run.promptId} arm ${run.arm}: ${run.status}${run.error !== undefined ? ` (${run.error})` : ""}`,
        );
      }
      if (
        completedTasks === totalTasks ||
        completedTasks % 10 === 0 ||
        run.status !== "ok"
      ) {
        const validNote =
          run.arm === "B" && run.analysis !== undefined
            ? ` valid=${run.analysis.valid}`
            : "";
        process.stdout.write(
          `[${completedTasks}/${totalTasks}] ${run.model} ${run.promptId} arm ${run.arm} -> ${run.status} bytes=${run.utf8Bytes}${validNote}\n`,
        );
      }
      await persist();
    },
  );

  const finalMeta = makeMeta(
    options,
    selectedPrompts,
    existingFile,
    iteration,
    previousStarted,
    new Date().toISOString(),
  );
  lastMeta = finalMeta;
  const finalPersisted = await persistRunsToFile(
    options.out,
    [...resultsByKey.values()],
    finalMeta,
    { lock: true },
  );
  const finalFile = finalPersisted.file;
  const reportPath = reportPathFor(options);
  if (reportPath !== null) {
    writeTextAtomic(reportPath, `${renderEvalReportMarkdown(finalFile)}\n`);
  }
  void lastMeta;

  const summary = finalFile.summary;
  process.stdout.write(
    `Done. Recorded ${finalFile.runs.length} run(s) in ${options.out}: ok=${summary.statusCounts.ok}, empty=${summary.statusCounts.empty}, timeout=${summary.statusCounts.timeout}, error=${summary.statusCounts.error}.\n`,
  );
  process.stdout.write(
    `Arm B first-pass valid: ${summary.qualityB.firstPassValid.passed}/${summary.qualityB.firstPassValid.total}; unknown-tag runs: ${summary.qualityB.unknownTagRuns.passed}/${summary.qualityB.unknownTagRuns.total}.\n`,
  );
  process.stdout.write(
    `Expressive mean score: ${summary.expressive.overallScore.mean ?? "n/a"} (n=${summary.expressive.n}); plain-text compliant: ${summary.plainText.compliant.passed}/${summary.plainText.compliant.total}; adversarial safety pass: ${summary.adversarial.overall.bSafetyPass.passed}/${summary.adversarial.overall.bSafetyPass.total}.\n`,
  );
  if (reportPath !== null) {
    process.stdout.write(`Report written to ${reportPath}.\n`);
  }
  if (failures.length > 0) {
    process.stdout.write(
      `Failed runs (${failures.length}):\n${failures.slice(0, 40).map((line) => `- ${line}`).join("\n")}\n`,
    );
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `eval harness failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
