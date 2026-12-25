/**
 * Pure HTML sanitizer for the `<Html>` escape hatch's default read-only
 * `TextView` html mode (SPEC §4.2 rule 4).
 *
 * Design: a small state-machine scanner rather than regex-only stripping.
 * Only an allowlist of reader-safe formatting tags is emitted; all attributes
 * except a validated `<a href>` are dropped (so `on*` handlers, `style=`,
 * `src`, `srcdoc`, `formaction`, etc. never survive). Script/style/iframe-like
 * elements have their contents removed, including unclosed ones, and comments
 * are skipped entirely. URLs are entity-decoded, control-character-stripped
 * and scheme-checked before being kept.
 */

/** Maximum HTML input characters accepted before clean truncation. */
export const MAX_HTML_CHARS = 32_768;

const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "br",
  "hr",
  "a",
]);

const VOID_ALLOWED_TAGS: ReadonlySet<string> = new Set(["br", "hr"]);

/** Elements whose entire contents are dropped (not just their tags). */
const DROP_CONTENT_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "webview",
  "svg",
  "math",
  "template",
  "noscript",
]);

const RAW_TEXT_DROP_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "template",
]);

/** Void elements in the drop-content set: strip the tag, keep later content. */
const VOID_DROP_TAGS: ReadonlySet<string> = new Set([
  "embed",
  "frame",
  "param",
  "source",
  "track",
  "area",
  "wbr",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  sol: "/",
  bsol: "\\",
  nbsp: " ",
  lpar: "(",
  rpar: ")",
  semi: ";",
  comma: ",",
  period: ".",
};

function isWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAsciiLetter(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  if (code >= 65 && code <= 90) return true;
  if (code >= 97 && code <= 122) return true;
  if (code >= 48 && code <= 57) return true;
  return ch === "-" || ch === ":" || ch === "_";
}

interface RawAttr {
  name: string;
  value: string;
}

interface ParsedStartTag {
  /** Index of `>` (or -1 when the input ended inside the tag). */
  end: number;
  attrs: RawAttr[];
  selfClosing: boolean;
}

/** Find the next `>` (simple; used for declarations and closing tags). */
function findTagEnd(source: string, from: number): number {
  const end = source.indexOf(">", from);
  return end < 0 ? -1 : end;
}

/**
 * Parse a start tag's attributes from `from` (just after the tag name).
 * Returns `undefined` when a `<` appears outside quotes before `>`, which
 * marks the tag malformed so the caller can restart scanning at that `<`.
 */
function parseStartTag(source: string, from: number): ParsedStartTag | undefined {
  const n = source.length;
  let i = from;
  const attrs: RawAttr[] = [];
  let selfClosing = false;
  while (i < n) {
    const ch = source[i];
    if (ch === "<") return undefined;
    if (ch === ">") return { end: i, attrs, selfClosing };
    if (isWhitespace(ch)) {
      i++;
      continue;
    }
    if (ch === "/") {
      if (source[i + 1] === ">") {
        return { end: i + 1, attrs, selfClosing: true };
      }
      i++;
      continue;
    }
    const nameStart = i;
    while (
      i < n &&
      !isWhitespace(source[i]) &&
      source[i] !== "=" &&
      source[i] !== ">" &&
      source[i] !== "/" &&
      source[i] !== "<"
    ) {
      i++;
    }
    if (i === nameStart) {
      i++;
      continue;
    }
    const attrName = source.slice(nameStart, i).toLowerCase();
    while (i < n && isWhitespace(source[i])) i++;
    let value = "";
    if (source[i] === "=") {
      i++;
      while (i < n && isWhitespace(source[i])) i++;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        i++;
        const valueStart = i;
        while (i < n && source[i] !== quote) i++;
        value = source.slice(valueStart, i);
        if (i < n) i++;
      } else {
        const valueStart = i;
        while (
          i < n &&
          !isWhitespace(source[i]) &&
          source[i] !== ">" &&
          source[i] !== "<"
        ) {
          i++;
        }
        value = source.slice(valueStart, i);
      }
    }
    attrs.push({ name: attrName, value });
  }
  return { end: -1, attrs, selfClosing };
}

/** Find the end (index after `>`) of the next `</name ...>` at/after `from`. */
function findClosingTagEnd(
  source: string,
  from: number,
  name: string,
): number {
  const n = source.length;
  let i = from;
  while (i < n) {
    const lt = source.indexOf("</", i);
    if (lt < 0) return -1;
    let j = lt + 2;
    let matched = true;
    for (let k = 0; k < name.length; k++) {
      const c = source[j + k];
      if (c === undefined || c.toLowerCase() !== name[k]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const after = source[j + name.length];
      if (
        after === undefined ||
        after === ">" ||
        after === "/" ||
        isWhitespace(after)
      ) {
        const end = findTagEnd(source, j + name.length);
        return end < 0 ? n : end + 1;
      }
    }
    i = lt + 2;
  }
  return -1;
}

/** Skip raw-text element contents (script/style) to just after its close. */
function skipToClosingTag(source: string, from: number, name: string): number {
  const end = findClosingTagEnd(source, from, name);
  return end < 0 ? source.length : end;
}

/** Skip nested element contents (iframe/object/svg/...) to after its close. */
function skipElementContents(source: string, from: number, name: string): number {
  const n = source.length;
  let depth = 1;
  let i = from;
  while (i < n) {
    const lt = source.indexOf("<", i);
    if (lt < 0) return n;
    const next = source[lt + 1];
    if (next === "!") {
      if (source.startsWith("<!--", lt)) {
        const end = source.indexOf("-->", lt + 4);
        i = end < 0 ? n : end + 3;
        continue;
      }
      const end = findTagEnd(source, lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (next === "/") {
      let j = lt + 2;
      while (j < n && isWhitespace(source[j])) j++;
      const nameStart = j;
      while (j < n && isTagNameChar(source[j])) j++;
      const tagName = source.slice(nameStart, j).toLowerCase();
      const end = findTagEnd(source, j);
      if (end < 0) return n;
      if (tagName === name) {
        depth--;
        if (depth === 0) return end + 1;
      }
      i = end + 1;
      continue;
    }
    if (!isAsciiLetter(next)) {
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    while (j < n && isTagNameChar(source[j])) j++;
    const tagName = source.slice(lt + 1, j).toLowerCase();
    const tag = parseStartTag(source, j);
    if (tag === undefined) {
      i = j;
      continue;
    }
    if (tag.end < 0) return n;
    if (tagName === name && !tag.selfClosing) depth++;
    i = tag.end + 1;
  }
  return n;
}

/** Decode common numeric and named HTML entities for URL scheme checks. */
export function decodeHtmlEntities(value: string): string {
  if (typeof value !== "string" || value.indexOf("&") < 0) {
    return typeof value === "string" ? value : "";
  }
  let out = "";
  let i = 0;
  const n = value.length;
  while (i < n) {
    const amp = value.indexOf("&", i);
    if (amp < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, amp);
    const rest = value.slice(amp);
    const numeric = /^&#(x[0-9a-fA-F]+|[0-9]+);?/.exec(rest);
    if (numeric !== null) {
      const body = numeric[1];
      const code =
        body.charAt(0) === "x" || body.charAt(0) === "X"
          ? parseInt(body.slice(1), 16)
          : parseInt(body, 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          out += String.fromCodePoint(code);
        } catch {
          // Ignore invalid code points.
        }
      }
      i = amp + numeric[0].length;
      continue;
    }
    const named = /^&([A-Za-z][A-Za-z0-9]*);?/.exec(rest);
    if (named !== null) {
      const replacement = NAMED_ENTITIES[named[1].toLowerCase()];
      if (replacement !== undefined) {
        out += replacement;
        i = amp + named[0].length;
        continue;
      }
    }
    out += "&";
    i = amp + 1;
  }
  return out;
}

/**
 * URL safety for sanitized HTML attributes: only `https:`, `mailto:`,
 * `#fragment`, and safe relative paths (no protocol-relative `//` or
 * backslash tricks). Entities and control/whitespace characters are decoded
 * and stripped before the scheme check so `java&#x73;cript:` cannot slip by.
 */
export function isSafeHtmlUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const decoded = decodeHtmlEntities(raw);
  // Strip ASCII/Unicode C0 controls and whitespace used for scheme obfuscation.
  const compact = decoded.replace(/[\u0000-\u0020\u007f-\u009f]+/g, "");
  if (compact.length === 0) return false;
  if (compact.charAt(0) === "#") return true;
  if (
    compact.startsWith("//") ||
    compact.startsWith("\\\\") ||
    compact.startsWith("/\\") ||
    compact.startsWith("\\/")
  ) {
    return false;
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(compact);
  if (scheme !== null) {
    const name = scheme[1].toLowerCase();
    return name === "https" || name === "mailto";
  }
  if (compact.charAt(0) === ":") return false;
  // Relative path / query / fragment with no scheme.
  return true;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function findAttr(attrs: readonly RawAttr[], name: string): string | undefined {
  for (const attr of attrs) {
    if (attr.name === name) return attr.value;
  }
  return undefined;
}

/**
 * Sanitize an HTML fragment for `TextView`'s read-only `html` mode.
 * Non-string input becomes `""`. Always returns a plain HTML fragment string.
 */
export function sanitizeHtmlForTextView(input: unknown): string {
  const source = typeof input === "string" ? input : "";
  const n = source.length;
  let out = "";
  let i = 0;

  while (i < n) {
    const ch = source[i];
    if (ch !== "<") {
      let next = source.indexOf("<", i);
      if (next < 0) next = n;
      out += source.slice(i, next);
      i = next;
      continue;
    }

    const next = source[i + 1];
    if (next === undefined) {
      out += "&lt;";
      i++;
      continue;
    }

    if (next === "!") {
      if (source.startsWith("<!--", i)) {
        const end = source.indexOf("-->", i + 4);
        i = end < 0 ? n : end + 3;
        continue;
      }
      if (source.startsWith("<![CDATA[", i)) {
        const end = source.indexOf("]]>", i + 9);
        i = end < 0 ? n : end + 3;
        continue;
      }
      const end = findTagEnd(source, i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }

    if (next === "?") {
      const end = source.indexOf("?>", i + 2);
      if (end >= 0) {
        i = end + 2;
        continue;
      }
      const gt = findTagEnd(source, i + 2);
      i = gt < 0 ? n : gt + 1;
      continue;
    }

    if (next === "/") {
      let j = i + 2;
      while (j < n && isWhitespace(source[j])) j++;
      const nameStart = j;
      while (j < n && isTagNameChar(source[j])) j++;
      const name = source.slice(nameStart, j).toLowerCase();
      const end = findTagEnd(source, j);
      i = end < 0 ? n : end + 1;
      if (ALLOWED_TAGS.has(name) && !VOID_ALLOWED_TAGS.has(name)) {
        out += `</${name}>`;
      }
      continue;
    }

    if (!isAsciiLetter(next)) {
      out += "&lt;";
      i++;
      continue;
    }

    let j = i + 1;
    while (j < n && isTagNameChar(source[j])) j++;
    const name = source.slice(i + 1, j).toLowerCase();
    const tag = parseStartTag(source, j);
    if (tag === undefined) {
      // Malformed tag containing a nested `<`: restart at that `<` so an
      // obfuscated `<scr<script>` still reaches the inner `<script>`.
      const lt = source.indexOf("<", j);
      i = lt < 0 ? n : lt;
      continue;
    }
    if (tag.end < 0) {
      // Unclosed tag at EOF: drop it and stop.
      i = n;
      continue;
    }
    i = tag.end + 1;

    if (DROP_CONTENT_TAGS.has(name)) {
      if (tag.selfClosing || VOID_DROP_TAGS.has(name)) continue;
      i = RAW_TEXT_DROP_TAGS.has(name)
        ? skipToClosingTag(source, i, name)
        : skipElementContents(source, i, name);
      continue;
    }

    if (!ALLOWED_TAGS.has(name)) {
      // Strip the tag markup but keep scanning its inner content.
      continue;
    }

    if (VOID_ALLOWED_TAGS.has(name)) {
      out += `<${name}>`;
      continue;
    }

    let attrText = "";
    if (name === "a") {
      const href = findAttr(tag.attrs, "href");
      if (href !== undefined && isSafeHtmlUrl(href)) {
        const decoded = decodeHtmlEntities(href).replace(
          /[\u0000-\u0020\u007f-\u009f]+/g,
          "",
        );
        attrText = ` href="${escapeAttr(decoded)}"`;
      }
    }
    out += `<${name}${attrText}>`;
  }

  return out;
}

function readInputString(value: unknown): string {
  let current = value;
  if (typeof current === "function") {
    try {
      current = (current as () => unknown)();
    } catch {
      return "";
    }
  }
  return typeof current === "string" ? current : "";
}

/** Resolve HTML source: non-empty `html`, else `content` (each may be a string or reactive getter). */
export function resolveHtmlInput(rawHtml: unknown, rawContent: unknown): string {
  const html = readInputString(rawHtml);
  if (html.length > 0) return html;
  return readInputString(rawContent);
}

/** Truncate HTML input cleanly to `maxChars` (default `MAX_HTML_CHARS`). */
export function clampHtmlInput(
  input: unknown,
  maxChars: number = MAX_HTML_CHARS,
): { text: string; truncated: boolean } {
  const source = typeof input === "string" ? input : "";
  const limit =
    typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0
      ? Math.floor(maxChars)
      : MAX_HTML_CHARS;
  if (source.length <= limit) return { text: source, truncated: false };
  return { text: source.slice(0, limit), truncated: true };
}
