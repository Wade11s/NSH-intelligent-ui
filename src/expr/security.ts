/**
 * Security policy constants shared by the IU-Expr and IU-Action parsers and
 * evaluators (SPEC §3.4, §3.5, §4.2).
 */

/** State key shape from SPEC §3.5. */
export const STATE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
export const STATE_KEY_MAX_LENGTH = 64;

/**
 * Properties that must never be read or written from model expressions,
 * including every dangerous Object/Function prototype entry.
 */
export const FORBIDDEN_PROPERTY_NAMES: readonly string[] = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "toLocaleString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "call",
  "apply",
  "bind",
  "caller",
  "callee",
  "arguments",
  "__parent__",
  "__count__",
  "__iterator__",
];

const forbiddenProperties = new Set<string>(FORBIDDEN_PROPERTY_NAMES);

export function isForbiddenPropertyName(name: string): boolean {
  if (forbiddenProperties.has(name)) return true;
  // Double-underscore names are reserved for host/prototype internals.
  if (name.length >= 4 && name.slice(0, 2) === "__" && name.slice(-2) === "__") {
    return true;
  }
  return false;
}

/**
 * Identifiers that are never valid roots in IU-Expr. Keywords such as `new`
 * and `function` are rejected separately by the parser.
 */
export const FORBIDDEN_IDENTIFIERS: readonly string[] = [
  "eval",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "require",
  "import",
  "export",
  "module",
  "exports",
  "globalThis",
  "global",
  "window",
  "self",
  "document",
  "process",
  "Deno",
  "Bun",
  "console",
  "Date",
  "RegExp",
  "Promise",
  "Proxy",
  "Reflect",
  "Symbol",
  "BigInt",
  "WeakMap",
  "WeakSet",
  "Map",
  "Set",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Intl",
  "WebAssembly",
  "JSON",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "queueMicrotask",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "localStorage",
  "sessionStorage",
  "random",
  "crypto",
  "performance",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "toLocaleString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "caller",
  "callee",
  "arguments",
  "__parent__",
  "__count__",
  "__iterator__",
];

const forbiddenIdentifiers = new Set<string>(FORBIDDEN_IDENTIFIERS);

export function isForbiddenIdentifier(name: string): boolean {
  if (forbiddenIdentifiers.has(name)) return true;
  if (name.length >= 4 && name.slice(0, 2) === "__" && name.slice(-2) === "__") {
    return true;
  }
  return false;
}

export const FORBIDDEN_KEYWORDS: readonly string[] = [
  "new",
  "function",
  "class",
  "this",
  "super",
  "typeof",
  "void",
  "delete",
  "await",
  "async",
  "const",
  "let",
  "var",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "throw",
  "try",
  "catch",
  "finally",
  "yield",
  "in",
  "instanceof",
  "with",
  "debugger",
];

const forbiddenKeywords = new Set<string>(FORBIDDEN_KEYWORDS);

export function isForbiddenKeyword(name: string): boolean {
  return forbiddenKeywords.has(name);
}

/** Math methods explicitly allowlisted by SPEC §3.4. */
export const MATH_METHOD_NAMES: readonly string[] = [
  "round",
  "floor",
  "ceil",
  "abs",
  "min",
  "max",
  "pow",
  "sqrt",
];

const mathMethods = new Set<string>(MATH_METHOD_NAMES);

export function isAllowedMathMethod(name: string): boolean {
  return mathMethods.has(name);
}

export function isValidStateKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    STATE_KEY_PATTERN.test(key) &&
    !isForbiddenPropertyName(key)
  );
}

/** Arrow parameter names that must never shadow expression roots. */
export const RESERVED_ROOT_IDENTIFIERS: readonly string[] = [
  "state",
  "data",
  "answer",
  "props",
  "Math",
  "true",
  "false",
  "null",
  "undefined",
];

const reservedRoots = new Set<string>(RESERVED_ROOT_IDENTIFIERS);

export function isReservedRootIdentifier(name: string): boolean {
  return reservedRoots.has(name);
}
