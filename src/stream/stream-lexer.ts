/**
 * StreamLexer (SPEC §3.3).
 *
 * Incrementally scans model-authored Markdown, protects code/math literal
 * regions, withholds incomplete tag tails while streaming, rewrites component
 * tags into internal `<IUINode>` / `<IUIGroup>` markers, compiles attribute
 * plans (literal / bool / expression / action) and builds a `NodePlan` table.
 *
 * The scan is pure data transformation: no dynamic code, no side effects.
 * Re-scanning the cumulative raw text each round keeps snapshots split-
 * invariant; compiled expression/action ASTs are cached by source string so
 * unchanged attributes are never recompiled.
 */

import {
  type ComponentPosition,
  type ComponentSpec,
  isReservedComponentName,
  matchesPropType,
  type PropSpec,
} from "../protocol/component-spec";
import {
  createDiagnostic,
  DiagnosticCollector,
  E_ANSWER_TOO_LARGE,
  E_EXPR_PARSE,
  E_TAG_MALFORMED,
  E_TAG_UNCLOSED,
  type Diagnostic,
  type DiagnosticCode,
  W_INVALID_ACTION,
  W_PROP_REQUIRED,
  W_PROP_TYPE,
  W_RESERVED_NAME,
  W_SOURCE_NO_ID,
  W_SPREAD_UNSUPPORTED,
  W_TAG_MISMATCH,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
} from "../protocol/diagnostics";
import { NodeIdTracker } from "../protocol/ids";
import { type ComponentRegistry } from "../protocol/registry";
import {
  type ActionPlan,
  parseAction,
} from "../expr/action";
import { type ExprAst } from "../expr/ast";
import { LruCache } from "../expr/cache";
import { type ExprBudgetOptions, parseExpression } from "../expr/parser";

export const STREAM_DEFAULT_MAX_ANSWER_CHARS = 100_000;
export const STREAM_DEFAULT_MAX_NODES = 500;
export const STREAM_DEFAULT_MAX_DIAGNOSTICS = 100;
/**
 * Maximum component nesting depth. Native hosts cap nested view values (NSH
 * rejects values nested deeper than 64), so deeply nested containers degrade
 * gracefully: deeper tags are ignored (their text stays in the deepest
 * rendered container) with one E_ANSWER_TOO_LARGE diagnostic instead of
 * throwing an ErrorBoundary fallback that drops the whole subtree.
 */
export const STREAM_MAX_NESTING_DEPTH = 20;
/**
 * Per-lexer compile cache bounds. All caches are LRU so repeated setRaw calls
 * with unique expressions/actions/tags cannot grow memory without bound.
 */
export const STREAM_EXPR_CACHE_CAPACITY = 512;
export const STREAM_ACTION_CACHE_CAPACITY = 512;
export const STREAM_INLINE_CACHE_CAPACITY = 512;
export const STREAM_NODE_TEMPLATE_CACHE_CAPACITY = 1024;
export const STREAM_TAG_CACHE_CAPACITY = 2048;

const INLINE_ACTION_NAMES = new Set([
  "set",
  "toggle",
  "inc",
  "reset",
  "seq",
  "call",
  "emit",
]);

interface FailureInfo {
  code: DiagnosticCode;
  message: string;
  detail?: unknown;
}

interface ExprCacheEntry {
  ast?: ExprAst;
  failure?: FailureInfo;
}

interface ActionCacheEntry {
  action?: ActionPlan;
  failure?: FailureInfo;
}

interface InlineValidation {
  ok: boolean;
  failure?: FailureInfo;
}

export interface StreamLexerCacheSizes {
  expressions: number;
  actions: number;
  inlineExpressions: number;
  templates: number;
  tags: number;
}

/** Compiled attribute plan (SPEC §3.3). */
export interface AttrPlan {
  kind: "literal" | "bool" | "expr";
  value?: unknown;
  ast?: ExprAst;
  action?: ActionPlan;
  raw?: string;
  diagnostics?: Diagnostic[];
}

/** Source binding plan attached to a NodePlan (`source`/`args`). */
export interface SourcePlan {
  name: string;
  args?: ExprAst;
  argsRaw?: string;
  /** True when the node has a valid explicit `id` key. */
  hasId: boolean;
}

/** Compiled node plan (SPEC §3.3 normative shape). */
export interface NodePlan {
  key: string;
  name: string;
  kind: "leaf" | "group";
  attrs: Record<string, AttrPlan>;
  childrenAllowed: boolean;
  position: ComponentPosition;
  source?: SourcePlan;
  initial?: unknown;
  diagnostics: Diagnostic[];
}

export type SpecInput =
  | readonly ComponentSpec[]
  | Record<string, ComponentSpec>;

export interface StreamLexerOptions {
  /** Optional component registry used for validation and spec metadata. */
  registry?: ComponentRegistry;
  /** Optional spec list/map used instead of a full registry. */
  specs?: SpecInput;
  /** Streaming mode: withhold incomplete tag tails (default true). */
  streaming?: boolean;
  /** Pass `{expr}` inline prose through to TextView (default true). */
  allowInlineExpressions?: boolean;
  /** Maximum raw characters parsed (default 100,000). */
  maxAnswerChars?: number;
  /** Maximum component tags parsed (default 500). */
  maxNodes?: number;
  /** Maximum diagnostics retained (default 100). */
  maxDiagnostics?: number;
  /** Expression parser budget override for attribute expressions. */
  exprBudget?: ExprBudgetOptions;
}

export interface StreamLexerSnapshot {
  raw: string;
  normalized: string;
  plans: Map<string, NodePlan>;
  diagnostics: Diagnostic[];
  streaming: boolean;
  /** Incomplete tag tail withheld from `normalized` while streaming. */
  heldBack: string;
  /** True once a size/node/depth budget stopped further parsing. */
  truncated: boolean;
  /**
   * When a budget stop kept a raw unparsed tail as plain text, the tail's
   * `[start, end)` offsets in `normalized` (before any synthetic closers
   * appended after it). Renderers can escape only this segment without
   * touching validated Markdown/code/math/expression content.
   */
  truncatedTailStart?: number;
  truncatedTailEnd?: number;
}

interface RawAttr {
  name: string;
  form: "literal" | "bool" | "expr" | "spread";
  value?: string;
}

interface RawOpenTag {
  kind: "open";
  name: string;
  attrs: RawAttr[];
  selfClosing: boolean;
  start: number;
  end: number;
  text: string;
}

interface RawCloseTag {
  kind: "close";
  name: string;
  start: number;
  end: number;
  text: string;
}

interface NodeTemplate {
  kind: "leaf" | "group";
  attrs: Record<string, AttrPlan>;
  childrenAllowed: boolean;
  position: ComponentPosition;
  hasInitial: boolean;
  initial?: unknown;
}

interface TagCacheEntry {
  text: string;
  result: TagScanResult;
}

type TagScanResult =
  | RawOpenTag
  | RawCloseTag
  | { kind: "not-tag" }
  | { kind: "incomplete"; reason: string }
  | { kind: "malformed"; end: number; message: string };

const GENERIC_PROPS = new Set([
  "id",
  "data",
  "args",
  "source",
  "loading",
  "error",
]);

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isUpperCode(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isNamePartCode(code: number): boolean {
  return isLetterCode(code) || isDigitCode(code);
}

function isWhitespaceChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAttrNameStart(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return isLetterCode(code) || ch === "_" || ch === "$";
}

function isAttrNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    isLetterCode(code) ||
    isDigitCode(code) ||
    ch === "_" ||
    ch === "$" ||
    ch === "-" ||
    ch === "." ||
    ch === ":"
  );
}

function normalizeSpecs(specs: SpecInput): Map<string, ComponentSpec> {
  const map = new Map<string, ComponentSpec>();
  if (Array.isArray(specs)) {
    for (const spec of specs) {
      if (spec !== null && typeof spec === "object" && typeof spec.name === "string") {
        map.set(spec.name, spec);
      }
    }
    return map;
  }
  const record = specs as Record<string, ComponentSpec>;
  for (const key of Object.keys(record)) {
    const spec = record[key];
    if (spec !== null && typeof spec === "object" && typeof spec.name === "string") {
      map.set(spec.name, spec);
    }
  }
  return map;
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.floor(value);
  return rounded >= 1 ? rounded : fallback;
}

interface StringScanOk {
  ok: true;
  end: number;
  value: string;
}

interface StringScanFail {
  ok: false;
  end: number;
}

function scanString(
  raw: string,
  quoteIndex: number,
): StringScanOk | StringScanFail {
  const quote = raw.charAt(quoteIndex);
  const length = raw.length;
  let index = quoteIndex + 1;
  let value = "";
  while (index < length) {
    const ch = raw.charAt(index);
    if (ch === quote) {
      return { ok: true, end: index + 1, value };
    }
    if (ch === "\\") {
      if (index + 1 >= length) {
        return { ok: false, end: length };
      }
      const next = raw.charAt(index + 1);
      switch (next) {
        case "n":
          value += "\n";
          break;
        case "r":
          value += "\r";
          break;
        case "t":
          value += "\t";
          break;
        case "b":
          value += "\b";
          break;
        case "f":
          value += "\f";
          break;
        case "\\":
          value += "\\";
          break;
        case "\"":
          value += "\"";
          break;
        case "'":
          value += "'";
          break;
        case "/":
          value += "/";
          break;
        default:
          value += next;
          break;
      }
      index += 2;
      continue;
    }
    value += ch;
    index += 1;
  }
  return { ok: false, end: length };
}

interface BraceScanResult {
  ok: boolean;
  end: number;
  innerEnd: number;
}

/** Balance `{ ... }`, skipping quoted strings and nested braces. */
function scanBraces(raw: string, openIndex: number): BraceScanResult {
  const length = raw.length;
  let depth = 1;
  let index = openIndex + 1;
  while (index < length) {
    const ch = raw.charAt(index);
    if (ch === "\"" || ch === "'" || ch === "`") {
      const scanned = scanString(raw, index);
      if (!scanned.ok) {
        return { ok: false, end: length, innerEnd: length };
      }
      index = scanned.end;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      index += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return { ok: true, end: index + 1, innerEnd: index };
      }
      index += 1;
      continue;
    }
    index += 1;
  }
  return { ok: false, end: length, innerEnd: length };
}

/**
 * Recovery after a malformed tag head: skip quoted strings and balanced brace
 * blocks so a `>` inside them does not end recovery early and leak the rest of
 * the malformed tag into tag parsing.
 */
function consumeToTagEnd(raw: string, from: number): number {
  const length = raw.length;
  let index = from;
  while (index < length) {
    const ch = raw.charAt(index);
    if (ch === "\"" || ch === "'" || ch === "`") {
      const scanned = scanString(raw, index);
      if (!scanned.ok) return length;
      index = scanned.end;
      continue;
    }
    if (ch === "{") {
      const braces = scanBraces(raw, index);
      if (!braces.ok) return length;
      index = braces.end;
      continue;
    }
    if (ch === ">") return index + 1;
    index += 1;
  }
  return length;
}

/**
 * Escape literal fallback text so TextView's MDX parser renders only plain text.
 * Order matters: backslashes first (preserve parity), then `<` (blocks embedded
 * `<IUINode>`/`<IUIGroup>`/HTML custom tags), then braces. Strings without `\` or
 * `<` produce the exact same output as the historical brace-only escape.
 */
function escapeInlineLiteral(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/</g, "\\<")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}");
}

function findActionCall(node: ExprAst): string | undefined {
  switch (node.kind) {
    case "literal":
    case "identifier":
      return undefined;
    case "array": {
      for (const element of node.elements) {
        const found = findActionCall(element);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    case "object": {
      for (const property of node.properties) {
        const found = findActionCall(property.value);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    case "unary":
      return findActionCall(node.argument);
    case "binary":
    case "logical": {
      return findActionCall(node.left) ?? findActionCall(node.right);
    }
    case "conditional": {
      return (
        findActionCall(node.test) ??
        findActionCall(node.consequent) ??
        findActionCall(node.alternate)
      );
    }
    case "member": {
      const onObject = findActionCall(node.object);
      if (onObject !== undefined) return onObject;
      if (node.computed && typeof node.property !== "string") {
        return findActionCall(node.property);
      }
      return undefined;
    }
    case "call": {
      if (
        node.callee.kind === "identifier" &&
        INLINE_ACTION_NAMES.has(node.callee.name)
      ) {
        return node.callee.name;
      }
      const onCallee = findActionCall(node.callee);
      if (onCallee !== undefined) return onCallee;
      for (const arg of node.arguments) {
        const found = findActionCall(arg);
        if (found !== undefined) return found;
      }
      return undefined;
    }
  }
}

const AUTOLINK_URI_INNER_RE = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/;
const AUTOLINK_EMAIL_INNER_RE = /^[^@\s<>]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/**
 * Collect `<` start offsets of CommonMark URI/email autolinks in ONE linear pass.
 * Tested candidate intervals are disjoint (each `>` consumes `pendingLt`), so
 * total slice/regex work is O(raw.length) — never O(n^2) lookahead on inputs like
 * repeated `<a ` without `>`.
 */
function collectAutolinkStarts(raw: string): Set<number> {
  const starts = new Set<number>();
  const length = raw.length;
  let pendingLt = -1;
  for (let i = 0; i < length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 60) {
      pendingLt = i;
    } else if (code === 62) {
      if (pendingLt >= 0) {
        // Intervals are disjoint, so total slice + anchored regex work is O(n)
        // without needing an inner length cap (preserves long URI autolinks).
        const inner = raw.slice(pendingLt + 1, i);
        if (AUTOLINK_URI_INNER_RE.test(inner) || AUTOLINK_EMAIL_INNER_RE.test(inner)) {
          starts.add(pendingLt);
        }
        pendingLt = -1;
      }
    }
  }
  return starts;
}

/**
 * Scan one tag head starting at `<`. Returns `not-tag` when the text can never
 * be a valid IUI tag, `incomplete` at EOF (withheld while streaming), or
 * `malformed` for a completed-but-invalid tag head.
 */
function scanTag(raw: string, start: number): TagScanResult {
  const length = raw.length;
  const nameStart = start + 1;
  if (nameStart >= length) {
    return { kind: "incomplete", reason: "tag name" };
  }
  if (raw.charAt(nameStart) === "/") {
    const closeNameStart = nameStart + 1;
    if (closeNameStart >= length) {
      return { kind: "incomplete", reason: "closing tag name" };
    }
    if (!isLetterCode(raw.charCodeAt(closeNameStart))) {
      return { kind: "not-tag" };
    }
    let index = closeNameStart + 1;
    while (index < length && isNamePartCode(raw.charCodeAt(index))) {
      index += 1;
    }
    const name = raw.slice(closeNameStart, index);
    let end = index;
    while (end < length && isWhitespaceChar(raw.charAt(end))) end += 1;
    if (end >= length) {
      return { kind: "incomplete", reason: "closing tag end" };
    }
    if (raw.charAt(end) === ">") {
      return {
        kind: "close",
        name,
        start,
        end: end + 1,
        text: raw.slice(start, end + 1),
      };
    }
    return {
      kind: "malformed",
      end: consumeToTagEnd(raw, end),
      message: `Malformed closing tag </${name}>`,
    };
  }

  if (!isUpperCode(raw.charCodeAt(nameStart))) {
    return { kind: "not-tag" };
  }
  let index = nameStart + 1;
  while (index < length && isNamePartCode(raw.charCodeAt(index))) {
    index += 1;
  }
  const name = raw.slice(nameStart, index);
  if (index >= length) {
    return { kind: "incomplete", reason: "tag head" };
  }
  const afterName = raw.charAt(index);
  if (
    afterName !== ">" &&
    afterName !== "/" &&
    !isWhitespaceChar(afterName)
  ) {
    // Hyphenated/dotted/lowercase-like names are not valid tag syntax.
    return { kind: "not-tag" };
  }

  const attrs: RawAttr[] = [];
  let i = index;
  while (true) {
    while (i < length && isWhitespaceChar(raw.charAt(i))) i += 1;
    if (i >= length) {
      return { kind: "incomplete", reason: "tag head" };
    }
    const ch = raw.charAt(i);
    if (ch === ">") {
      return {
        kind: "open",
        name,
        attrs,
        selfClosing: false,
        start,
        end: i + 1,
        text: raw.slice(start, i + 1),
      };
    }
    if (ch === "/") {
      let q = i + 1;
      while (q < length && isWhitespaceChar(raw.charAt(q))) q += 1;
      if (q >= length) {
        return { kind: "incomplete", reason: "self-closing tag" };
      }
      if (raw.charAt(q) === ">") {
        return {
          kind: "open",
          name,
          attrs,
          selfClosing: true,
          start,
          end: q + 1,
          text: raw.slice(start, q + 1),
        };
      }
      return {
        kind: "malformed",
        end: consumeToTagEnd(raw, q),
        message: `Malformed self-closing tag <${name} .../>`,
      };
    }
    if (ch === "{") {
      const braces = scanBraces(raw, i);
      if (!braces.ok) {
        return { kind: "incomplete", reason: "spread braces" };
      }
      attrs.push({
        name: "",
        form: "spread",
        value: raw.slice(i + 1, braces.innerEnd),
      });
      i = braces.end;
      continue;
    }
    if (!isAttrNameStart(ch)) {
      return {
        kind: "malformed",
        end: consumeToTagEnd(raw, i),
        message: `Unexpected character "${ch}" in <${name}> tag`,
      };
    }
    const attrNameStart = i;
    i += 1;
    while (i < length && isAttrNameChar(raw.charAt(i))) i += 1;
    const attrName = raw.slice(attrNameStart, i);
    let next = i;
    while (next < length && isWhitespaceChar(raw.charAt(next))) next += 1;
    if (next >= length) {
      return { kind: "incomplete", reason: "attribute" };
    }
    if (raw.charAt(next) === "=") {
      let valueIndex = next + 1;
      while (valueIndex < length && isWhitespaceChar(raw.charAt(valueIndex))) {
        valueIndex += 1;
      }
      if (valueIndex >= length) {
        return { kind: "incomplete", reason: "attribute value" };
      }
      const valueChar = raw.charAt(valueIndex);
      if (valueChar === "\"" || valueChar === "'") {
        const scanned = scanString(raw, valueIndex);
        if (!scanned.ok) {
          return { kind: "incomplete", reason: "string literal" };
        }
        attrs.push({ name: attrName, form: "literal", value: scanned.value });
        i = scanned.end;
        continue;
      }
      if (valueChar === "{") {
        const braces = scanBraces(raw, valueIndex);
        if (!braces.ok) {
          return { kind: "incomplete", reason: "expression braces" };
        }
        attrs.push({
          name: attrName,
          form: "expr",
          value: raw.slice(valueIndex + 1, braces.innerEnd),
        });
        i = braces.end;
        continue;
      }
      return {
        kind: "malformed",
        end: consumeToTagEnd(raw, valueIndex),
        message: `Attribute "${attrName}" must be a quoted string or {expression}`,
      };
    }
    attrs.push({ name: attrName, form: "bool" });
    i = next;
  }
}

interface FenceInfo {
  char: string;
  length: number;
  openerEnd: number;
}

function detectFence(raw: string, lineStart: number): FenceInfo | null {
  const length = raw.length;
  let p = lineStart;
  let spaces = 0;
  while (p < length && raw.charAt(p) === " " && spaces < 4) {
    p += 1;
    spaces += 1;
  }
  if (spaces > 3 || p >= length) return null;
  const ch = raw.charAt(p);
  if (ch !== "`" && ch !== "~") return null;
  let run = 0;
  while (p + run < length && raw.charAt(p + run) === ch) run += 1;
  if (run < 3) return null;
  let lineEnd = p + run;
  while (lineEnd < length && raw.charAt(lineEnd) !== "\n") lineEnd += 1;
  if (lineEnd < length) lineEnd += 1;
  return { char: ch, length: run, openerEnd: lineEnd };
}

function findFenceEnd(raw: string, info: FenceInfo): number {
  const length = raw.length;
  let lineStart = info.openerEnd;
  while (lineStart < length) {
    let p = lineStart;
    let spaces = 0;
    while (p < length && raw.charAt(p) === " " && spaces < 4) {
      p += 1;
      spaces += 1;
    }
    let run = 0;
    if (spaces <= 3 && p < length && raw.charAt(p) === info.char) {
      while (p + run < length && raw.charAt(p + run) === info.char) run += 1;
    }
    let lineEnd = p + run;
    while (lineEnd < length && raw.charAt(lineEnd) !== "\n") lineEnd += 1;
    const rest = raw.slice(p + run, lineEnd);
    if (
      run >= info.length &&
      rest.trim().length === 0
    ) {
      return lineEnd < length ? lineEnd + 1 : lineEnd;
    }
    if (lineEnd >= length) return length;
    lineStart = lineEnd + 1;
  }
  return length;
}

function isEscapedAt(raw: string, index: number): boolean {
  let backslashes = 0;
  let i = index - 1;
  while (i >= 0 && raw.charAt(i) === "\\") {
    backslashes += 1;
    i -= 1;
  }
  return backslashes % 2 === 1;
}

function isDigitChar(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isSpaceChar(ch: string | undefined): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f"
  );
}

export class StreamLexer {
  private rawText = "";
  private rawLengthTotal = 0;
  private streamingFlag: boolean;
  private readonly allowInline: boolean;
  private readonly maxAnswerChars: number;
  private readonly maxNodes: number;
  private readonly maxDiagnostics: number;
  private readonly exprBudget?: ExprBudgetOptions;
  private readonly registry?: ComponentRegistry;
  private readonly specs?: Map<string, ComponentSpec>;
  private readonly hasValidation: boolean;
  private readonly defaultStreaming: boolean;
  private readonly exprAstCache = new LruCache<string, ExprCacheEntry>(
    STREAM_EXPR_CACHE_CAPACITY,
  );
  private readonly actionPlanCache = new LruCache<string, ActionCacheEntry>(
    STREAM_ACTION_CACHE_CAPACITY,
  );
  private readonly inlineExprCache = new LruCache<string, InlineValidation>(
    STREAM_INLINE_CACHE_CAPACITY,
  );
  private readonly nodeTemplateCache = new LruCache<string, NodeTemplate>(
    STREAM_NODE_TEMPLATE_CACHE_CAPACITY,
  );
  private readonly tagCache = new LruCache<number, TagCacheEntry>(
    STREAM_TAG_CACHE_CAPACITY,
  );

  constructor(options: StreamLexerOptions = {}) {
    this.registry = options.registry;
    this.specs =
      options.registry === undefined && options.specs !== undefined
        ? normalizeSpecs(options.specs)
        : undefined;
    this.hasValidation =
      options.registry !== undefined || options.specs !== undefined;
    this.defaultStreaming = options.streaming !== false;
    this.streamingFlag = this.defaultStreaming;
    this.allowInline = options.allowInlineExpressions !== false;
    this.maxAnswerChars = normalizeLimit(
      options.maxAnswerChars,
      STREAM_DEFAULT_MAX_ANSWER_CHARS,
    );
    this.maxNodes = normalizeLimit(options.maxNodes, STREAM_DEFAULT_MAX_NODES);
    this.maxDiagnostics = normalizeLimit(
      options.maxDiagnostics,
      STREAM_DEFAULT_MAX_DIAGNOSTICS,
    );
    this.exprBudget = options.exprBudget;
  }

  /**
   * Retained raw text bounded to `maxAnswerChars` characters. Full input length
   * is tracked internally (`rawLengthTotal`) so overflow still reports
   * `E_ANSWER_TOO_LARGE` and `snapshot.truncated` without unbounded buffering.
   */
  get raw(): string {
    return this.rawText;
  }

  /** Full received character count before `maxAnswerChars` retention cap. */
  get totalRawLength(): number {
    return this.rawLengthTotal;
  }

  get streaming(): boolean {
    return this.streamingFlag;
  }

  get allowInlineExpressions(): boolean {
    return this.allowInline;
  }

  /** Append a streamed delta and return the updated snapshot. */
  push(delta: string): StreamLexerSnapshot {
    if (typeof delta === "string" && delta.length > 0) {
      this.rawLengthTotal += delta.length;
      const remaining = this.maxAnswerChars - this.rawText.length;
      if (remaining > 0) {
        this.rawText +=
          remaining >= delta.length ? delta : delta.slice(0, remaining);
      }
    }
    return this.scan();
  }

  /** Replace the raw text wholesale and return the updated snapshot. */
  setRaw(text: string): StreamLexerSnapshot {
    const next = typeof text === "string" ? text : "";
    if (this.rawText.length > 0 && !next.startsWith(this.rawText)) {
      this.tagCache.clear();
    }
    this.rawLengthTotal = next.length;
    this.rawText =
      next.length > this.maxAnswerChars
        ? next.slice(0, this.maxAnswerChars)
        : next;
    return this.scan();
  }

  /** Toggle streaming/final mode and return the updated snapshot. */
  setStreaming(streaming: boolean): StreamLexerSnapshot {
    this.streamingFlag = streaming !== false;
    return this.scan();
  }

  /** Finalize the stream (streaming=false) and return the final snapshot. */
  finalize(): StreamLexerSnapshot {
    this.streamingFlag = false;
    return this.scan();
  }

  /** Current snapshot without mutating the input. */
  snapshot(): StreamLexerSnapshot {
    return this.scan();
  }

  /** Alias for `snapshot()` for store/runtime integration. */
  getState(): StreamLexerSnapshot {
    return this.scan();
  }

  reset(): void {
    this.rawText = "";
    this.rawLengthTotal = 0;
    this.streamingFlag = this.defaultStreaming;
    this.exprAstCache.clear();
    this.actionPlanCache.clear();
    this.inlineExprCache.clear();
    this.nodeTemplateCache.clear();
    this.tagCache.clear();
  }

  /** Current per-instance cache sizes (bounded LRU caches). */
  cacheSizes(): StreamLexerCacheSizes {
    return {
      expressions: this.exprAstCache.size,
      actions: this.actionPlanCache.size,
      inlineExpressions: this.inlineExprCache.size,
      templates: this.nodeTemplateCache.size,
      tags: this.tagCache.size,
    };
  }

  private lookupSpec(name: string): ComponentSpec | undefined {
    if (this.registry !== undefined) {
      return this.registry.getSpec(name);
    }
    if (this.specs !== undefined) {
      return this.specs.get(name);
    }
    return undefined;
  }

  private compileExpressionAttr(
    source: string,
    key?: string,
    attr?: string,
  ): { ast?: ExprAst; diagnostics: Diagnostic[] } {
    const cached = this.exprAstCache.get(source);
    if (cached !== undefined) {
      if (cached.ast !== undefined) {
        return { ast: cached.ast, diagnostics: [] };
      }
      const failure = cached.failure as FailureInfo;
      return {
        diagnostics: [
          createDiagnostic(failure.code, failure.message, {
            key,
            attr,
            ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
          }),
        ],
      };
    }
    const parsed = parseExpression(source, {
      key,
      attr,
      ...(this.exprBudget !== undefined ? { budget: this.exprBudget } : {}),
    });
    if (parsed.ok && parsed.ast !== undefined) {
      this.exprAstCache.set(source, { ast: parsed.ast });
      return { ast: parsed.ast, diagnostics: [] };
    }
    const first = parsed.diagnostics[0];
    const failure: FailureInfo = {
      code: first?.code ?? E_EXPR_PARSE,
      message: first?.message ?? parsed.error ?? "Expression parse failed",
      ...(first?.detail !== undefined ? { detail: first.detail } : {}),
    };
    this.exprAstCache.set(source, { failure });
    return { diagnostics: parsed.diagnostics };
  }

  private compileActionAttr(
    source: string,
    key: string,
    attr: string,
  ): { action?: ActionPlan; diagnostics: Diagnostic[] } {
    const cached = this.actionPlanCache.get(source);
    if (cached !== undefined) {
      if (cached.action !== undefined) {
        return { action: cached.action, diagnostics: [] };
      }
      const failure = cached.failure as FailureInfo;
      return {
        diagnostics: [
          createDiagnostic(failure.code, failure.message, {
            key,
            attr,
            ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
          }),
        ],
      };
    }
    const parsed = parseAction(source, { key, attr });
    if (parsed.ok && parsed.plan !== undefined) {
      this.actionPlanCache.set(source, { action: parsed.plan });
      return { action: parsed.plan, diagnostics: [] };
    }
    const first = parsed.diagnostics[0];
    const failure: FailureInfo = {
      code: first?.code ?? W_INVALID_ACTION,
      message: first?.message ?? parsed.error ?? "Action parse failed",
      ...(first?.detail !== undefined ? { detail: first.detail } : {}),
    };
    this.actionPlanCache.set(source, { failure });
    return { diagnostics: parsed.diagnostics };
  }

  private validateInlineExpression(
    source: string,
  ): { ok: boolean; diagnostics: Diagnostic[] } {
    const cached = this.inlineExprCache.get(source);
    if (cached !== undefined) {
      if (cached.ok) return { ok: true, diagnostics: [] };
      const failure = cached.failure as FailureInfo;
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(failure.code, failure.message, {
            attr: "inline",
            ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
          }),
        ],
      };
    }
    const compiled = this.compileExpressionAttr(source);
    if (compiled.ast === undefined) {
      const first = compiled.diagnostics[0];
      const failure: FailureInfo = {
        code: first?.code ?? E_EXPR_PARSE,
        message: first?.message ?? "Expression parse failed",
        ...(first?.detail !== undefined ? { detail: first.detail } : {}),
      };
      this.inlineExprCache.set(source, { ok: false, failure });
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(failure.code, failure.message, {
            attr: "inline",
            ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
          }),
        ],
      };
    }
    const actionName = findActionCall(compiled.ast);
    if (actionName !== undefined) {
      const failure: FailureInfo = {
        code: W_INVALID_ACTION,
        message: `Inline expressions cannot call action "${actionName}"`,
        detail: { action: actionName },
      };
      this.inlineExprCache.set(source, { ok: false, failure });
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(failure.code, failure.message, {
            attr: "inline",
            detail: failure.detail,
          }),
        ],
      };
    }
    this.inlineExprCache.set(source, { ok: true });
    return { ok: true, diagnostics: [] };
  }

  private buildNode(
    tag: RawOpenTag,
    tracker: NodeIdTracker,
    collector: DiagnosticCollector,
    plans: Map<string, NodePlan>,
  ): { key: string; kind: "leaf" | "group" } {
    let idAttr: RawAttr | undefined;
    for (const attr of tag.attrs) {
      if (attr.form !== "spread" && attr.name === "id") {
        idAttr = attr;
      }
    }
    const requestedId =
      idAttr !== undefined && idAttr.form === "literal"
        ? idAttr.value
        : undefined;
    const claim = tracker.claim(requestedId);
    const key = claim.key;

    const cachedTemplate = this.nodeTemplateCache.get(tag.text);
    if (cachedTemplate !== undefined) {
      const nodePlan: NodePlan = {
        key,
        name: tag.name,
        kind: cachedTemplate.kind,
        attrs: cachedTemplate.attrs,
        childrenAllowed: cachedTemplate.childrenAllowed,
        position: cachedTemplate.position,
        ...(cachedTemplate.hasInitial
          ? { initial: cachedTemplate.initial }
          : {}),
        diagnostics: [],
      };
      plans.set(key, nodePlan);
      return { key, kind: cachedTemplate.kind };
    }

    const nodeDiagnostics: Diagnostic[] = [];
    const addNodeDiagnostic = (diagnostic: Diagnostic): void => {
      if (nodeDiagnostics.length < this.maxDiagnostics) {
        nodeDiagnostics.push(diagnostic);
      }
      collector.add(diagnostic);
    };
    if (claim.diagnostic !== undefined) {
      addNodeDiagnostic(claim.diagnostic);
    }
    if (idAttr !== undefined && idAttr.form !== "literal") {
      addNodeDiagnostic(
        createDiagnostic(
          W_PROP_TYPE,
          `Prop "id" on component "${tag.name}" expects a string literal`,
          {
            key,
            attr: "id",
            detail: { component: tag.name, expected: "string" },
          },
        ),
      );
    }

    const reserved = isReservedComponentName(tag.name);
    const spec = reserved ? undefined : this.lookupSpec(tag.name);
    if (reserved) {
      addNodeDiagnostic(
        createDiagnostic(
          W_RESERVED_NAME,
          `Component name "${tag.name}" uses the reserved IUI prefix`,
          { key, attr: "name", detail: { name: tag.name } },
        ),
      );
    } else if (this.hasValidation && spec === undefined) {
      addNodeDiagnostic(
        createDiagnostic(
          W_UNKNOWN_COMPONENT,
          `Unknown component "${tag.name}"`,
          { key, attr: "name", detail: { name: tag.name } },
        ),
      );
    }

    const attrs: Record<string, AttrPlan> = Object.create(null);
    let initialValue: unknown;
    let hasInitial = false;
    let hasSourceAttr = false;

    for (const attr of tag.attrs) {
      if (attr.form === "spread") {
        addNodeDiagnostic(
          createDiagnostic(
            W_SPREAD_UNSUPPORTED,
            `Spread attributes are not supported on <${tag.name}>`,
            {
              key,
              attr: "spread",
              detail: { component: tag.name, raw: attr.value },
            },
          ),
        );
        continue;
      }
      const attrName = attr.name;
      if (attrName === "class" || attrName === "style") {
        addNodeDiagnostic(
          createDiagnostic(
            W_UNKNOWN_PROP,
            `Unknown prop "${attrName}" on component "${tag.name}"`,
            {
              key,
              attr: attrName,
              detail: { component: tag.name },
            },
          ),
        );
        continue;
      }
      const eventSpec =
        spec !== undefined &&
        spec.events !== undefined &&
        hasOwn(spec.events, attrName)
          ? spec.events[attrName]
          : undefined;
      const propSpec: PropSpec | undefined =
        spec !== undefined && hasOwn(spec.props, attrName)
          ? spec.props[attrName]
          : undefined;
      const isGeneric =
        GENERIC_PROPS.has(attrName) ||
        (spec !== undefined &&
          spec.binding === true &&
          (attrName === "bind" || attrName === "initial"));
      if (
        spec !== undefined &&
        eventSpec === undefined &&
        propSpec === undefined &&
        !isGeneric
      ) {
        addNodeDiagnostic(
          createDiagnostic(
            W_UNKNOWN_PROP,
            `Unknown prop "${attrName}" on component "${tag.name}"`,
            {
              key,
              attr: attrName,
              detail: { component: tag.name },
            },
          ),
        );
        continue;
      }

      if (attrName === "source") hasSourceAttr = true;
      const isActionProp =
        eventSpec !== undefined || propSpec?.type === "action";
      let plan: AttrPlan | undefined;

      if (isActionProp) {
        if (attr.form !== "expr") {
          // Only `{...}` expressions may become actions. A quoted string or
          // boolean shorthand must never be compiled/executed as action code.
          const rawValue =
            attr.form === "literal" ? (attr.value ?? "") : "true";
          const diagnostic = createDiagnostic(
            W_INVALID_ACTION,
            `Prop "${attrName}" on component "${tag.name}" must be an action expression`,
            {
              key,
              attr: attrName,
              detail: { component: tag.name, form: attr.form },
            },
          );
          addNodeDiagnostic(diagnostic);
          plan = {
            kind: "expr",
            value: propSpec?.default,
            raw: rawValue,
            diagnostics: [diagnostic],
          };
        } else {
          const source = attr.value ?? "";
          const compiled = this.compileActionAttr(source, key, attrName);
          if (compiled.action !== undefined) {
            plan = {
              kind: "expr",
              value: undefined,
              action: compiled.action,
              raw: source,
            };
          } else {
            for (const diagnostic of compiled.diagnostics) {
              addNodeDiagnostic(diagnostic);
            }
            plan = {
              kind: "expr",
              value: propSpec?.default,
              raw: source,
              diagnostics: compiled.diagnostics.slice(),
            };
          }
        }
      } else if (attr.form === "bool") {
        if (propSpec !== undefined && !matchesPropType(propSpec, true)) {
          addNodeDiagnostic(
            createDiagnostic(
              W_PROP_TYPE,
              `Prop "${attrName}" on component "${tag.name}" expects ${propSpec.type}`,
              {
                key,
                attr: attrName,
                detail: { component: tag.name, expected: propSpec.type },
              },
            ),
          );
        } else {
          plan = { kind: "bool", value: true, raw: "true" };
        }
      } else if (attr.form === "literal") {
        const value = attr.value ?? "";
        if (propSpec !== undefined && !matchesPropType(propSpec, value)) {
          addNodeDiagnostic(
            createDiagnostic(
              W_PROP_TYPE,
              `Prop "${attrName}" on component "${tag.name}" expects ${propSpec.type}`,
              {
                key,
                attr: attrName,
                detail: { component: tag.name, expected: propSpec.type },
              },
            ),
          );
        } else {
          plan = { kind: "literal", value, raw: value };
        }
      } else {
        const source = attr.value ?? "";
        const compiled = this.compileExpressionAttr(source, key, attrName);
        if (compiled.ast !== undefined) {
          plan = {
            kind: "expr",
            value: undefined,
            ast: compiled.ast,
            raw: source,
          };
        } else {
          for (const diagnostic of compiled.diagnostics) {
            addNodeDiagnostic(diagnostic);
          }
          plan = {
            kind: "expr",
            value: propSpec?.default,
            raw: source,
            diagnostics: compiled.diagnostics.slice(),
          };
        }
      }

      if (plan !== undefined) {
        attrs[attrName] = plan;
        if (attrName === "initial" && !hasInitial) {
          if (plan.kind === "literal" || plan.kind === "bool") {
            initialValue = plan.value;
            hasInitial = true;
          } else if (
            plan.kind === "expr" &&
            plan.ast !== undefined &&
            plan.ast.kind === "literal"
          ) {
            initialValue = plan.ast.value;
            hasInitial = true;
          }
        }
      }
    }

    if (spec !== undefined) {
      // A source-bound component receives its data through the data slot; the
      // patch-provided props below are optional when `source` is present.
      const sourceBound = spec.source === true && attrs["source"] !== undefined;
      for (const propName of Object.keys(spec.props)) {
        const propSpec = spec.props[propName];
        const sourceProvided =
          sourceBound &&
          (propName === "value" ||
            propName === "data" ||
            propName === "before" ||
            propName === "after" ||
            propName === "src");
        if (
          propSpec.required === true &&
          attrs[propName] === undefined &&
          !sourceProvided
        ) {
          addNodeDiagnostic(
            createDiagnostic(
              W_PROP_REQUIRED,
              `Missing required prop "${propName}" on component "${tag.name}"`,
              {
                key,
                attr: propName,
                detail: { component: tag.name },
              },
            ),
          );
        }
      }
    }

    let sourcePlan: SourcePlan | undefined;
    const sourceAttr = attrs["source"];
    if (sourceAttr !== undefined) {
      if (sourceAttr.kind === "literal" && typeof sourceAttr.value === "string") {
        const hasId = claim.valid;
        if (!hasId) {
          addNodeDiagnostic(
            createDiagnostic(
              W_SOURCE_NO_ID,
              `Component "${tag.name}" uses source without a valid id`,
              {
                key,
                attr: "source",
                detail: { name: tag.name },
              },
            ),
          );
        }
        const argsAttr = attrs["args"];
        const argsAst =
          argsAttr !== undefined && argsAttr.kind === "expr"
            ? argsAttr.ast
            : undefined;
        const argsRaw =
          argsAttr !== undefined && argsAttr.kind === "expr"
            ? argsAttr.raw
            : undefined;
        sourcePlan = {
          name: sourceAttr.value,
          hasId,
          ...(argsAst !== undefined ? { args: argsAst } : {}),
          ...(argsRaw !== undefined ? { argsRaw } : {}),
        };
      } else {
        addNodeDiagnostic(
          createDiagnostic(
            W_PROP_TYPE,
            `Prop "source" on component "${tag.name}" expects a string literal`,
            {
              key,
              attr: "source",
              detail: { component: tag.name, expected: "string" },
            },
          ),
        );
      }
    }

    // Paired tags are groups, except when the spec declares `children: "none"`
    // (leaf-only component): keep the plan consistent as a leaf. The matching
    // closing tag is still consumed/dropped by the stack frame.
    let kind: "leaf" | "group" = tag.selfClosing ? "leaf" : "group";
    if (spec !== undefined && spec.children === "none") {
      kind = "leaf";
    }
    const childrenAllowed =
      kind === "leaf"
        ? false
        : spec !== undefined
          ? spec.children === undefined
            ? true
            : spec.children !== "none"
          : true;
    const position: ComponentPosition = spec?.position ?? "block";

    const nodePlan: NodePlan = {
      key,
      name: tag.name,
      kind,
      attrs,
      childrenAllowed,
      position,
      ...(sourcePlan !== undefined ? { source: sourcePlan } : {}),
      ...(hasInitial ? { initial: initialValue } : {}),
      diagnostics: nodeDiagnostics,
    };
    plans.set(key, nodePlan);
    if (
      nodeDiagnostics.length === 0 &&
      idAttr === undefined &&
      !hasSourceAttr
    ) {
      this.nodeTemplateCache.set(tag.text, {
        kind,
        attrs,
        childrenAllowed,
        position,
        hasInitial,
        initial: initialValue,
      });
    }
    return { key, kind };
  }

  private scan(): StreamLexerSnapshot {
    const rawInput = this.rawText;
    const streaming = this.streamingFlag;
    const collector = new DiagnosticCollector(this.maxDiagnostics);
    const plans = new Map<string, NodePlan>();
    const tracker = new NodeIdTracker();
    let out = "";
    let truncated = false;
    let heldBack = "";
    let tailStart = -1;
    let tailEnd = -1;
    let ignoredDepth = 0;
    let depthExceeded = false;

    const raw = rawInput;
    if (this.rawLengthTotal > this.maxAnswerChars) {
      truncated = true;
      collector.add(
        createDiagnostic(
          E_ANSWER_TOO_LARGE,
          `Answer length ${this.rawLengthTotal} exceeds ${this.maxAnswerChars} characters`,
          {
            detail: { length: this.rawLengthTotal, limit: this.maxAnswerChars },
          },
        ),
      );
    }

    const stack: Array<{
      key: string;
      name: string;
      emitsClose: boolean;
      blockClose: boolean;
    }> = [];
    let tagCount = 0;
    const length = raw.length;
    let autolinkStarts: Set<number> | undefined;
    const reportedNotTagNames = new Set<string>();
    let i = 0;
    let textStart = 0;
    let atLineStart = true;

    const flush = (end: number): void => {
      if (end > textStart) {
        out += raw.slice(textStart, end);
      }
      textStart = end;
    };

    while (i < length) {
      if (atLineStart) {
        const fence = detectFence(raw, i);
        if (fence !== null) {
          flush(i);
          const fenceEnd = findFenceEnd(raw, fence);
          out += raw.slice(i, fenceEnd);
          i = fenceEnd;
          textStart = i;
          atLineStart = i > 0 && raw.charCodeAt(i - 1) === 10;
          continue;
        }
        atLineStart = false;
      }
      const ch = raw.charAt(i);

      if (ch === "\n") {
        i += 1;
        atLineStart = true;
        continue;
      }

      if (ch === "<") {
        if (i > 0 && isEscapedAt(raw, i)) {
          i += 1;
          atLineStart = false;
          continue;
        }
        flush(i);
        const cachedTag = this.tagCache.get(i);
        let tag: TagScanResult;
        if (cachedTag !== undefined && raw.startsWith(cachedTag.text, i)) {
          tag = cachedTag.result;
        } else {
          this.tagCache.delete(i);
          tag = scanTag(raw, i);
          if (tag.kind === "open" || tag.kind === "close") {
            this.tagCache.set(i, { text: tag.text, result: tag });
          }
        }
        if (tag.kind === "not-tag") {
          // `<` followed by an ASCII letter looks like raw HTML/component tag
          // markup (e.g. `<script/>`, `<div/>`, `<Foo-Bar/>`) rather than prose
          // (`a < b`). Escape `<` so TextView MDX cannot parse it as a custom
          // tag, except valid Markdown URI/email autolinks. Emit a bounded
          // warning diagnostic so raw tag attempts are not silent.
          if (isLetterCode(raw.charCodeAt(i + 1))) {
            // Build autolink set lazily (once per scan, O(n) total) only when a
            // tag-like not-tag candidate is actually encountered.
            if (autolinkStarts === undefined) {
              autolinkStarts = collectAutolinkStarts(raw);
            }
            if (!autolinkStarts.has(i)) {
              let nameEnd = i + 1;
              while (
                nameEnd < length &&
                nameEnd - (i + 1) < 64 &&
                isNamePartCode(raw.charCodeAt(nameEnd))
              ) {
                nameEnd += 1;
              }
              const name = raw.slice(i + 1, nameEnd);
              // One diagnostic per distinct name per scan (collector also
              // dedupes across scans / with unmatched closing tag of same name).
              if (!reportedNotTagNames.has(name)) {
                reportedNotTagNames.add(name);
                collector.add(
                  createDiagnostic(
                    W_TAG_MISMATCH,
                    `Tag "${name}" outside IUI syntax treated as literal text`,
                    { attr: "tag", detail: { name } },
                  ),
                );
              }
              out += "\\<";
            } else {
              out += "<";
            }
          } else {
            out += "<";
          }
          i += 1;
          textStart = i;
          atLineStart = false;
          continue;
        }
        if (tag.kind === "incomplete") {
          if (streaming) {
            heldBack = raw.slice(i);
            i = length;
            textStart = length;
            break;
          }
          collector.add(
            createDiagnostic(
              E_TAG_UNCLOSED,
              `Unclosed tag at end of input (${tag.reason})`,
              {
                attr: "tag",
                detail: { text: raw.slice(i), reason: tag.reason },
              },
            ),
          );
          tailStart = out.length;
          out += raw.slice(i);
          tailEnd = out.length;
          i = length;
          textStart = length;
          break;
        }
        if (tag.kind === "malformed") {
          collector.add(
            createDiagnostic(E_TAG_MALFORMED, tag.message, {
              attr: "tag",
              detail: { text: raw.slice(i, tag.end) },
            }),
          );
          out += raw.slice(i, tag.end);
          i = tag.end;
          textStart = i;
          atLineStart = false;
          continue;
        }
        if (tag.kind === "close") {
          if (ignoredDepth > 0) {
            // Close of a tag ignored beyond the nesting-depth cap: consume it
            // without emitting a marker or a mismatch diagnostic.
            ignoredDepth -= 1;
            i = tag.end;
            textStart = i;
            atLineStart = false;
            continue;
          }
          if (stack.length === 0) {
            collector.add(
              createDiagnostic(
                W_TAG_MISMATCH,
                `Tag "${tag.name}" outside IUI syntax treated as literal text`,
                { attr: "tag", detail: { name: tag.name } },
              ),
            );
          } else {
            const top = stack[stack.length - 1];
            if (top.name === tag.name) {
              stack.pop();
              if (top.emitsClose) {
                out += "</IUIGroup>";
              }
            } else {
              collector.add(
                createDiagnostic(
                  W_TAG_MISMATCH,
                  `Mismatched closing tag </${tag.name}>; expected </${top.name}>`,
                  {
                    key: top.key,
                    attr: "tag",
                    detail: { name: tag.name, expected: top.name },
                  },
                ),
              );
            }
          }
          i = tag.end;
          textStart = i;
          atLineStart = false;
          continue;
        }

        // Open tag (leaf or group).
        if (ignoredDepth > 0) {
          // Inside an ignored over-depth subtree: drop the wrapper tag and keep
          // its text content in the deepest rendered container.
          if (!tag.selfClosing) ignoredDepth += 1;
          i = tag.end;
          textStart = i;
          atLineStart = false;
          continue;
        }
        if (!tag.selfClosing && stack.length >= STREAM_MAX_NESTING_DEPTH) {
          if (!depthExceeded) {
            depthExceeded = true;
            truncated = true;
            collector.add(
              createDiagnostic(
                E_ANSWER_TOO_LARGE,
                `Component nesting depth exceeds ${STREAM_MAX_NESTING_DEPTH} levels`,
                { detail: { limit: STREAM_MAX_NESTING_DEPTH, name: tag.name } },
              ),
            );
          }
          ignoredDepth = 1;
          i = tag.end;
          textStart = i;
          atLineStart = false;
          continue;
        }
        if (tagCount >= this.maxNodes) {
          truncated = true;
          collector.add(
            createDiagnostic(
              E_ANSWER_TOO_LARGE,
              `Node count exceeds ${this.maxNodes} components`,
              { detail: { limit: this.maxNodes, name: tag.name } },
            ),
          );
          // Stop parsing further tags/expressions but keep the remaining raw
          // tail as plain text so user-visible content is never dropped. The
          // renderer escapes only this tail segment.
          tailStart = out.length;
          out += raw.slice(i);
          tailEnd = out.length;
          i = length;
          textStart = length;
          break;
        }
        tagCount += 1;
        const built = this.buildNode(tag, tracker, collector, plans);
        if (built.kind === "leaf") {
          out += `<IUINode key="${built.key}"/>`;
        } else {
          out += `<IUIGroup key="${built.key}">`;
        }
        if (!tag.selfClosing) {
          stack.push({
            key: built.key,
            name: tag.name,
            emitsClose: built.kind === "group",
            blockClose:
              raw.charAt(tag.end) === "\n" || raw.charAt(tag.end) === "\r",
          });
        }
        i = tag.end;
        textStart = i;
        atLineStart = false;
        continue;
      }

      if (ch === "`") {
        if (i > 0 && isEscapedAt(raw, i)) {
          i += 1;
          atLineStart = false;
          continue;
        }
        flush(i);
        let run = 1;
        while (i + run < length && raw.charAt(i + run) === "`") run += 1;
        let search = i + run;
        let close = -1;
        while (search < length) {
          const found = raw.indexOf("`", search);
          if (found < 0) break;
          let foundRun = 1;
          while (
            found + foundRun < length &&
            raw.charAt(found + foundRun) === "`"
          ) {
            foundRun += 1;
          }
          if (foundRun === run) {
            close = found + foundRun;
            break;
          }
          search = found + foundRun;
        }
        if (close >= 0) {
          out += raw.slice(i, close);
          i = close;
        } else if (streaming) {
          // Unmatched code span while streaming: withhold the tail so any
          // `<Tag>` inside is not parsed prematurely.
          heldBack = raw.slice(i);
          i = length;
          textStart = length;
          break;
        } else {
          out += raw.slice(i, i + run);
          i += run;
        }
        textStart = i;
        atLineStart = i > 0 && raw.charCodeAt(i - 1) === 10;
        continue;
      }

      if (ch === "$") {
        if (i > 0 && isEscapedAt(raw, i)) {
          i += 1;
          continue;
        }
        if (raw.charAt(i + 1) === "$") {
          flush(i);
          const close = raw.indexOf("$$", i + 2);
          if (close >= 0) {
            out += raw.slice(i, close + 2);
            i = close + 2;
          } else if (streaming) {
            heldBack = raw.slice(i);
            i = length;
            textStart = length;
            break;
          } else {
            out += "$$";
            i += 2;
          }
          textStart = i;
          atLineStart = i > 0 && raw.charCodeAt(i - 1) === 10;
          continue;
        }
        const nextCh = raw.charAt(i + 1);
        if (nextCh === "" || isSpaceChar(nextCh)) {
          i += 1;
          continue;
        }
        let j = i + 1;
        let close = -1;
        while (j < length && raw.charAt(j) !== "\n") {
          if (
            raw.charAt(j) === "$" &&
            !isEscapedAt(raw, j) &&
            !isSpaceChar(raw.charAt(j - 1)) &&
            !isDigitChar(raw.charAt(j + 1))
          ) {
            close = j;
            break;
          }
          j += 1;
        }
        if (close >= 0) {
          flush(i);
          out += raw.slice(i, close + 1);
          i = close + 1;
          textStart = i;
          atLineStart = i > 0 && raw.charCodeAt(i - 1) === 10;
          continue;
        }
        if (streaming && j >= length) {
          // Potential inline math span still open at EOF: hold the tail.
          flush(i);
          heldBack = raw.slice(i);
          i = length;
          textStart = length;
          break;
        }
        i += 1;
        continue;
      }

      if (ch === "{") {
        if (i > 0 && isEscapedAt(raw, i)) {
          i += 1;
          atLineStart = false;
          continue;
        }
        const braces = scanBraces(raw, i);
        if (!braces.ok) {
          if (streaming) {
            flush(i);
            heldBack = raw.slice(i);
            i = length;
            textStart = length;
            break;
          }
          flush(i);
          out += escapeInlineLiteral(raw.slice(i));
          i = length;
          textStart = length;
          break;
        }
        const full = raw.slice(i, braces.end);
        const inner = raw.slice(i + 1, braces.innerEnd);
        if (!this.allowInline) {
          // Host policy disables inline expressions: emit literal text that
          // MDX cannot evaluate. No diagnostic (this is host configuration).
          flush(i);
          out += escapeInlineLiteral(full);
          i = braces.end;
          textStart = i;
          atLineStart = false;
          continue;
        }
        const validated = this.validateInlineExpression(inner);
        if (validated.ok) {
          // Valid read-only expression passes through for TextView MDX.
          i = braces.end;
          atLineStart = i > 0 && raw.charCodeAt(i - 1) === 10;
          continue;
        }
        for (const diagnostic of validated.diagnostics) {
          collector.add(diagnostic);
        }
        flush(i);
        out += escapeInlineLiteral(full);
        i = braces.end;
        textStart = i;
        atLineStart = false;
        continue;
      }

      // Fast path: skip plain characters without per-char string objects.
      const code = raw.charCodeAt(i);
      if (code !== 60 && code !== 96 && code !== 36 && code !== 123) {
        let p = i + 1;
        while (p < length) {
          const c = raw.charCodeAt(p);
          if (c === 60 || c === 96 || c === 36 || c === 123 || c === 10) {
            break;
          }
          p += 1;
        }
        i = p;
        atLineStart = false;
        continue;
      }
      i += 1;
    }

    flush(length);

    while (stack.length > 0) {
      const frame = stack.pop() as {
        key: string;
        name: string;
        emitsClose: boolean;
        blockClose: boolean;
      };
      if (frame.emitsClose) {
        // Block-mode groups (open tag followed by a newline) need a blank
        // line before the synthetic closer so TextView mdx recognizes the
        // matching custom-node close tag instead of rendering literal marker
        // text (SPEC §3.3 rule 6). Inline groups close directly to preserve
        // TextView's inline custom-node pairing.
        if (frame.blockClose && !out.endsWith("\n\n")) {
          out += out.endsWith("\n") ? "\n" : "\n\n";
        }
        out += "</IUIGroup>";
      }
      if (!streaming) {
        collector.add(
          createDiagnostic(
            E_TAG_UNCLOSED,
            `Unclosed component tag <${frame.name}>`,
            {
              key: frame.key,
              attr: "tag",
              detail: { name: frame.name },
            },
          ),
        );
      }
    }

    return {
      raw: rawInput,
      normalized: out,
      plans,
      diagnostics: collector.list(),
      streaming,
      heldBack,
      truncated,
      ...(tailStart >= 0
        ? { truncatedTailStart: tailStart, truncatedTailEnd: tailEnd }
        : {}),
    };
  }
}

/** Create an incremental StreamLexer (SPEC §3.3). */
export function createStreamLexer(
  options: StreamLexerOptions = {},
): StreamLexer {
  return new StreamLexer(options);
}

/** One-shot convenience: scan `raw` with the given options. */
export function lexStream(
  raw: string,
  options: StreamLexerOptions = {},
): StreamLexerSnapshot {
  const lexer = new StreamLexer(options);
  return lexer.setRaw(raw);
}
