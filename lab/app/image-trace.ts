/**
 * Pure image-scenario timeline/validation helpers (SPEC §8.2, §8.3 scenario 6;
 * IU-035).
 *
 * The same helper computes early-trigger metrics from either:
 * - live recorded frames (`{ t, ...frame }` entries recorded by the lab host
 *   while streaming), or
 * - a gateway trace's timed entries (`GET /traces/:id` -> `entries`).
 *
 * No NSH views, timers, network or side effects: fully unit-testable offline.
 */

import type { Diagnostic } from "nsh-intelligent-ui";

export const TRACE_DIAGNOSTICS_TYPE = "trace.diagnostics";
export const IMAGE_SEARCH_SOURCE = "image.search";

export interface ImageTimelineEntry {
  t?: number;
  type?: string;
  [key: string]: unknown;
}

export interface ValidationDiagnostic {
  code: string;
  severity: string;
  message: string;
}

export interface ValidationSummary {
  /** True when stats/diagnostics came from a gateway trace or local store. */
  available: boolean;
  source?: "trace" | "local";
  valid?: boolean;
  chars?: number;
  tags?: number;
  nodes?: number;
  plans?: number;
  logicBlocks?: number;
  logicFunctions?: number;
  diagnosticTotal?: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  codes: string[];
  diagnostics: ValidationDiagnostic[];
}

export type ImageDisplayState =
  | "waiting"
  | "skeleton"
  | "image"
  | "blocked"
  | "error";

export interface ImageMetrics {
  tagId?: string;
  tagClosed: boolean;
  tTagMs?: number;
  tPatchMs?: number;
  tDoneMs?: number;
  leadMs?: number;
  patchBeforeDone: boolean;
  tagClosedBeforePatch: boolean;
  patchKey?: string;
  patchKind: "none" | "data" | "error";
  patchError?: string;
  imageSrc?: string;
  imageHost?: string;
  srcAllowed?: boolean;
  imageState: ImageDisplayState;
  validation?: ValidationSummary;
}

export interface ComputeImageMetricsOptions {
  allowedHosts?: readonly string[];
  validation?: ValidationSummary;
  targetKey?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripTrailingDot(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

function isLoopbackHostname(hostname: string): boolean {
  const host = stripTrailingDot(hostname);
  if (host === "localhost") return true;
  if (host === "[::1]" || host === "::1") return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts[0] !== "127") return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const octet = Number(part);
    if (!Number.isFinite(octet) || octet < 0 || octet > 255) return false;
  }
  return true;
}

function hostMatches(hostname: string, pattern: string): boolean {
  const host = stripTrailingDot(hostname.toLowerCase());
  const raw =
    typeof pattern === "string"
      ? stripTrailingDot(pattern.trim().toLowerCase())
      : "";
  if (raw.length === 0 || host.length === 0) return false;
  if (raw.slice(0, 2) === "*.") {
    const base = raw.slice(2);
    if (base.length === 0) return false;
    return host.length > base.length + 1 && host.endsWith(`.${base}`);
  }
  return host === raw;
}

/**
 * Mirror of the runtime image allowlist (`src/answer/url.ts`): `https:` with
 * an allowlisted host, plus loopback `http:` for local development. Rejects
 * `javascript:`, `data:`, credentials, and malformed URLs.
 */
export function isAllowedLabImageUrl(
  url: string,
  allowedHosts: readonly string[] = [],
): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) return false;
  if (parsed.port.length > 0) {
    if (!/^\d{1,5}$/.test(parsed.port)) return false;
    const numeric = Number(parsed.port);
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 65535) return false;
  }
  const hostname = stripTrailingDot(parsed.hostname.toLowerCase());
  if (hostname.length === 0) return false;
  if (parsed.protocol === "http:") return isLoopbackHostname(hostname);
  if (parsed.protocol !== "https:") return false;
  if (!Array.isArray(allowedHosts)) return false;
  for (const pattern of allowedHosts) {
    if (hostMatches(hostname, pattern)) return true;
  }
  return false;
}

export interface ImageTagMatch {
  /** The complete `<Image ...>` opening tag text. */
  tag: string;
  id?: string;
  source?: string;
  /** Offset in the scanned text right after the closing `>` of the tag. */
  endOffset: number;
}

const IMAGE_TAG_RE = /<Image\b[^>]*>/g;
const ID_ATTR_RE = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/;
const SOURCE_ATTR_RE = /\bsource\s*=\s*(?:"([^"]+)"|'([^']+)')/;

/**
 * Find the first complete `<Image ...>` tag carrying a `source` attribute.
 * Leaf tags complete as soon as their `>` arrives (self-closing or not).
 */
export function findFirstImageSourceTag(
  raw: string,
  sourceName: string = IMAGE_SEARCH_SOURCE,
): ImageTagMatch | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  IMAGE_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null = IMAGE_TAG_RE.exec(raw);
  while (match !== null) {
    const tag = match[0];
    const sourceMatch = SOURCE_ATTR_RE.exec(tag);
    const source =
      sourceMatch !== null
        ? (sourceMatch[1] ?? sourceMatch[2])
        : undefined;
    if (source === sourceName) {
      const idMatch = ID_ATTR_RE.exec(tag);
      const id = idMatch !== null ? (idMatch[1] ?? idMatch[2]) : undefined;
      return {
        tag,
        ...(id !== undefined && id.length > 0 ? { id } : {}),
        source,
        endOffset: match.index + tag.length,
      };
    }
    match = IMAGE_TAG_RE.exec(raw);
  }
  return undefined;
}

export function extractImageSrc(data: unknown): string | undefined {
  if (typeof data === "string") {
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (!isPlainRecord(data)) return undefined;
  const raw =
    typeof data.src === "string"
      ? data.src
      : typeof data.url === "string"
        ? data.url
        : undefined;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function hostOf(url: string | undefined): string | undefined {
  if (url === undefined || url.length === 0) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.hostname.length > 0 ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

export function summarizeTraceValidation(
  stats: unknown,
  diagnostics: unknown,
): ValidationSummary {
  const summary: ValidationSummary = {
    available: true,
    source: "trace",
    errorCount: 0,
    warningCount: 0,
    infoCount: 0,
    codes: [],
    diagnostics: [],
  };
  if (isPlainRecord(stats)) {
    if (typeof stats.valid === "boolean") summary.valid = stats.valid;
    if (typeof stats.chars === "number") summary.chars = stats.chars;
    if (typeof stats.tags === "number") summary.tags = stats.tags;
    if (typeof stats.nodes === "number") summary.nodes = stats.nodes;
    if (typeof stats.plans === "number") summary.plans = stats.plans;
    if (typeof stats.logicBlocks === "number") {
      summary.logicBlocks = stats.logicBlocks;
    }
    if (typeof stats.logicFunctions === "number") {
      summary.logicFunctions = stats.logicFunctions;
    }
    if (isPlainRecord(stats.diagnostics)) {
      if (typeof stats.diagnostics.total === "number") {
        summary.diagnosticTotal = stats.diagnostics.total;
      }
    }
  }
  if (Array.isArray(diagnostics)) {
    for (const item of diagnostics) {
      if (!isPlainRecord(item)) continue;
      const code = typeof item.code === "string" ? item.code : "UNKNOWN";
      const severity =
        typeof item.severity === "string" ? item.severity : "info";
      const message = typeof item.message === "string" ? item.message : "";
      summary.diagnostics.push({ code, severity, message });
      if (summary.codes.indexOf(code) < 0) summary.codes.push(code);
      if (severity === "error") summary.errorCount += 1;
      else if (severity === "warning") summary.warningCount += 1;
      else summary.infoCount += 1;
    }
  }
  if (summary.diagnosticTotal === undefined && summary.diagnostics.length > 0) {
    summary.diagnosticTotal = summary.diagnostics.length;
  }
  return summary;
}

export function summarizeLocalDiagnostics(
  diagnostics: readonly Diagnostic[],
): ValidationSummary {
  const list: ValidationDiagnostic[] = [];
  const codes: string[] = [];
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const diagnostic of diagnostics) {
    list.push({
      code: diagnostic.code,
      severity: diagnostic.severity,
      message: diagnostic.message,
    });
    if (codes.indexOf(diagnostic.code) < 0) codes.push(diagnostic.code);
    if (diagnostic.severity === "error") errorCount += 1;
    else if (diagnostic.severity === "warning") warningCount += 1;
    else infoCount += 1;
  }
  return {
    available: diagnostics.length > 0,
    source: "local",
    diagnosticTotal: diagnostics.length,
    errorCount,
    warningCount,
    infoCount,
    codes,
    diagnostics: list,
  };
}

function entryTime(entry: ImageTimelineEntry, fallback: number): number {
  return typeof entry.t === "number" && Number.isFinite(entry.t)
    ? entry.t
    : fallback;
}

/**
 * Compute early-trigger metrics from timed frame entries (trace or live).
 * Frame order decides `patchBeforeDone`; `t` values provide lead time.
 */
export function computeImageMetrics(
  entries: readonly ImageTimelineEntry[],
  options: ComputeImageMetricsOptions = {},
): ImageMetrics {
  const allowedHosts = options.allowedHosts ?? [];
  let rawText = "";
  let tagMatch: ImageTagMatch | undefined;
  let tagIndex: number | undefined;
  let tTagMs: number | undefined;
  let patchIndex: number | undefined;
  let tPatchMs: number | undefined;
  let doneIndex: number | undefined;
  let tDoneMs: number | undefined;
  let patchKey: string | undefined;
  let patchKind: "none" | "data" | "error" = "none";
  let patchError: string | undefined;
  let lastPatchData: unknown;
  let hasPatchData = false;
  let validation = options.validation;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isPlainRecord(entry)) continue;
    const type = typeof entry.type === "string" ? entry.type : "";
    const t = entryTime(entry, index);

    if (type === "answer.delta" && typeof entry.text === "string") {
      rawText += entry.text;
      if (tagMatch === undefined) {
        const match = findFirstImageSourceTag(rawText);
        if (match !== undefined) {
          tagMatch = match;
          tagIndex = index;
          tTagMs = t;
        }
      }
      continue;
    }

    if (type === "answer.patch") {
      const key = typeof entry.key === "string" ? entry.key : undefined;
      if (key === undefined) continue;
      if (options.targetKey !== undefined && key !== options.targetKey) continue;
      if (tagMatch !== undefined && tagMatch.id !== undefined && key !== tagMatch.id) {
        continue;
      }
      if (patchIndex === undefined) {
        patchIndex = index;
        tPatchMs = t;
        patchKey = key;
      }
      if (typeof entry.error === "string") {
        patchKind = "error";
        patchError = entry.error;
        lastPatchData = undefined;
        hasPatchData = false;
      } else if ("data" in entry) {
        patchKind = "data";
        patchError = undefined;
        lastPatchData = entry.data;
        hasPatchData = true;
      }
      continue;
    }

    if (type === "answer.done" && doneIndex === undefined) {
      doneIndex = index;
      tDoneMs = t;
      continue;
    }

    if (type === TRACE_DIAGNOSTICS_TYPE && validation === undefined) {
      validation = summarizeTraceValidation(entry.stats, entry.diagnostics);
    }
  }

  const tagClosed = tagMatch !== undefined;
  const imageSrc = hasPatchData ? extractImageSrc(lastPatchData) : undefined;
  const imageHost = hostOf(imageSrc);
  let srcAllowed: boolean | undefined;
  let imageState: ImageDisplayState;
  if (patchKind === "none") {
    imageState = tagClosed ? "skeleton" : "waiting";
  } else if (patchKind === "error") {
    imageState = "error";
  } else if (imageSrc === undefined) {
    imageState = "error";
    srcAllowed = false;
  } else {
    srcAllowed = isAllowedLabImageUrl(imageSrc, allowedHosts);
    imageState = srcAllowed ? "image" : "blocked";
  }

  const patchBeforeDone =
    patchIndex !== undefined &&
    doneIndex !== undefined &&
    patchIndex < doneIndex;
  const tagClosedBeforePatch =
    tagIndex !== undefined &&
    patchIndex !== undefined &&
    tagIndex <= patchIndex;
  const leadMs =
    tPatchMs !== undefined && tDoneMs !== undefined
      ? tDoneMs - tPatchMs
      : undefined;

  return {
    ...(tagMatch?.id !== undefined ? { tagId: tagMatch.id } : {}),
    tagClosed,
    ...(tTagMs !== undefined ? { tTagMs } : {}),
    ...(tPatchMs !== undefined ? { tPatchMs } : {}),
    ...(tDoneMs !== undefined ? { tDoneMs } : {}),
    ...(leadMs !== undefined ? { leadMs } : {}),
    patchBeforeDone,
    tagClosedBeforePatch,
    ...(patchKey !== undefined ? { patchKey } : {}),
    patchKind,
    ...(patchError !== undefined ? { patchError } : {}),
    ...(imageSrc !== undefined ? { imageSrc } : {}),
    ...(imageHost !== undefined ? { imageHost } : {}),
    ...(srcAllowed !== undefined ? { srcAllowed } : {}),
    imageState,
    ...(validation !== undefined ? { validation } : {}),
  };
}

export function imageStateLabel(state: ImageDisplayState): string {
  switch (state) {
    case "waiting":
      return "Waiting for tag";
    case "skeleton":
      return "Skeleton (loading placeholder)";
    case "image":
      return "Image (allowed URL)";
    case "blocked":
      return "Placeholder (blocked URL)";
    case "error":
      return "Placeholder (tool error)";
    default:
      return "Unknown";
  }
}

export function formatTimelineLine(label: string, value: number | undefined, suffix = "ms"): string {
  return `${label}: ${value !== undefined ? `t=${value} ${suffix}` : "waiting"}`;
}

export function validationStatsLine(validation: ValidationSummary | undefined): string {
  if (validation === undefined || !validation.available) {
    return "Server validation: pending (no trace yet)";
  }
  const parts: string[] = [];
  if (validation.source === "trace") {
    if (validation.valid !== undefined) parts.push(`valid=${String(validation.valid)}`);
    if (validation.chars !== undefined) parts.push(`chars=${validation.chars}`);
    if (validation.tags !== undefined) parts.push(`tags=${validation.tags}`);
    if (validation.nodes !== undefined) parts.push(`nodes=${validation.nodes}`);
    if (validation.plans !== undefined) parts.push(`plans=${validation.plans}`);
    if (validation.logicBlocks !== undefined) {
      parts.push(`logicBlocks=${validation.logicBlocks}`);
    }
    if (validation.logicFunctions !== undefined) {
      parts.push(`logicFunctions=${validation.logicFunctions}`);
    }
    const suffix = parts.length > 0 ? parts.join(" ") : "no stats recorded";
    return `Server validation: ${suffix}`;
  }
  return `Local diagnostics: total=${validation.diagnosticTotal ?? validation.diagnostics.length}`;
}

export function validationCountsLine(validation: ValidationSummary | undefined): string {
  if (validation === undefined || !validation.available) {
    return "Diagnostics: E=0 W=0 I=0";
  }
  const prefix = validation.source === "trace" ? "Server diagnostics" : "Local diagnostics";
  return `${prefix}: E=${validation.errorCount} W=${validation.warningCount} I=${validation.infoCount}`;
}
