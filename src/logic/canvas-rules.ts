/**
 * Pure Canvas command rules (theme color tokens and numeric ranges) shared by
 * the runtime Canvas interpreter/recorder and static `checkAnswer` validation.
 * MUST NOT import `"nsh"` or `canvas-recorder.ts` (which resolves `token()`).
 */

export const CANVAS_COLOR_TOKENS: readonly string[] = Object.freeze([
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
  "sidebar",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-ring",
]);

const CANVAS_COLOR_TOKEN_SET = new Set<string>(CANVAS_COLOR_TOKENS);

export const CANVAS_MIN_STROKE_WIDTH = 1;
export const CANVAS_MAX_STROKE_WIDTH = 8;
export const CANVAS_MIN_RADIUS = 0;
export const CANVAS_MAX_RADIUS = 24;

/** True when `value` is an exact theme color token name from CANVAS_COLOR_TOKENS. */
export function isCanvasColorToken(value: unknown): value is string {
  return typeof value === "string" && CANVAS_COLOR_TOKEN_SET.has(value);
}

/** Exact runtime color rule: `"none"` only when allowNone, else token allowlist. */
export function isValidCanvasColorValue(value: unknown, allowNone: boolean): boolean {
  if (value === "none") return allowNone;
  return isCanvasColorToken(value);
}

export function isValidCanvasStrokeWidth(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) &&
    value >= CANVAS_MIN_STROKE_WIDTH && value <= CANVAS_MAX_STROKE_WIDTH;
}

export function isValidCanvasRadius(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) &&
    value >= CANVAS_MIN_RADIUS && value <= CANVAS_MAX_RADIUS;
}
