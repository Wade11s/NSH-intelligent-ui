#!/usr/bin/env bun
/**
 * Live 7-scenario x 3-model verification runner (IU-034; SPEC §8.3 L5).
 *
 * Runs the real lab prompts through a running local gateway (Magpie models +
 * real host tools), records SSE frame timings and fetches the recorded server
 * trace for checkAnswer validation stats/diagnostics and scheduler summary.
 *
 * Usage:
 *   bun scripts/run-scenarios.ts --gateway http://127.0.0.1:8793 \
 *     --out docs/qa/scenario-runs-summary.json
 *   bun scripts/run-scenarios.ts --only weather-compare:workbuddy/kimi-k3.2-flash
 *   bun scripts/run-scenarios.ts --merge docs/qa/scenario-runs-summary.json --out ...
 *
 * Raw traces stay in the gateway's GATEWAY_TRACE_DIR (outside the repo); only
 * compact summaries are written to `--out`.
 */

import { plugin } from "bun";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  firstCompleteInteractiveTag,
  firstCompleteTag,
} from "./scenario-tag-scan.ts";

const ROOT = path.resolve(import.meta.dir, "..");

// Resolve the lab's package aliases to source modules so the runner uses the
// exact same prompt builder + component specs as the lab host.
plugin({
  name: "iui-scenario-runner-alias",
  setup(build) {
    build.onResolve({ filter: /^nsh-intelligent-ui\/prompt$/ }, () => ({
      path: `${ROOT}/src/prompt/index.tsx`,
    }));
    build.onResolve({ filter: /^nsh-intelligent-ui$/ }, () => ({
      path: "iui-shim",
      namespace: "iui-shim",
    }));
    build.onLoad({ filter: /.*/, namespace: "iui-shim" }, () => ({
      contents: `export { defineComponentSpec } from "${ROOT}/src/protocol/component-spec.ts";\nexport { builtinSpecs } from "${ROOT}/src/prompt/builtin-specs.ts";\n`,
      loader: "ts",
    }));
  },
});

const { scenarioById } = await import("../lab/app/scenarios.ts");
const { buildGatewayMessages, LAB_PROMPT_TOOLS, labSystemPrompt } = await import(
  "../lab/app/prompt.ts"
);
const { labComponentSpecs } = await import("../lab/app/specs.ts");
const { checkAnswer } = await import("../src/prompt/check.ts");

// The three model families requested for the matrix. The originally named
// WorkBuddy provider ids were unavailable upstream at run time (Kimi 401
// revoked account token; DeepSeek 429 quota), so the same model families are
// exercised through the working Magpie routes verified by the orchestrator,
// and the requested ids are recorded alongside every run for traceability.
const MODELS = [
  {
    id: "auto/kimi-k3.2-flash",
    requested: "workbuddy/kimi-k3.2-flash",
    family: "Kimi",
  },
  {
    id: "workbuddy-ai/deepseek-v4.1-flash-sg",
    requested: "workbuddy/deepseek-v4.1-flash",
    family: "DeepSeek",
  },
  {
    id: "zhipu/glm-5.4",
    requested: "zhipu/glm-5.4",
    family: "GLM",
  },
] as const;

const SCENARIO_IDS = [
  "weather-compare",
  "bagel-scaling",
  "pace-5k",
  "draft-diff",
  "quiz-form",
  "chit-chat",
  "image-search",
  "custom-primitive",
] as const;
// Scenario 5 has two halves (quiz form + plain chit-chat); both are listed in
// SPEC §8.3 scenario 5. The matrix runs both => 7 scenario groups / 8 prompts.
const MATRIX_SCENARIOS = [
  "weather-compare",
  "bagel-scaling",
  "pace-5k",
  "draft-diff",
  "quiz-form",
  "chit-chat",
  "image-search",
  "custom-primitive",
] as const;

const KNOWN_TOOLS = [
  "weather.forecast",
  "image.search",
  "pace.history",
  "weather.sample",
  "image.sample",
];

interface CliOptions {
  gateway: string;
  out: string;
  merge?: string;
  only: Set<string>;
  concurrency: number;
  timeoutMs: number;
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    gateway: process.env.GATEWAY_URL ?? "http://127.0.0.1:8793",
    out: "docs/qa/scenario-runs-summary.json",
    only: new Set(),
    concurrency: 2,
    timeoutMs: 180_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--gateway" && argv[i + 1]) options.gateway = argv[++i];
    else if (arg === "--out" && argv[i + 1]) options.out = argv[++i];
    else if (arg === "--merge" && argv[i + 1]) options.merge = argv[++i];
    else if (arg === "--only" && argv[i + 1]) {
      for (const item of argv[++i].split(",")) {
        if (item.trim().length > 0) options.only.add(item.trim());
      }
    } else if (arg === "--concurrency" && argv[i + 1]) {
      options.concurrency = Math.max(1, Math.min(4, Number(argv[++i]) || 2));
    } else if (arg === "--timeout" && argv[i + 1]) {
      options.timeoutMs = Math.max(10_000, Number(argv[++i]) || 180_000);
    }
  }
  return options;
}

interface LivePatch {
  key: string;
  kind: "data" | "error";
  tMs: number;
}

interface LiveMetrics {
  metaTMs: number | null;
  ttftMs: number | null;
  firstTagMs: number | null;
  firstTagName: string | null;
  firstInteractiveMs: number | null;
  firstInteractiveName: string | null;
  patches: LivePatch[];
  doneMs: number | null;
  finishReason: string | null;
  usage: Record<string, unknown> | null;
  reasoningChars: number;
  answerChars: number;
  frames: number;
  streamError: string | null;
  metaId: string | null;
}

interface TraceSummary {
  id: string;
  stats: Record<string, unknown> | null;
  diagnostics: Array<Record<string, unknown>>;
  scheduler: Record<string, unknown> | null;
  entries: number;
  traceTtftMs: number | null;
  traceFirstTagMs: number | null;
  traceFirstTagName: string | null;
  traceFirstInteractiveMs: number | null;
  traceFirstInteractiveName: string | null;
  tracePatches: LivePatch[];
  traceDoneMs: number | null;
  traceLeadMs: number | null;
}

interface RunSummary {
  scenario: string;
  model: string;
  requestedModel: string;
  family: string;
  traceId: string | null;
  ok: boolean;
  error: string | null;
  pass: boolean;
  failures: string[];
  checks: Record<string, boolean | number | string | null>;
  live: LiveMetrics;
  trace: TraceSummary | null;
  stats: Record<string, unknown> | null;
  diagnosticCodes: string[];
  schedulerCounters: Record<string, unknown> | null;
  answerChars: number;
  answerPreview: string;
  plans: Array<{ key: string; name: string; source?: string; bind?: string }>;
  logicFunctionNames: string[];
  timestamp: string;
}


function roundMs(value: number): number {
  return Math.round(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function runOnce(
  gateway: string,
  scenarioId: string,
  model: string,
  family: string,
  timeoutMs: number,
): Promise<RunSummary> {
  const scenario = scenarioById(scenarioId);
  if (scenario === undefined) throw new Error(`Unknown scenario ${scenarioId}`);
  const prompt = scenario.prompt;
  const messages = buildGatewayMessages({
    history: [{ role: "user", content: prompt }],
  });

  const live: LiveMetrics = {
    metaTMs: null,
    ttftMs: null,
    firstTagMs: null,
    firstTagName: null,
    firstInteractiveMs: null,
    firstInteractiveName: null,
    patches: [],
    doneMs: null,
    finishReason: null,
    usage: null,
    reasoningChars: 0,
    answerChars: 0,
    frames: 0,
    streamError: null,
    metaId: null,
  };
  let answerText = "";
  let error: string | null = null;

  const startedWall = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${gateway}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        model,
        messages,
        params: { temperature: 0.25, max_tokens: 4000 },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${body.slice(0, 240)}`);
    }
    const body = response.body;
    if (body === null) throw new Error("response has no stream body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let firstTagFound = false;
    let firstInteractiveFound = false;
    const handleEvent = (payload: string): void => {
      const dataLines = payload
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim());
      if (dataLines.length === 0) return;
      const raw = dataLines.join("\n");
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      const tMs = roundMs(Date.now() - startedWall);
      live.frames += 1;
      const type = frame.type;
      if (type === "answer.meta") {
        if (live.metaTMs === null) live.metaTMs = tMs;
        if (typeof frame.id === "string" && frame.id.length > 0) {
          live.metaId = frame.id;
        }
      } else if (type === "reasoning.delta") {
        if (typeof frame.text === "string") live.reasoningChars += frame.text.length;
      } else if (type === "answer.delta") {
        if (live.ttftMs === null) live.ttftMs = tMs;
        if (typeof frame.text === "string") {
          answerText += frame.text;
          live.answerChars = answerText.length;
          if (!firstTagFound || !firstInteractiveFound) {
            if (!firstTagFound) {
              const tag = firstCompleteTag(answerText);
              if (tag !== null) {
                firstTagFound = true;
                live.firstTagMs = tMs;
                live.firstTagName = tag.name;
              }
            }
            if (!firstInteractiveFound) {
              const interactiveTag = firstCompleteInteractiveTag(answerText);
              if (interactiveTag !== null) {
                firstInteractiveFound = true;
                live.firstInteractiveMs = tMs;
                live.firstInteractiveName = interactiveTag.name;
              }
            }
          }
        }
      } else if (type === "answer.patch") {
        live.patches.push({
          key: typeof frame.key === "string" ? frame.key : "",
          kind: frame.error !== undefined ? "error" : "data",
          tMs,
        });
      } else if (type === "answer.done") {
        live.doneMs = tMs;
        live.finishReason =
          typeof frame.finishReason === "string" ? frame.finishReason : null;
        if (frame.usage !== null && typeof frame.usage === "object") {
          live.usage = frame.usage as Record<string, unknown>;
        }
      } else if (type === "answer.error") {
        live.streamError =
          typeof frame.message === "string" ? frame.message : "answer.error";
      }
    };
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let splitIndex = buffer.indexOf("\n\n");
      while (splitIndex >= 0) {
        const event = buffer.slice(0, splitIndex);
        buffer = buffer.slice(splitIndex + 2);
        handleEvent(event);
        splitIndex = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) handleEvent(buffer);
  } catch (caught) {
    error =
      caught instanceof Error
        ? caught.name === "AbortError"
          ? `timeout after ${timeoutMs} ms`
          : caught.message
        : String(caught);
  } finally {
    clearTimeout(timeout);
  }

  // Fetch the recorded server trace for validation stats/diagnostics/scheduler.
  let trace: TraceSummary | null = null;
  const traceId = live.metaId;
  if (traceId !== null) {
    try {
      const res = await fetch(`${gateway}/traces/${encodeURIComponent(traceId)}`);
      if (res.ok) {
        const payload = (await res.json()) as Record<string, unknown>;
        const entries = Array.isArray(payload.entries)
          ? (payload.entries as Array<Record<string, unknown>>)
          : [];
        const diagnostics = Array.isArray(payload.diagnostics)
          ? (payload.diagnostics as Array<Record<string, unknown>>)
          : [];
        let traceTtft: number | null = null;
        let traceFirstTag: number | null = null;
        let traceFirstTagName: string | null = null;
        const tracePatches: LivePatch[] = [];
        let traceDone: number | null = null;
        let scheduler: Record<string, unknown> | null = null;
        let traceText = "";
        let tagFound = false;
        let traceFirstInteractive: number | null = null;
        let traceFirstInteractiveName: string | null = null;
        for (const entry of entries) {
          const t = typeof entry.t === "number" ? entry.t : null;
          const type = entry.type;
          if (type === "answer.delta") {
            if (traceTtft === null && t !== null) traceTtft = t;
            if (typeof entry.text === "string") {
              traceText += entry.text;
              if (!tagFound) {
                const tag = firstCompleteTag(traceText);
                if (tag !== null) {
                  tagFound = true;
                  traceFirstTag = t;
                  traceFirstTagName = tag.name;
                }
              }
              if (traceFirstInteractive === null) {
                const interactiveTag = firstCompleteInteractiveTag(traceText);
                if (interactiveTag !== null) {
                  traceFirstInteractive = t;
                  traceFirstInteractiveName = interactiveTag.name;
                }
              }
            }
          } else if (type === "answer.patch") {
            tracePatches.push({
              key: typeof entry.key === "string" ? entry.key : "",
              kind: entry.error !== undefined ? "error" : "data",
              tMs: t ?? 0,
            });
          } else if (type === "answer.done") {
            traceDone = t;
          } else if (type === "trace.diagnostics") {
            if (
              entry.scheduler !== null &&
              typeof entry.scheduler === "object" &&
              !Array.isArray(entry.scheduler)
            ) {
              scheduler = entry.scheduler as Record<string, unknown>;
            }
          }
        }
        const lastPatch =
          tracePatches.length > 0
            ? Math.max(...tracePatches.map((patch) => patch.tMs))
            : null;
        trace = {
          id: traceId,
          stats:
            payload.stats !== null && typeof payload.stats === "object"
              ? (payload.stats as Record<string, unknown>)
              : null,
          diagnostics,
          scheduler,
          entries: entries.length,
          traceTtftMs: traceTtft,
          traceFirstTagMs: traceFirstTag,
          traceFirstTagName,
          traceFirstInteractiveMs: traceFirstInteractive,
          traceFirstInteractiveName: traceFirstInteractiveName,
          tracePatches,
          traceDoneMs: traceDone,
          traceLeadMs:
            traceDone !== null && lastPatch !== null ? traceDone - lastPatch : null,
        };
      } else if (res.status !== 404) {
        error = `${error ?? ""}${error ? "; " : ""}trace HTTP ${res.status}`;
      }
    } catch (caught) {
      error = `${error ?? ""}${error ? "; " : ""}trace fetch failed: ${
        caught instanceof Error ? caught.message : String(caught)
      }`;
    }
  }

  // Local checkAnswer pass with the lab specs + known tools (plans/props).
  const checked = checkAnswer(answerText, {
    specs: labComponentSpecs(),
    tools: Object.fromEntries(KNOWN_TOOLS.map((name) => [name, {}])),
  });
  const plans = checked.plans.map((plan) => {
    const rawSource = (plan as unknown as { source?: unknown }).source;
    const sourceName =
      typeof rawSource === "string"
        ? rawSource
        : rawSource !== null &&
            typeof rawSource === "object" &&
            typeof (rawSource as { name?: unknown }).name === "string"
          ? ((rawSource as { name: string }).name)
          : undefined;
    const rawBinding = (plan as unknown as { binding?: unknown }).binding;
    const bind =
      typeof rawBinding === "string"
        ? rawBinding
        : rawBinding !== null &&
            typeof rawBinding === "object" &&
            typeof (rawBinding as { key?: unknown }).key === "string"
          ? (rawBinding as { key: string }).key
          : undefined;
    return {
      key: plan.key,
      name: plan.name,
      ...(sourceName !== undefined ? { source: sourceName } : {}),
      ...(bind !== undefined ? { bind } : {}),
    };
  });
  const stats = (trace?.stats ?? checked.stats) as Record<string, unknown>;
  const diagnosticCodes = Array.from(
    new Set([
      ...(trace?.diagnostics ?? []).map((d) => String(d.code ?? "UNKNOWN")),
      ...checked.diagnostics.map((d) => d.code),
    ]),
  );
  const schedulerCounters =
    trace?.scheduler !== null &&
    trace?.scheduler !== undefined &&
    trace.scheduler.counters !== null &&
    typeof trace.scheduler.counters === "object"
      ? (trace.scheduler.counters as Record<string, unknown>)
      : null;
  const logicFunctionNames = Array.isArray(
    (stats as { logicFunctionNames?: unknown }).logicFunctionNames,
  )
    ? ((stats as { logicFunctionNames: unknown[] }).logicFunctionNames as unknown[]).map(
        String,
      )
    : checked.stats.logicFunctionNames ?? [];

  const failures: string[] = [];
  const checks: Record<string, boolean | number | string | null> = {};
  const doneT = trace?.traceDoneMs ?? live.doneMs;
  const patches = trace?.tracePatches ?? live.patches;
  const traceDiagnostics = trace?.diagnostics ?? [];
  const hasErrorDiagnostic = traceDiagnostics.some((d) => d.severity === "error");
  const valid = stats.valid === true;
  const patchBeforeDone = (key?: string): boolean => {
    const relevant = key
      ? patches.filter((p) => p.key === key)
      : patches;
    if (relevant.length === 0 || doneT === null) return false;
    return relevant.every((p) => p.tMs < doneT);
  };
  const text = answerText;
  const planNames = plans.map((plan) => plan.name);

  checks.valid = valid;
  checks.hasErrorDiagnostic = hasErrorDiagnostic;
  checks.tags = typeof stats.tags === "number" ? stats.tags : null;
  checks.nodes = typeof stats.nodes === "number" ? stats.nodes : null;
  checks.plans = typeof stats.plans === "number" ? stats.plans : null;
  checks.logicFunctions =
    typeof stats.logicFunctions === "number" ? stats.logicFunctions : null;
  checks.patchBeforeDone = patchBeforeDone();
  checks.finishReason = live.finishReason;
  if (!valid) failures.push("checkAnswer valid=false");
  if (hasErrorDiagnostic) failures.push("server error diagnostics present");
  if (error !== null) failures.push(`stream error: ${error}`);
  if (live.finishReason !== "stop") failures.push(`finishReason=${live.finishReason}`);

  if (scenarioId === "weather-compare") {
    const rowTwo = /<Row\b[^>]*columns=\{?2\}?/.test(text);
    const cardCount = planNames.filter((name) => name === "Card").length;
    const weatherCards = plans.filter(
      (plan) => plan.name === "WeatherCard" && plan.source === "weather.forecast",
    );
    const weatherStats = plans.filter(
      (plan) => plan.name === "Stat" && plan.source === "weather.forecast",
    );
    const weatherPlans = [...weatherCards, ...weatherStats];
    const ids = weatherPlans.map((plan) => plan.key);
    const comparisonLayout = rowTwo && (cardCount >= 2 || weatherCards.length >= 2);
    checks.rowColumns2 = rowTwo;
    checks.cardCount = cardCount;
    checks.weatherCardCount = weatherCards.length;
    checks.weatherStatCount = weatherStats.length;
    checks.weatherPlanCount = weatherPlans.length;
    checks.patchBeforeDone = patchBeforeDone();
    checks.patchCount = patches.length;
    if (!comparisonLayout) {
      failures.push("missing side-by-side comparison layout (Row columns={2} with two Cards or WeatherCards)");
    }
    if (weatherPlans.length < 2 || new Set(ids).size < 2) {
      failures.push(`expected 2 source-bound weather components, got ${ids.join(",")}`);
    }
    if (patches.length < 2) failures.push(`expected 2 weather patches, got ${patches.length}`);
    if (!patchBeforeDone()) failures.push("weather patches not all before done");
    if (patches.some((p) => p.kind === "error")) failures.push("weather patch error");
  } else if (scenarioId === "bagel-scaling") {
    const slider = plans.find((plan) => plan.name === "Slider");
    const sliderBound = slider?.bind !== undefined || /<Slider\b[^>]*bind=/.test(text);
    const dynamic =
      /state\.[A-Za-z_]/.test(text) || logicFunctionNames.length > 0;
    checks.sliderPlan = slider !== undefined;
    checks.sliderBound = sliderBound;
    checks.hasDynamicState = dynamic;
    checks.logicFunctions = typeof stats.logicFunctions === "number" ? stats.logicFunctions : 0;
    if (slider === undefined) failures.push("missing Slider plan");
    if (!sliderBound) failures.push("Slider is not bound to state");
    if (!dynamic) failures.push("missing dynamic state/logic expression");
  } else if (scenarioId === "pace-5k") {
    const chart = plans.find(
      (plan) => plan.name === "Chart" && plan.source === "pace.history",
    );
    const pacePatch = patches.find((p) => p.key === (chart?.key ?? "pace"));
    checks.chartSourcePace = chart !== undefined;
    checks.patchKind = pacePatch?.kind ?? null;
    checks.patchBeforeDone = patchBeforeDone(chart?.key ?? "pace");
    if (chart === undefined) failures.push("missing Chart source pace.history");
    if (pacePatch === undefined) failures.push("missing pace patch");
    else if (pacePatch.kind !== "data") failures.push("pace patch was error");
    if (!patchBeforeDone(chart?.key ?? "pace")) failures.push("pace patch not before done");
  } else if (scenarioId === "draft-diff") {
    const diff = plans.find((plan) => plan.name === "Diff");
    const hasSplit = /<Diff\b[^>]*mode=["']split["']/.test(text);
    const hasThursday = text.includes("Thursday");
    const hasFriday = text.includes("Friday");
    checks.diffPlan = diff !== undefined;
    // Unified is the default Diff mode; accept an omitted mode prop.
    checks.unifiedMode = diff !== undefined && !hasSplit;
    checks.mentionsThursday = hasThursday;
    checks.mentionsFriday = hasFriday;
    if (diff === undefined) failures.push("missing Diff plan");
    if (hasSplit) failures.push("Diff used split mode for the draft change request");
    if (!hasThursday || !hasFriday) failures.push("draft strings missing key edits");
    if (diagnosticCodes.includes("E_EXPR_PARSE")) failures.push("E_EXPR_PARSE present");
  } else if (scenarioId === "quiz-form") {
    for (const name of ["Select", "Input", "Checkbox", "Button"]) {
      const present = planNames.includes(name);
      checks[`has${name}`] = present;
      if (!present) failures.push(`missing ${name} plan`);
    }
    checks.logicFunctions = typeof stats.logicFunctions === "number" ? stats.logicFunctions : 0;
    checks.hasBoundControl =
      plans.some((plan) => plan.bind !== undefined) || /\bbind=/.test(text);
    checks.hasButtonAction = /<Button\b[^>]*onPress=/.test(text);
    if (!checks.hasBoundControl) failures.push("missing bound form control");
    if (!checks.hasButtonAction) failures.push("missing Button action");
  } else if (scenarioId === "chit-chat") {
    const tags = typeof stats.tags === "number" ? stats.tags : -1;
    const nodes = typeof stats.nodes === "number" ? stats.nodes : -1;
    checks.tags = tags;
    checks.nodes = nodes;
    if (tags !== 0) failures.push(`expected tags=0, got ${tags}`);
    if (nodes !== 0) failures.push(`expected nodes=0, got ${nodes}`);
    if (checked.plans.length !== 0) failures.push("expected 0 component plans");
  } else if (scenarioId === "image-search") {
    const image = plans.find((plan) => plan.name === "Image");
    const imageKey = image?.key;
    const imagePatch =
      imageKey !== undefined
        ? patches.find((p) => p.key === imageKey)
        : undefined;
    checks.imagePlan = image !== undefined;
    checks.patchKind = imagePatch?.kind ?? null;
    checks.patchBeforeDone = imageKey !== undefined && patchBeforeDone(imageKey);
    if (image === undefined) failures.push("missing Image plan");
    if (imagePatch === undefined) failures.push("missing image patch");
    else if (imagePatch.kind !== "data") failures.push("image patch was error");
    if (!checks.patchBeforeDone) failures.push("image patch not before done");
  } else if (scenarioId === "custom-primitive") {
    for (const name of ["Box", "Text", "Canvas", "Button"]) {
      const present = planNames.includes(name);
      checks[`has${name}`] = present;
      if (!present) failures.push(`missing ${name} plan`);
    }
    checks.logicFunctions = typeof stats.logicFunctions === "number" ? stats.logicFunctions : 0;
    checks.hasCanvasDraw = /<Canvas\b[^>]*draw=/.test(text);
    checks.hasLogicFunctions = logicFunctionNames.length > 0;
    if (!checks.hasCanvasDraw) failures.push("missing Canvas draw function reference");
    if (!checks.hasLogicFunctions) failures.push("missing Canvas draw logic function");
    for (const code of ["E_LOGIC_PARSE", "E_LOGIC_BUDGET", "E_CANVAS_BUDGET", "W_CANVAS_INVALID"]) {
      if (diagnosticCodes.includes(code)) failures.push(`diagnostic ${code}`);
    }
  }

  return {
    scenario: scenarioId,
    model,
    requestedModel:
      MODELS.find((entry) => entry.id === model)?.requested ?? model,
    family,
    traceId,
    ok: error === null,
    error,
    pass: failures.length === 0,
    failures,
    checks,
    live,
    trace,
    stats: trace?.stats ?? null,
    diagnosticCodes,
    schedulerCounters,
    answerChars: answerText.length,
    answerPreview: answerText.slice(0, 400),
    plans,
    logicFunctionNames,
    timestamp: new Date().toISOString(),
  };
}

async function runWithRetry(
  gateway: string,
  scenarioId: string,
  model: string,
  family: string,
  timeoutMs: number,
): Promise<RunSummary> {
  let last: RunSummary | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runOnce(gateway, scenarioId, model, family, timeoutMs);
    last = result;
    const errorText = `${result.error ?? ""} ${result.live.streamError ?? ""}`;
    const transient =
      !result.pass &&
      (errorText.includes("timeout") ||
        /HTTP (429|5\d\d)/.test(errorText) ||
        errorText.includes("fetch failed") ||
        errorText.includes("rate limit") ||
        errorText.includes("速率限制") ||
        result.live.finishReason === "error");
    if (!transient || attempt === 1) return result;
    await sleep(4000);
  }
  return last as RunSummary;
}

interface SummaryFile {
  generatedAt: string;
  gateway: string;
  models: Array<{ id: string; requested?: string; family: string }>;
  scenarios: string[];
  runs: RunSummary[];
}

async function main(): Promise<void> {
  const options = parseCli(process.argv.slice(2));
  // Validate prompt builder works before hitting the network.
  const promptChars = labSystemPrompt().length;
  console.log(
    `[run-scenarios] gateway=${options.gateway} concurrency=${options.concurrency} promptChars=${promptChars} tools=${Object.keys(LAB_PROMPT_TOOLS).join(",")}`,
  );
  const pairs: Array<{ scenario: string; model: (typeof MODELS)[number] }> = [];
  for (const scenarioId of MATRIX_SCENARIOS) {
    for (const model of MODELS) {
      const key = `${scenarioId}:${model.id}`;
      if (options.only.size > 0 && !options.only.has(key) && !options.only.has(scenarioId) && !options.only.has(model.id)) {
        continue;
      }
      pairs.push({ scenario: scenarioId, model });
    }
  }
  const results: RunSummary[] = [];
  const pending = [...pairs];
  const familyBusy = new Set<string>();
  const workers = Array.from({ length: Math.min(options.concurrency, pairs.length) }, async () => {
    while (true) {
      if (pending.length === 0 && familyBusy.size === 0) return;
      // Serialize requests per model family so slow/rate-limited providers
      // (GLM) never receive two concurrent requests while other families run.
      const index = pending.findIndex(
        (pair) => !familyBusy.has(pair.model.family),
      );
      if (index < 0) {
        if (pending.length === 0) return;
        await sleep(100);
        continue;
      }
      const [pair] = pending.splice(index, 1);
      familyBusy.add(pair.model.family);
      const started = Date.now();
      try {
        const summary = await runWithRetry(
          options.gateway,
          pair.scenario,
          pair.model.id,
          pair.model.family,
          options.timeoutMs,
        );
        results.push(summary);
        console.log(
          `[${results.length}/${pairs.length}] ${pair.scenario} · ${pair.model.family} => ${summary.pass ? "PASS" : "FAIL"} (${Date.now() - started}ms) ${summary.failures.join("; ")}`,
        );
      } finally {
        familyBusy.delete(pair.model.family);
      }
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => {
    const si =
      MATRIX_SCENARIOS.indexOf(a.scenario as (typeof MATRIX_SCENARIOS)[number]) -
      MATRIX_SCENARIOS.indexOf(b.scenario as (typeof MATRIX_SCENARIOS)[number]);
    if (si !== 0) return si;
    return a.family.localeCompare(b.family);
  });

  const summary: SummaryFile = {
    generatedAt: new Date().toISOString(),
    gateway: options.gateway,
    models: MODELS.map((model) => ({
      id: model.id,
      requested: model.requested,
      family: model.family,
    })),
    scenarios: [...SCENARIO_IDS],
    runs: results,
  };

  if (options.merge !== undefined && existsSync(options.merge)) {
    const previous = JSON.parse(readFileSync(options.merge, "utf8")) as SummaryFile;
    const byKey = new Map<string, RunSummary>();
    for (const run of previous.runs) {
      byKey.set(`${run.scenario}:${run.family}`, run);
    }
    for (const run of results) byKey.set(`${run.scenario}:${run.family}`, run);
    const merged = Array.from(byKey.values()).sort((a, b) => {
      const si =
        MATRIX_SCENARIOS.indexOf(a.scenario as (typeof MATRIX_SCENARIOS)[number]) -
        MATRIX_SCENARIOS.indexOf(b.scenario as (typeof MATRIX_SCENARIOS)[number]);
      if (si !== 0) return si;
      return a.family.localeCompare(b.family);
    });
    summary.runs = merged;
  }

  const outPath = path.resolve(options.out);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  const passed = summary.runs.filter((run) => run.pass).length;
  console.log(
    `[run-scenarios] wrote ${outPath} (${passed}/${summary.runs.length} passing)`,
  );
}

await main();
