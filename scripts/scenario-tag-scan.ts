/**
 * Brace/quote-aware component tag scanner for scenario timing metrics.
 *
 * The earlier regex-based detector stopped at the first `>` character, which
 * mis-detected the tag close inside arrow functions (`onPress={() => ...}`)
 * and other nested expressions. This scanner walks the tag text respecting
 * quoted strings (`"`, `'`, `` ` ``) and balanced `{ ... }` expression braces
 * (including nested objects/arrays and `=>` arrow bodies) before accepting the
 * closing `>`.
 */

export interface CompletedTag {
  /** PascalCase component name (without `/`). */
  name: string;
  /** Whether the tag is an interactive/control component. */
  interactive: boolean;
  /** Full opening/closing tag text up to and including `>`. */
  tag: string;
  /** Offset just past the closing `>`. */
  endIndex: number;
}

export const INTERACTIVE_TAG_NAMES: ReadonlySet<string> = new Set([
  "Slider",
  "Button",
  "Input",
  "Select",
  "Checkbox",
  "Chart",
  "Diff",
  "Image",
  "Canvas",
  "Stat",
]);

function isNameStart(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

function isNameChar(ch: string): boolean {
  return (
    (ch >= "A" && ch <= "Z") ||
    (ch >= "a" && ch <= "z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_"
  );
}

/**
 * Attempt to scan one complete tag starting at `start` (which must point at
 * `<`). Returns null when the tag is incomplete or malformed at `start`.
 */
function scanTagAt(text: string, start: number): CompletedTag | null {
  if (text.charAt(start) !== "<") return null;
  let i = start + 1;
  const closing = text.charAt(i) === "/";
  if (closing) i += 1;
  const nameStart = i;
  if (i >= text.length || !isNameStart(text.charAt(i))) return null;
  i += 1;
  while (i < text.length && isNameChar(text.charAt(i))) i += 1;
  const name = text.slice(nameStart, i);
  // A component name must be followed by whitespace, `/`, or `>`.
  if (i < text.length) {
    const next = text.charAt(i);
    if (!(next === " " || next === "\t" || next === "\n" || next === "\r" || next === "/" || next === ">")) {
      return null;
    }
  }
  let quote: string | null = null;
  let braceDepth = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (quote !== null) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (braceDepth > 0) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth = 1;
      i += 1;
      continue;
    }
    if (ch === ">") {
      return {
        name,
        interactive: INTERACTIVE_TAG_NAMES.has(name),
        tag: text.slice(start, i + 1),
        endIndex: i + 1,
      };
    }
    if (ch === "<") {
      // Malformed nested `<` before the tag closed; let the caller search from
      // the next candidate.
      return null;
    }
    i += 1;
  }
  return null;
}

/**
 * Find the first complete component tag in `text` (opening or closing), or
 * null when no tag has closed yet. Incomplete trailing tags are ignored.
 */
export function firstCompleteTag(text: string): CompletedTag | null {
  if (typeof text !== "string" || text.length < 2) return null;
  let search = 0;
  while (search < text.length) {
    const lt = text.indexOf("<", search);
    if (lt < 0) return null;
    const tag = scanTagAt(text, lt);
    if (tag !== null) return tag;
    search = lt + 1;
  }
  return null;
}

/**
 * Find the first complete interactive/control component tag in `text`, or
 * null when none has closed yet.
 */
export function firstCompleteInteractiveTag(text: string): CompletedTag | null {
  if (typeof text !== "string" || text.length < 2) return null;
  let search = 0;
  while (search < text.length) {
    const lt = text.indexOf("<", search);
    if (lt < 0) return null;
    const tag = scanTagAt(text, lt);
    if (tag !== null) {
      if (tag.interactive) return tag;
      search = tag.endIndex;
      continue;
    }
    search = lt + 1;
  }
  return null;
}
