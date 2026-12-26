/**
 * Theme ecosystem adapter interface for `nsh-intelligent-ui`.
 *
 * Built-in components consume a small semantic token contract and can be
 * overridden per component name. A theme ecosystem (shadcn-nsh presets,
 * nsh-longbridge, a custom `nsh.json` theme, ...) describes its integration
 * with `defineAnswerTheme()`:
 *
 *  - `tokenMap`: map answer-ui semantic tokens to differently named host
 *    tokens (values become `var(--host-token)` in the generated NSH theme);
 *  - `theme`: explicit NSH theme cssVars for the answer-ui token contract;
 *  - `components`: optional built-in overrides (a plain implementation keeps
 *    the canonical spec; `{ spec, impl }` replaces both).
 *
 * `resolveAnswerTheme(adapter, hostTheme)` returns a ready NSH `Theme` object
 * (merged over the host theme when supplied), the merged `components` map,
 * and the list of missing contract tokens. Hosts apply the theme through
 * `nsh.json` `"theme"` or `setTheme()` and pass `themeAdapter={adapter}` to
 * `<IntelligentAnswer>`.
 */

import type { ComponentsInput } from "../answer/types";
import { BUILTIN_COMPONENT_NAMES } from "../prompt/builtin-specs";
import { builtinComponents } from "../ui/builtin-components";

// ---------------------------------------------------------------------------
// Token contract
// ---------------------------------------------------------------------------

/** Semantic color tokens consumed by the built-in components (Canvas included). */
export const ANSWER_THEME_COLOR_TOKENS = Object.freeze([
  "accent",
  "accent-foreground",
  "background",
  "border",
  "card",
  "card-foreground",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "destructive",
  "foreground",
  "input",
  "muted",
  "muted-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "ring",
  "secondary",
  "secondary-foreground",
] as const);

export type AnswerThemeColorToken = (typeof ANSWER_THEME_COLOR_TOKENS)[number];

/** Required contract tokens: the semantic colors plus the shared radius token. */
export const ANSWER_THEME_TOKENS = Object.freeze([
  ...ANSWER_THEME_COLOR_TOKENS,
  "radius",
] as const);

export type AnswerThemeToken = (typeof ANSWER_THEME_TOKENS)[number];

/**
 * Optional tokens: fonts follow NSH defaults when absent; sidebar tokens are
 * accepted by Canvas drawing commands and host shells but are not required by
 * the built-in answer components.
 */
export const ANSWER_THEME_OPTIONAL_TOKENS = Object.freeze([
  "font-sans",
  "font-mono",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
] as const);

export type AnswerThemeOptionalToken =
  (typeof ANSWER_THEME_OPTIONAL_TOKENS)[number];

const ALL_THEME_TOKENS = new Set<string>([
  ...ANSWER_THEME_TOKENS,
  ...ANSWER_THEME_OPTIONAL_TOKENS,
]);

// ---------------------------------------------------------------------------
// Adapter types
// ---------------------------------------------------------------------------

export interface AnswerThemeCssVars {
  theme?: Record<string, string | number>;
  light?: Record<string, string | number>;
  dark?: Record<string, string | number>;
}

/** NSH-compatible theme object (`nsh.json` `"theme"` / `setTheme()`). */
export interface AnswerTheme {
  cssVars: AnswerThemeCssVars;
}

export interface AnswerThemeAdapter {
  /** Stable ecosystem/preset id, e.g. `"shadcn-nsh/graphite"`. */
  id: string;
  /** Human label (defaults to `id`). */
  label?: string;
  /** Optional documentation note for host UI/debugging. */
  description?: string;
  /**
   * Answer-ui token -> host token alias. Values are NSH token names without
   * the leading `--` (e.g. `{ primary: "brand" }` generates
   * `primary: var(--brand)`).
   */
  tokenMap?: Partial<Record<AnswerThemeToken | AnswerThemeOptionalToken, string>>;
  /**
   * Explicit answer-ui token layer (NSH `Theme` shape). Host theme values win
   * when `mergeAnswerTheme` / `resolveAnswerTheme(adapter, hostTheme)` is used.
   */
  theme?: AnswerTheme;
  /**
   * Component overrides keyed by built-in name. A plain function replaces only
   * the implementation (canonical spec/allowlist stays); `{ spec, impl }`
   * replaces both.
   */
  components?: ComponentsInput;
}

export interface ResolvedAnswerTheme {
  id: string;
  label: string;
  /** NSH Theme object: merged over `hostTheme` when supplied, else the adapter layer. */
  theme: AnswerTheme;
  /** Built-ins merged with adapter component overrides. */
  components: ComponentsInput;
  /** Normalized token aliases. */
  tokenMap: Partial<Record<AnswerThemeToken | AnswerThemeOptionalToken, string>>;
  /** Required contract tokens not defined by `theme` (empty when complete). */
  missingTokens: readonly AnswerThemeToken[];
}

// ---------------------------------------------------------------------------
// Validation and normalization
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeTokenName(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("--") ? trimmed.slice(2) : trimmed;
}

function isTokenName(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/i.test(value);
}

function cloneCssVars(vars: AnswerThemeCssVars | undefined): AnswerThemeCssVars {
  const out: AnswerThemeCssVars = {};
  if (vars?.theme !== undefined) out.theme = { ...vars.theme };
  if (vars?.light !== undefined) out.light = { ...vars.light };
  if (vars?.dark !== undefined) out.dark = { ...vars.dark };
  return out;
}

function validateCssVarsSection(
  section: unknown,
  label: string,
): Record<string, string | number> | undefined {
  if (section === undefined) return undefined;
  if (!isPlainRecord(section)) {
    throw new TypeError(
      `nsh-intelligent-ui/theme: theme.cssVars.${label} must be an object`,
    );
  }
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(section)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else {
      throw new TypeError(
        `nsh-intelligent-ui/theme: theme.cssVars.${label}.${key} must be a string or finite number`,
      );
    }
  }
  return out;
}

function validateTheme(theme: unknown): AnswerTheme {
  if (!isPlainRecord(theme) || !isPlainRecord(theme.cssVars)) {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter.theme must have a cssVars object",
    );
  }
  const cssVars = theme.cssVars;
  const out: AnswerThemeCssVars = {};
  const themeSection = validateCssVarsSection(cssVars.theme, "theme");
  const lightSection = validateCssVarsSection(cssVars.light, "light");
  const darkSection = validateCssVarsSection(cssVars.dark, "dark");
  if (themeSection !== undefined) out.theme = themeSection;
  if (lightSection !== undefined) out.light = lightSection;
  if (darkSection !== undefined) out.dark = darkSection;
  return { cssVars: out };
}

const BUILTIN_NAMES = new Set<string>(BUILTIN_COMPONENT_NAMES);

function validateComponents(components: unknown): ComponentsInput {
  if (!isPlainRecord(components)) {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter.components must be an object",
    );
  }
  for (const [name, entry] of Object.entries(components)) {
    if (name.trim().length === 0) {
      throw new TypeError(
        "nsh-intelligent-ui/theme: component override names must be non-empty",
      );
    }
    if (typeof entry === "function") {
      if (!BUILTIN_NAMES.has(name)) {
        throw new TypeError(
          `nsh-intelligent-ui/theme: plain-function override "${name}" must target a built-in component; use { spec, impl } for custom components`,
        );
      }
      continue;
    }
    if (!isPlainRecord(entry) || !isPlainRecord(entry.spec)) {
      throw new TypeError(
        `nsh-intelligent-ui/theme: component override "${name}" must be a function or { spec, impl }`,
      );
    }
    const spec = entry.spec;
    if (typeof spec.name !== "string" || spec.name.length === 0) {
      throw new TypeError(
        `nsh-intelligent-ui/theme: component override "${name}" spec.name must be a non-empty string`,
      );
    }
    if (spec.name !== name) {
      throw new TypeError(
        `nsh-intelligent-ui/theme: component override "${name}" spec.name "${spec.name}" must match the registration key`,
      );
    }
    if (entry.impl !== undefined && typeof entry.impl !== "function") {
      throw new TypeError(
        `nsh-intelligent-ui/theme: component override "${name}" impl must be a function`,
      );
    }
  }
  return components as ComponentsInput;
}

function normalizeAdapter(input: AnswerThemeAdapter): Required<AnswerThemeAdapter> & {
  tokenMap: Partial<Record<AnswerThemeToken | AnswerThemeOptionalToken, string>>;
} {
  if (!isPlainRecord(input)) {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter must be an object",
    );
  }
  const raw = input as unknown as Record<string, unknown>;
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter.id must be a non-empty string",
    );
  }
  if (raw.label !== undefined && typeof raw.label !== "string") {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter.label must be a string",
    );
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    throw new TypeError(
      "nsh-intelligent-ui/theme: adapter.description must be a string",
    );
  }
  const tokenMap: Partial<
    Record<AnswerThemeToken | AnswerThemeOptionalToken, string>
  > = {};
  if (raw.tokenMap !== undefined) {
    if (!isPlainRecord(raw.tokenMap)) {
      throw new TypeError(
        "nsh-intelligent-ui/theme: adapter.tokenMap must be an object",
      );
    }
    for (const [token, value] of Object.entries(raw.tokenMap)) {
      if (!ALL_THEME_TOKENS.has(token)) {
        throw new TypeError(
          `nsh-intelligent-ui/theme: adapter.tokenMap has unknown answer token "${token}"`,
        );
      }
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new TypeError(
          `nsh-intelligent-ui/theme: adapter.tokenMap.${token} must be a token name`,
        );
      }
      const hostToken = normalizeTokenName(value);
      if (!isTokenName(hostToken)) {
        throw new TypeError(
          `nsh-intelligent-ui/theme: adapter.tokenMap.${token} is not a valid NSH token name`,
        );
      }
      tokenMap[token as AnswerThemeToken | AnswerThemeOptionalToken] = hostToken;
    }
  }
  const theme = raw.theme !== undefined ? validateTheme(raw.theme) : undefined;
  const components =
    raw.components !== undefined
      ? validateComponents(raw.components)
      : undefined;
  return {
    id: raw.id.trim(),
    label: typeof raw.label === "string" && raw.label.trim().length > 0
      ? raw.label.trim()
      : raw.id.trim(),
    description: typeof raw.description === "string" ? raw.description : "",
    tokenMap,
    theme: theme ?? { cssVars: {} },
    components: components ?? {},
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Define and validate a theme ecosystem adapter. Returns a normalized copy;
 * invalid token maps/themes/component overrides throw a `TypeError`.
 */
export function defineAnswerTheme(adapter: AnswerThemeAdapter): AnswerThemeAdapter {
  return normalizeAdapter(adapter);
}

/** True when `vars` defines `token` in any appearance section. */
function definesToken(vars: AnswerThemeCssVars, token: string): boolean {
  return (
    (vars.theme !== undefined && Object.prototype.hasOwnProperty.call(vars.theme, token)) ||
    (vars.light !== undefined && Object.prototype.hasOwnProperty.call(vars.light, token)) ||
    (vars.dark !== undefined && Object.prototype.hasOwnProperty.call(vars.dark, token))
  );
}

/** Answer-ui token layer generated from an adapter (`theme` + `tokenMap` aliases). */
export function answerThemeCssVars(
  adapter: AnswerThemeAdapter,
): AnswerThemeCssVars {
  const normalized = normalizeAdapter(adapter);
  const vars = cloneCssVars(normalized.theme.cssVars);
  for (const [token, hostToken] of Object.entries(normalized.tokenMap)) {
    if (hostToken === token) continue;
    if (definesToken(vars, token)) continue;
    vars.theme = vars.theme ?? {};
    vars.theme[token] = `var(--${hostToken})`;
  }
  return vars;
}

/** Convenience NSH Theme object containing only the adapter's answer token layer. */
export function answerTheme(adapter: AnswerThemeAdapter): AnswerTheme {
  return { cssVars: answerThemeCssVars(adapter) };
}

/**
 * Required contract tokens not defined in `theme` (any appearance section).
 * Pass a host theme or a resolved theme to validate integration coverage.
 */
export function missingAnswerThemeTokens(
  theme: AnswerTheme | null | undefined,
): AnswerThemeToken[] {
  const vars = theme?.cssVars ?? {};
  return ANSWER_THEME_TOKENS.filter((token) => !definesToken(vars, token));
}

function mergeCssVars(
  hostVars: AnswerThemeCssVars,
  adapterVars: AnswerThemeCssVars,
): AnswerThemeCssVars {
  const out = cloneCssVars(hostVars);
  const apply = (
    section: "theme" | "light" | "dark",
    entries: Record<string, string | number> | undefined,
  ): void => {
    if (entries === undefined) return;
    for (const [token, value] of Object.entries(entries)) {
      if (section === "theme") {
        if (hostVars.theme !== undefined && token in hostVars.theme) continue;
      } else {
        if (hostVars.theme !== undefined && token in hostVars.theme) continue;
        if (hostVars[section] !== undefined && token in hostVars[section]) continue;
      }
      out[section] = out[section] ?? {};
      out[section][token] = value;
    }
  };
  apply("theme", adapterVars.theme);
  apply("light", adapterVars.light);
  apply("dark", adapterVars.dark);
  return out;
}

/**
 * Merge an adapter's answer token layer into a host theme. Host theme values
 * always win; the adapter only fills missing answer tokens (explicit values or
 * `tokenMap` aliases). Returns a new NSH `Theme` object safe to pass to
 * `setTheme()` or write into `nsh.json`.
 */
export function mergeAnswerTheme(
  hostTheme: AnswerTheme | null | undefined,
  adapter: AnswerThemeAdapter,
): AnswerTheme {
  const hostVars = cloneCssVars(hostTheme?.cssVars);
  const adapterVars = answerThemeCssVars(adapter);
  return { cssVars: mergeCssVars(hostVars, adapterVars) };
}

/**
 * Merge built-in components with adapter overrides and optional host
 * overrides (host `components` win). Plain-function overrides keep the
 * canonical built-in spec/allowlist.
 */
export function answerThemeComponents(
  adapter: AnswerThemeAdapter,
  hostComponents?: ComponentsInput,
): ComponentsInput {
  const normalized = normalizeAdapter(adapter);
  const base = builtinComponents();
  return {
    ...base,
    ...(normalized.components ?? {}),
    ...(hostComponents ?? {}),
  };
}

/**
 * Resolve an adapter for a host app: returns the merged NSH Theme, merged
 * components map, normalized token map, and any missing required tokens.
 * Pass the app's current NSH theme (`nsh.json` `"theme"`) as `hostTheme` to
 * validate coverage and merge without overriding host values.
 */
export function resolveAnswerTheme(
  adapter: AnswerThemeAdapter,
  hostTheme?: AnswerTheme | null,
): ResolvedAnswerTheme {
  const normalized = normalizeAdapter(adapter);
  const theme =
    hostTheme !== undefined && hostTheme !== null
      ? mergeAnswerTheme(hostTheme, normalized)
      : answerTheme(normalized);
  return {
    id: normalized.id,
    label: normalized.label,
    theme,
    components: answerThemeComponents(normalized),
    tokenMap: normalized.tokenMap,
    missingTokens: missingAnswerThemeTokens(theme),
  };
}
