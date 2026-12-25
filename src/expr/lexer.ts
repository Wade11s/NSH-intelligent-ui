/**
 * Hand-written lexer for IU-Expr / IU-Action (SPEC §3.4, §3.5).
 * No dependencies and no dynamic code.
 */

export type TokenType =
  | "number"
  | "string"
  | "identifier"
  | "punctuator"
  | "eof";

export interface Token {
  readonly type: TokenType;
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

export interface TokenizeResult {
  readonly ok: boolean;
  readonly tokens: readonly Token[];
  readonly error?: { readonly message: string; readonly position: number };
}

/** Hard safety cap on source length before lexing (configurable budgets are lower). */
export const HARD_MAX_SOURCE_LENGTH = 16384;

const SINGLE_PUNCTUATORS = "()[]{},:?.";
const OPERATOR_CHARS = "+-*/%<>=!&|";
const TWO_CHAR_OPERATORS = [
  "===",
  "!==",
  "||",
  "&&",
  "==",
  "!=",
  "<=",
  ">=",
  "=>",
  "++",
  "--",
  "+=",
  "-=",
  "??",
  "?.",
];
const THREE_CHAR_OPERATORS = ["===", "!==", "..."];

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

function lexError(message: string, position: number): TokenizeResult {
  return { ok: false, tokens: [], error: { message, position } };
}

function decodeEscape(source: string, index: number): { value: string; next: number } | { error: string } {
  // `index` points at the backslash.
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
 * Tokenize one expression or action source. Never throws; lex errors are
 * returned as `{ ok: false, error }`.
 */
export function tokenize(source: string): TokenizeResult {
  if (typeof source !== "string") {
    return lexError("Expression source must be a string", 0);
  }
  if (source.length > HARD_MAX_SOURCE_LENGTH) {
    return lexError(`Expression source exceeds ${HARD_MAX_SOURCE_LENGTH} characters`, 0);
  }

  const tokens: Token[] = [];
  let index = 0;
  const length = source.length;

  while (index < length) {
    const code = source.charCodeAt(index);
    if (isWhitespace(code)) {
      index += 1;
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
      // Reject trailing identifier characters (e.g. 1abc, 0x10).
      const after = source.charCodeAt(index);
      if (isIdentifierStart(after)) {
        return lexError(`Invalid number literal "${raw}${source.charAt(index)}"`, start);
      }
      tokens.push({ type: "number", value: raw, start, end: index });
      continue;
    }

    // Strings.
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

    // Identifiers / keywords.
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

    // Operators and punctuators.
    const three = source.slice(index, index + 3);
    if (THREE_CHAR_OPERATORS.indexOf(three) >= 0) {
      tokens.push({ type: "punctuator", value: three, start: index, end: index + 3 });
      index += 3;
      continue;
    }
    const two = source.slice(index, index + 2);
    if (TWO_CHAR_OPERATORS.indexOf(two) >= 0) {
      tokens.push({ type: "punctuator", value: two, start: index, end: index + 2 });
      index += 2;
      continue;
    }
    const ch = source.charAt(index);
    if (SINGLE_PUNCTUATORS.indexOf(ch) >= 0) {
      tokens.push({ type: "punctuator", value: ch, start: index, end: index + 1 });
      index += 1;
      continue;
    }
    if (OPERATOR_CHARS.indexOf(ch) >= 0) {
      // Includes =, <, >, !, +, -, *, /, %, &, | when not part of a known operator.
      tokens.push({ type: "punctuator", value: ch, start: index, end: index + 1 });
      index += 1;
      continue;
    }

    return lexError(`Unexpected character "${ch}"`, index);
  }

  tokens.push({ type: "eof", value: "", start: length, end: length });
  return { ok: true, tokens };
}
