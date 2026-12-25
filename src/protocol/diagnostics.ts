/**
 * Diagnostic types, normative diagnostic codes, and the bounded diagnostic
 * collector for protocol `iui/1` (SPEC §3.8).
 */

export type DiagnosticSeverity = "error" | "warning" | "info";

export const E_TAG_UNCLOSED = "E_TAG_UNCLOSED" as const;
export const E_TAG_MALFORMED = "E_TAG_MALFORMED" as const;
export const E_EXPR_PARSE = "E_EXPR_PARSE" as const;
export const E_EXPR_BUDGET = "E_EXPR_BUDGET" as const;
export const E_ANSWER_TOO_LARGE = "E_ANSWER_TOO_LARGE" as const;
export const E_COMPONENT_THREW = "E_COMPONENT_THREW" as const;
export const E_FRAME_INVALID = "E_FRAME_INVALID" as const;

export const W_UNKNOWN_COMPONENT = "W_UNKNOWN_COMPONENT" as const;
export const W_UNKNOWN_PROP = "W_UNKNOWN_PROP" as const;
export const W_PROP_TYPE = "W_PROP_TYPE" as const;
export const W_PROP_REQUIRED = "W_PROP_REQUIRED" as const;
export const W_RESERVED_NAME = "W_RESERVED_NAME" as const;
export const W_SPREAD_UNSUPPORTED = "W_SPREAD_UNSUPPORTED" as const;
export const W_UNKNOWN_ACTION = "W_UNKNOWN_ACTION" as const;
export const W_INVALID_ACTION = "W_INVALID_ACTION" as const;
export const W_UNKNOWN_TOOL = "W_UNKNOWN_TOOL" as const;
export const W_SOURCE_NO_ID = "W_SOURCE_NO_ID" as const;
export const W_DUPLICATE_ID = "W_DUPLICATE_ID" as const;
export const W_TAG_MISMATCH = "W_TAG_MISMATCH" as const;
export const W_EXPR_EVAL = "W_EXPR_EVAL" as const;
export const W_URL_BLOCKED = "W_URL_BLOCKED" as const;
export const W_ACTION_FAILED = "W_ACTION_FAILED" as const;
export const W_DIAGNOSTIC_LIMIT = "W_DIAGNOSTIC_LIMIT" as const;

export const E_LOGIC_PARSE = "E_LOGIC_PARSE" as const;
export const E_LOGIC_BUDGET = "E_LOGIC_BUDGET" as const;
export const E_CANVAS_BUDGET = "E_CANVAS_BUDGET" as const;
export const W_LOGIC_ERROR = "W_LOGIC_ERROR" as const;
export const W_LOGIC_WRITE_IN_EXPR = "W_LOGIC_WRITE_IN_EXPR" as const;
export const W_DUPLICATE_LOGIC = "W_DUPLICATE_LOGIC" as const;
export const W_CANVAS_INVALID = "W_CANVAS_INVALID" as const;

/** Every normative diagnostic code in SPEC §3.8, in specification order. */
export const DIAGNOSTIC_CODES = [
  E_TAG_UNCLOSED,
  E_TAG_MALFORMED,
  E_EXPR_PARSE,
  E_EXPR_BUDGET,
  E_ANSWER_TOO_LARGE,
  E_COMPONENT_THREW,
  E_FRAME_INVALID,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
  W_PROP_TYPE,
  W_PROP_REQUIRED,
  W_RESERVED_NAME,
  W_SPREAD_UNSUPPORTED,
  W_UNKNOWN_ACTION,
  W_INVALID_ACTION,
  W_UNKNOWN_TOOL,
  W_SOURCE_NO_ID,
  W_DUPLICATE_ID,
  W_TAG_MISMATCH,
  W_EXPR_EVAL,
  W_URL_BLOCKED,
  W_ACTION_FAILED,
  W_DIAGNOSTIC_LIMIT,
  E_LOGIC_PARSE,
  E_LOGIC_BUDGET,
  E_CANVAS_BUDGET,
  W_LOGIC_ERROR,
  W_LOGIC_WRITE_IN_EXPR,
  W_DUPLICATE_LOGIC,
  W_CANVAS_INVALID,
] as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export interface Diagnostic {
  code: DiagnosticCode;
  severity: DiagnosticSeverity;
  message: string;
  key?: string;
  attr?: string;
  detail?: unknown;
}

export interface DiagnosticInit {
  severity?: DiagnosticSeverity;
  key?: string;
  attr?: string;
  detail?: unknown;
}

export interface DiagnosticInput {
  code: DiagnosticCode;
  message: string;
  severity?: DiagnosticSeverity;
  key?: string;
  attr?: string;
  detail?: unknown;
}

/** Default per-answer diagnostic cap (SPEC §3.8, §4.2 `maxDiagnostics`). */
export const MAX_DIAGNOSTICS = 100;

/** `E_*` codes are errors, `W_*` codes are warnings; anything else is info. */
export function severityForCode(code: DiagnosticCode): DiagnosticSeverity {
  if (code.charAt(0) === "E") return "error";
  if (code.charAt(0) === "W") return "warning";
  return "info";
}

export function createDiagnostic(
  code: DiagnosticCode,
  message: string,
  init: DiagnosticInit = {},
): Diagnostic {
  const diagnostic: Diagnostic = {
    code,
    severity: init.severity ?? severityForCode(code),
    message,
  };
  if (init.key !== undefined) diagnostic.key = init.key;
  if (init.attr !== undefined) diagnostic.attr = init.attr;
  if (init.detail !== undefined) diagnostic.detail = init.detail;
  return diagnostic;
}

function normalizeDiagnostic(input: Diagnostic | DiagnosticInput): Diagnostic {
  const diagnostic: Diagnostic = {
    code: input.code,
    severity: input.severity ?? severityForCode(input.code),
    message: input.message,
  };
  if (input.key !== undefined) diagnostic.key = input.key;
  if (input.attr !== undefined) diagnostic.attr = input.attr;
  if (input.detail !== undefined) diagnostic.detail = input.detail;
  return diagnostic;
}

function detailFingerprint(detail: unknown): string {
  if (detail === undefined) return "";
  if (typeof detail === "string") return detail;
  if (typeof detail === "number" || typeof detail === "boolean" || detail === null) {
    return String(detail);
  }
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

function diagnosticKey(diagnostic: Diagnostic): string {
  return [
    diagnostic.code,
    diagnostic.severity,
    diagnostic.key ?? "",
    diagnostic.attr ?? "",
    diagnostic.message,
    detailFingerprint(diagnostic.detail),
  ].join("\u0000");
}

export interface DiagnosticCollectorOptions {
  /** Maximum diagnostics kept (including the merged `W_DIAGNOSTIC_LIMIT`). Default 100. */
  maxDiagnostics?: number;
}

/**
 * Bounded diagnostic list: duplicates (same code, severity, key, attr,
 * message and detail) are dropped, and overflow beyond `maxDiagnostics`
 * collapses into one trailing `W_DIAGNOSTIC_LIMIT` entry.
 */
export class DiagnosticCollector {
  readonly maxDiagnostics: number;
  private items: Diagnostic[] = [];
  private seen = new Set<string>();
  private suppressed = 0;
  private limitIndex = -1;

  constructor(maxOrOptions: number | DiagnosticCollectorOptions = MAX_DIAGNOSTICS) {
    const raw =
      typeof maxOrOptions === "number"
        ? maxOrOptions
        : (maxOrOptions.maxDiagnostics ?? MAX_DIAGNOSTICS);
    const normalized = Math.floor(raw);
    this.maxDiagnostics = normalized >= 1 ? normalized : 1;
  }

  /** Number of diagnostics currently held (always <= `maxDiagnostics`). */
  get size(): number {
    return this.items.length;
  }

  /** Number of unique diagnostics hidden by the cap. */
  get suppressedCount(): number {
    return this.suppressed;
  }

  /** True once overflow merged diagnostics into `W_DIAGNOSTIC_LIMIT`. */
  get limitReached(): boolean {
    return this.limitIndex >= 0;
  }

  /**
   * Add one diagnostic. Returns true when it was added as a regular entry;
   * false when it was a duplicate or was folded into the limit entry.
   */
  add(input: Diagnostic | DiagnosticInput): boolean {
    const diagnostic = normalizeDiagnostic(input);
    // Once capped, do not fingerprint or remember further diagnostics: an
    // endless stream of unique untrusted diagnostics must not grow memory.
    if (this.limitIndex >= 0) {
      this.suppressed += 1;
      this.updateLimitDiagnostic();
      return false;
    }
    const key = diagnosticKey(diagnostic);
    if (this.seen.has(key)) return false;
    this.seen.add(key);

    if (this.items.length < this.maxDiagnostics) {
      this.items.push(diagnostic);
      return true;
    }

    // Overflow: reserve the last slot for W_DIAGNOSTIC_LIMIT. `seen` holds at
    // most `maxDiagnostics + 1` keys and is no longer added to afterwards.
    if (this.items.length === this.maxDiagnostics) {
      const evicted = this.items.pop();
      if (evicted !== undefined) {
        // Its key stays in `seen` so re-reporting it does not inflate the count.
        this.suppressed += 1;
      }
    }
    this.suppressed += 1;
    this.limitIndex = this.items.length;
    this.items.push(this.makeLimitDiagnostic());
    return false;
  }

  /** Convenience helper that infers severity from the code prefix. */
  report(
    code: DiagnosticCode,
    message: string,
    init: DiagnosticInit = {},
  ): boolean {
    return this.add(createDiagnostic(code, message, init));
  }

  addAll(inputs: readonly (Diagnostic | DiagnosticInput)[]): void {
    for (const input of inputs) this.add(input);
  }

  /** Snapshot of the current diagnostics (safe to hand to hosts/store). */
  list(): Diagnostic[] {
    return this.items.slice();
  }

  diagnostics(): Diagnostic[] {
    return this.list();
  }

  hasCode(code: DiagnosticCode): boolean {
    for (const item of this.items) {
      if (item.code === code) return true;
    }
    return false;
  }

  clear(): void {
    this.items = [];
    this.seen.clear();
    this.suppressed = 0;
    this.limitIndex = -1;
  }

  private makeLimitDiagnostic(): Diagnostic {
    return createDiagnostic(
      W_DIAGNOSTIC_LIMIT,
      `Diagnostic limit reached (${this.maxDiagnostics}); ${this.suppressed} diagnostics suppressed`,
      {
        detail: { limit: this.maxDiagnostics, suppressed: this.suppressed },
      },
    );
  }

  private updateLimitDiagnostic(): void {
    if (this.limitIndex < 0) return;
    this.items[this.limitIndex] = this.makeLimitDiagnostic();
  }
}

export function createDiagnosticCollector(
  maxOrOptions: number | DiagnosticCollectorOptions = MAX_DIAGNOSTICS,
): DiagnosticCollector {
  return new DiagnosticCollector(maxOrOptions);
}
