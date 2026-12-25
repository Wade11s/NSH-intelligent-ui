/**
 * Tokenizer for IU-Logic blocks (SPEC §3.5.1).
 *
 * Hand-written and dependency-free: it recognizes the bounded JS-like subset
 * (identifiers, numbers, strings, punctuation/operators, comments) and rejects
 * unsupported characters (template literals, regex flags, etc.) as parse
 * errors. It never throws; failures return `{ ok: false, error }`.
 */

export type LogicTokenType =
  | "identifier"
  | "number"
  | "string"
  | "punctuator"
  | "eof";

export interface LogicToken {
  readonly type: LogicTokenType;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface LogicTokenizeResult {
  readonly ok: boolean;
  readonly tokens: readonly LogicToken[];
  readonly error?: { readonly message: string; readonly position: number };
}

const SINGLE_PUNCTUATORS = "()[]{},;:.?";
const OPERATOR_CHARS = "+-*/%<>=!&|";

const MULTI_PUNCTUATORS: readonly string[] = [
  "===",
  "!==",
  ">>>",
  "<<=",
  ">>=",
  "**=",
  "...",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "=>",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "??",
  "?.",
  "<<",
  ">>",
  "**",
];

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isIdentifierStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 || // _
    code === 36 // $
  );
}

function isIdentifierPart(code: number): boolean {
  return isIdentifierStart(code) || isDigit(code);
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function lexError(message: string, position: number): LogicTokenizeResult {
  return { ok: false, tokens: [], error: { message, position } };
}

function decodeEscape(
  source: string,
  index: number,
): { value: string; next: number } | { error: string } {
  const next = source.charAt(index + 1);
  switch (next) {
    case "n":
      return { value: "\n", next: index + 2 };
    case "r":
      return { value: "\r", next: index + 2 };
    case "t":
      return { value: "\t", next: index + 2 };
    case "b":
      return { value: "\b", next: index + 2 };
    case "f":
      return { value: "\f", next: index + 2 };
    case "v":
      return { value: "\v", next: index + 2 };
    case "0":
      return { value: "\0", next: index + 2 };
    case "\\":
    case "\"":
    case "'":
    case "/":
      return { value: next, next: index + 2 };
    case "u": {
      const hex = source.slice(index + 2, index + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { error: "Invalid unicode escape in string" };
      }
      return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 6 };
    }
    default:
      return { error: `Invalid escape sequence "\\${next}"` };
  }
}


/**
 * Replace `//` and `/* ... *\/` comment ranges with spaces, preserving string
 * literals, newlines and the original length/offsets. Used before slicing raw
 * statement sources for the IU-Expr/IU-Action parsers (which do not accept
 * comments themselves).
 */
export function maskLogicComments(source: string): string {
  if (typeof source !== "string" || source.length === 0) return "";
  let out = "";
  let index = 0;
  const length = source.length;
  while (index < length) {
    const ch = source.charAt(index);
    if (ch === "\"" || ch === "'") {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < length) {
        const current = source.charAt(index);
        if (current === "\\") {
          out += current;
          index += 1;
          if (index < length) {
            out += source.charAt(index);
            index += 1;
          }
          continue;
        }
        out += current;
        index += 1;
        if (current === quote) break;
        if (current === "\n" || current === "\r") break;
      }
      continue;
    }
    if (ch === "/" && source.charAt(index + 1) === "/") {
      out += "  ";
      index += 2;
      while (index < length && source.charAt(index) !== "\n") {
        out += " ";
        index += 1;
      }
      continue;
    }
    if (ch === "/" && source.charAt(index + 1) === "*") {
      out += "  ";
      index += 2;
      while (index < length) {
        if (
          source.charAt(index) === "*" &&
          source.charAt(index + 1) === "/"
        ) {
          out += "  ";
          index += 2;
          break;
        }
        const current = source.charAt(index);
        out += current === "\n" ? "\n" : " ";
        index += 1;
      }
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/**
 * Tokenize one logic module source. Comments (`//`, `/* ... *\/`) are skipped.
 * Never throws.
 */
export function tokenizeLogic(source: string): LogicTokenizeResult {
  if (typeof source !== "string") {
    return lexError("Logic source must be a string", 0);
  }
  const tokens: LogicToken[] = [];
  const length = source.length;
  let index = 0;

  while (index < length) {
    const code = source.charCodeAt(index);
    if (isWhitespace(code)) {
      index += 1;
      continue;
    }

    // Line comment.
    if (code === 47 && source.charCodeAt(index + 1) === 47) {
      index += 2;
      while (index < length && source.charCodeAt(index) !== 10) index += 1;
      continue;
    }
    // Block comment.
    if (code === 47 && source.charCodeAt(index + 1) === 42) {
      const start = index;
      index += 2;
      let closed = false;
      while (index < length) {
        if (
          source.charCodeAt(index) === 42 &&
          source.charCodeAt(index + 1) === 47
        ) {
          index += 2;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) {
        return lexError("Unterminated block comment", start);
      }
      continue;
    }

    // Numbers: decimal with optional fraction and exponent.
    if (isDigit(code) || (code === 46 && isDigit(source.charCodeAt(index + 1)))) {
      const start = index;
      if (code === 46) {
        index += 1;
        while (index < length && isDigit(source.charCodeAt(index))) index += 1;
      } else {
        while (index < length && isDigit(source.charCodeAt(index))) index += 1;
        if (source.charCodeAt(index) === 46) {
          index += 1;
          while (index < length && isDigit(source.charCodeAt(index))) index += 1;
        }
      }
      const expCode = source.charCodeAt(index);
      if (expCode === 101 || expCode === 69) {
        const expStart = index;
        index += 1;
        const signCode = source.charCodeAt(index);
        if (signCode === 43 || signCode === 45) index += 1;
        const digitsStart = index;
        while (index < length && isDigit(source.charCodeAt(index))) index += 1;
        if (index === digitsStart) {
          return lexError("Invalid number exponent", expStart);
        }
      }
      const raw = source.slice(start, index);
      const after = source.charCodeAt(index);
      if (isIdentifierStart(after)) {
        return lexError(
          `Invalid number literal "${raw}${source.charAt(index)}"`,
          start,
        );
      }
      tokens.push({ type: "number", value: raw, start, end: index });
      continue;
    }

    // Strings (single or double quoted; template literals are rejected).
    if (code === 34 || code === 39) {
      const quote = source.charAt(index);
      const start = index;
      index += 1;
      let value = "";
      let closed = false;
      while (index < length) {
        const ch = source.charAt(index);
        if (ch === quote) {
          index += 1;
          closed = true;
          break;
        }
        if (ch === "\\") {
          const escaped = decodeEscape(source, index);
          if ("error" in escaped) {
            return lexError(escaped.error, index);
          }
          value += escaped.value;
          index = escaped.next;
          continue;
        }
        if (ch === "\n" || ch === "\r") {
          return lexError("Unterminated string literal", start);
        }
        value += ch;
        index += 1;
      }
      if (!closed) {
        return lexError("Unterminated string literal", start);
      }
      tokens.push({ type: "string", value, start, end: index });
      continue;
    }

    // Identifiers and keywords.
    if (isIdentifierStart(code)) {
      const start = index;
      index += 1;
      while (index < length && isIdentifierPart(source.charCodeAt(index))) {
        index += 1;
      }
      tokens.push({
        type: "identifier",
        value: source.slice(start, index),
        start,
        end: index,
      });
      continue;
    }

    // Multi-character punctuators/operators (longest first).
    let matched: string | undefined;
    for (const candidate of MULTI_PUNCTUATORS) {
      if (source.startsWith(candidate, index)) {
        matched = candidate;
        break;
      }
    }
    if (matched !== undefined) {
      tokens.push({
        type: "punctuator",
        value: matched,
        start: index,
        end: index + matched.length,
      });
      index += matched.length;
      continue;
    }

    const ch = source.charAt(index);
    if (SINGLE_PUNCTUATORS.indexOf(ch) >= 0 || OPERATOR_CHARS.indexOf(ch) >= 0) {
      tokens.push({ type: "punctuator", value: ch, start: index, end: index + 1 });
      index += 1;
      continue;
    }

    return lexError(`Unexpected character "${ch}"`, index);
  }

  tokens.push({ type: "eof", value: "", start: length, end: length });
  return { ok: true, tokens };
}
