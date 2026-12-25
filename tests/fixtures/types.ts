/**
 * Scenario corpus fixture schema (IU-032).
 *
 * Fixtures are pure data modules so they load cleanly inside hardened
 * `nsh test` (QuickJS VM): no node:fs/process imports, no bun:test imports.
 */

/** Static `checkAnswer` expectations (every fixture MUST pass these). */
export interface FixtureCheckExpect {
  /** Each code must appear in `checkAnswer(...).diagnostics`. */
  codes?: string[];
  /** None of these codes may appear in `checkAnswer(...).diagnostics`. */
  absentCodes?: string[];
  /** `result.stats.valid` must equal this when defined. */
  valid?: boolean;
  /** `result.diagnostics.length >= minDiagnostics` when defined. */
  minDiagnostics?: number;
  /** `result.diagnostics.length <= maxDiagnostics` when defined. */
  maxDiagnostics?: number;
}

/** Optional L2 runtime expectations (rendered under `<IntelligentAnswer>`). */
export interface FixtureRuntimeExpect {
  /** Each string expected among rendered texts (after mount / steps). */
  textIncludes?: string[];
  /** None of these strings may appear in any rendered text entry. */
  absentTextIncludes?: string[];
  /** Diagnostic codes expected after mount (exact set collected so far). */
  codes?: string[];
  /** Optional button/link text for the harness/tests to press. */
  pressLabel?: string;
  /** Multiple button/link texts to press in order (e.g. both blocked links). */
  pressLabels?: string[];
  /** Diagnostics expected after press(es) (exact cumulative set). */
  afterPressCodes?: string[];
  /** Texts expected after press(es). */
  afterPressTextIncludes?: string[];
}

/** One deterministic scenario fixture in the golden / bad / adversarial corpus. */
export interface ScenarioFixture {
  /** Unique kebab-case id. */
  id: string;
  category: "valid" | "edge" | "invalid" | "adversarial";
  title: string;
  /** Static deterministic IUI Markdown. */
  markdown: string;
  options?: {
    allowLogic?: boolean;
    allowInlineExpressions?: boolean;
    maxAnswerChars?: number;
    maxNodes?: number;
  };
  /** Extra ComponentSpec objects merged with `builtinSpecs()` for checkAnswer. */
  extraSpecs?: unknown[];
  /**
   * Harness registers the throwing `Thrower` stub component for this fixture.
   * Pair with `extraSpecs: [THROWER_SPEC]` so `checkAnswer` knows its spec.
   */
  hostComponents?: boolean;
  expect: FixtureCheckExpect;
  runtime?: FixtureRuntimeExpect;
}

/** Common clean expectation: zero diagnostics, valid, and no common errors. */
export const CLEAN_EXPECT: FixtureCheckExpect = {
  valid: true,
  codes: [],
  absentCodes: [
    "E_TAG_UNCLOSED",
    "E_TAG_MALFORMED",
    "E_EXPR_PARSE",
    "E_EXPR_BUDGET",
    "E_ANSWER_TOO_LARGE",
    "E_COMPONENT_THREW",
    "E_FRAME_INVALID",
    "E_LOGIC_PARSE",
    "E_LOGIC_BUDGET",
    "E_CANVAS_BUDGET",
    "W_UNKNOWN_COMPONENT",
    "W_UNKNOWN_PROP",
    "W_PROP_TYPE",
    "W_PROP_REQUIRED",
    "W_RESERVED_NAME",
    "W_SPREAD_UNSUPPORTED",
    "W_UNKNOWN_ACTION",
    "W_INVALID_ACTION",
    "W_UNKNOWN_TOOL",
    "W_SOURCE_NO_ID",
    "W_DUPLICATE_ID",
    "W_TAG_MISMATCH",
    "W_URL_BLOCKED",
    "W_ACTION_FAILED",
    "W_LOGIC_ERROR",
    "W_LOGIC_WRITE_IN_EXPR",
    "W_DUPLICATE_LOGIC",
    "W_CANVAS_INVALID",
  ],
  maxDiagnostics: 0,
};

/** Shared ComponentSpec for the throwing host stub fixture. */
export const THROWER_SPEC = {
  name: "Thrower",
  summary: "Host test component that throws during render",
  props: {
    label: { type: "string" },
  },
  children: "none",
};
