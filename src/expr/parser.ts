/**
 * Recursive-descent parser for IU-Expr (SPEC §3.4) producing an immutable AST.
 *
 * Parse failures are captured as diagnostics (`E_EXPR_PARSE` / `E_EXPR_BUDGET`)
 * and never thrown into UI code.
 */

import {
  type ArrayNode,
  type BinaryOperator,
  type CallNode,
  type ConditionalNode,
  type ExprAst,
  type ExprNode,
  freezeAst,
  type LiteralValue,
  type LogicalOperator,
  type MemberNode,
  measureAst,
  type ObjectNode,
  type ObjectPropertyNode,
  rememberAstStats,
  type UnaryOperator,
} from "./ast";
import {
  ACTION_CACHE_CAPACITY,
  EXPRESSION_CACHE_CAPACITY,
  LruCache,
} from "./cache";
import { createDiagnostic, type Diagnostic, E_EXPR_BUDGET, E_EXPR_PARSE } from "../protocol/diagnostics";
import { HARD_MAX_SOURCE_LENGTH, type Token, tokenize } from "./lexer";
import {
  isAllowedMathMethod,
  isForbiddenIdentifier,
  isForbiddenKeyword,
  isForbiddenPropertyName,
} from "./security";

export interface ExprBudget {
  /** Maximum AST nodes per expression. Default 128. */
  maxNodes: number;
  /** Maximum AST/evaluation depth. Default 24. */
  maxDepth: number;
  /** Maximum evaluation steps. Default 1000. */
  maxSteps: number;
  /** Maximum source length in UTF-16 units. Default 4096. */
  maxSourceLength: number;
}

export const DEFAULT_EXPR_BUDGET: Readonly<ExprBudget> = Object.freeze({
  maxNodes: 128,
  maxDepth: 24,
  maxSteps: 1000,
  maxSourceLength: 4096,
});

/** Hard parser limits independent of configured budgets (stack safety). */
export const HARD_MAX_AST_NODES = 2048;
export const HARD_MAX_AST_DEPTH = 128;

export interface ExprBudgetOptions {
  maxNodes?: number;
  maxDepth?: number;
  maxSteps?: number;
  maxSourceLength?: number;
}

export function resolveExprBudget(options?: ExprBudgetOptions): ExprBudget {
  const source = options ?? {};
  const normalize = (value: number | undefined, fallback: number, min: number): number => {
    if (value === undefined || typeof value !== "number" || !Number.isFinite(value)) {
      return fallback;
    }
    const rounded = Math.floor(value);
    return rounded >= min ? rounded : min;
  };
  return {
    maxNodes: normalize(source.maxNodes, DEFAULT_EXPR_BUDGET.maxNodes, 1),
    maxDepth: normalize(source.maxDepth, DEFAULT_EXPR_BUDGET.maxDepth, 1),
    maxSteps: normalize(source.maxSteps, DEFAULT_EXPR_BUDGET.maxSteps, 1),
    maxSourceLength: normalize(
      source.maxSourceLength,
      DEFAULT_EXPR_BUDGET.maxSourceLength,
      1,
    ),
  };
}

export interface ExprParseOptions {
  budget?: ExprBudgetOptions;
  key?: string;
  attr?: string;
  /** Set false to bypass the shared LRU cache (default true). */
  useCache?: boolean;
}

export interface ExprParseResult {
  ok: boolean;
  ast?: ExprAst;
  diagnostics: Diagnostic[];
  error?: string;
  nodes: number;
  depth: number;
}

interface InternalParseFailure {
  readonly ok: false;
  readonly code: typeof E_EXPR_PARSE | typeof E_EXPR_BUDGET;
  readonly message: string;
  readonly detail?: unknown;
  readonly nodes: number;
  readonly depth: number;
}

interface InternalParseSuccess {
  readonly ok: true;
  readonly ast: ExprAst;
  readonly nodes: number;
  readonly depth: number;
}

type InternalParseResult = InternalParseFailure | InternalParseSuccess;

class ParserFailure extends Error {
  readonly code: typeof E_EXPR_PARSE | typeof E_EXPR_BUDGET;
  readonly detail?: unknown;

  constructor(code: typeof E_EXPR_PARSE | typeof E_EXPR_BUDGET, message: string, detail?: unknown) {
    super(message);
    this.name = "ParserFailure";
    this.code = code;
    this.detail = detail;
  }
}

class Parser {
  private index = 0;
  private nodes = 0;
  private nesting = 0;
  private maxNesting = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  parse(): ExprAst {
    if (this.peek().type === "eof") {
      this.fail("Empty expression");
    }
    const node = this.parseConditional();
    const token = this.peek();
    if (token.type !== "eof") {
      this.failAt(token, `Unexpected token "${token.value}"`);
    }
    return node;
  }

  get maxObservedNesting(): number {
    return this.maxNesting;
  }

  private peek(): Token {
    return this.tokens[this.index] ?? this.tokens[this.tokens.length - 1];
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "eof") this.index += 1;
    return token;
  }

  private isPunct(value: string): boolean {
    const token = this.peek();
    return token.type === "punctuator" && token.value === value;
  }

  private matchPunct(value: string): boolean {
    if (!this.isPunct(value)) return false;
    this.index += 1;
    return true;
  }

  private expectPunct(value: string): Token {
    const token = this.peek();
    if (token.type !== "punctuator" || token.value !== value) {
      this.failAt(token, `Expected "${value}"`);
    }
    this.index += 1;
    return token;
  }

  private fail(message: string, detail?: unknown): never {
    throw new ParserFailure(E_EXPR_PARSE, message, detail);
  }

  private failAt(token: Token, message: string, detail?: unknown): never {
    throw new ParserFailure(E_EXPR_PARSE, message, {
      position: token.start,
      ...(detail && typeof detail === "object" ? (detail as Record<string, unknown>) : {}),
    });
  }

  private failBudget(message: string, detail?: unknown): never {
    throw new ParserFailure(E_EXPR_BUDGET, message, detail);
  }

  private node<T extends ExprNode>(node: T): T {
    this.nodes += 1;
    if (this.nodes > HARD_MAX_AST_NODES) {
      this.failBudget(`Expression exceeds the hard node limit of ${HARD_MAX_AST_NODES}`, {
        limit: HARD_MAX_AST_NODES,
      });
    }
    return node;
  }

  private enterNested(): void {
    this.nesting += 1;
    if (this.nesting > this.maxNesting) this.maxNesting = this.nesting;
    if (this.nesting > HARD_MAX_AST_DEPTH) {
      this.failBudget(`Expression exceeds the hard depth limit of ${HARD_MAX_AST_DEPTH}`, {
        limit: HARD_MAX_AST_DEPTH,
      });
    }
  }

  private exitNested(): void {
    this.nesting -= 1;
  }

  private parseConditional(): ExprNode {
    const test = this.parseOr();
    if (!this.matchPunct("?")) return test;
    const consequent = this.parseNestedConditional();
    this.expectPunct(":");
    const alternate = this.parseNestedConditional();
    const node: ConditionalNode = {
      kind: "conditional",
      test,
      consequent,
      alternate,
    };
    return this.node(node);
  }

  private parseNestedConditional(): ExprNode {
    this.enterNested();
    try {
      return this.parseConditional();
    } finally {
      this.exitNested();
    }
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.isPunct("||")) {
      this.next();
      const right = this.parseAnd();
      left = this.node({
        kind: "logical",
        operator: "||" as LogicalOperator,
        left,
        right,
      });
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseComparison();
    while (this.isPunct("&&")) {
      this.next();
      const right = this.parseComparison();
      left = this.node({
        kind: "logical",
        operator: "&&" as LogicalOperator,
        left,
        right,
      });
    }
    return left;
  }

  private parseComparison(): ExprNode {
    const left = this.parseAdditive();
    const token = this.peek();
    if (token.type !== "punctuator") return left;
    const operator = token.value;
    if (
      operator !== "==" &&
      operator !== "!=" &&
      operator !== "===" &&
      operator !== "!==" &&
      operator !== "<" &&
      operator !== "<=" &&
      operator !== ">" &&
      operator !== ">="
    ) {
      return left;
    }
    this.next();
    const right = this.parseAdditive();
    return this.node({
      kind: "binary",
      operator: operator as BinaryOperator,
      left,
      right,
    });
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.isPunct("+") || this.isPunct("-")) {
      const operator = this.next().value as BinaryOperator;
      const right = this.parseMultiplicative();
      left = this.node({ kind: "binary", operator, left, right });
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (this.isPunct("*") || this.isPunct("/") || this.isPunct("%")) {
      const operator = this.next().value as BinaryOperator;
      const right = this.parseUnary();
      left = this.node({ kind: "binary", operator, left, right });
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const token = this.peek();
    if (token.type === "punctuator" && (token.value === "!" || token.value === "-")) {
      this.next();
      this.enterNested();
      let argument: ExprNode;
      try {
        argument = this.parseUnary();
      } finally {
        this.exitNested();
      }
      return this.node({
        kind: "unary",
        operator: token.value as UnaryOperator,
        argument,
      });
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprNode {
    let node = this.parsePrimary();
    while (true) {
      if (this.isPunct(".")) {
        this.next();
        const propertyToken = this.peek();
        if (propertyToken.type !== "identifier") {
          this.failAt(propertyToken, "Expected property name after \".\"");
        }
        this.next();
        if (isForbiddenPropertyName(propertyToken.value)) {
          this.failAt(propertyToken, `Forbidden property "${propertyToken.value}"`);
        }
        node = this.node({
          kind: "member",
          object: node,
          property: propertyToken.value,
          computed: false,
          optional: false,
        });
        continue;
      }
      if (this.isPunct("?.")) {
        this.next();
        if (this.matchPunct("[")) {
          const property = this.parseNestedExpression();
          this.expectPunct("]");
          this.validateLiteralComputedProperty(property);
          node = this.node({
            kind: "member",
            object: node,
            property,
            computed: true,
            optional: true,
          });
          continue;
        }
        const propertyToken = this.peek();
        if (propertyToken.type !== "identifier") {
          this.failAt(propertyToken, "Expected property name after \"?.\"");
        }
        this.next();
        if (isForbiddenPropertyName(propertyToken.value)) {
          this.failAt(propertyToken, `Forbidden property "${propertyToken.value}"`);
        }
        node = this.node({
          kind: "member",
          object: node,
          property: propertyToken.value,
          computed: false,
          optional: true,
        });
        continue;
      }
      if (this.isPunct("[")) {
        this.next();
        const property = this.parseNestedExpression();
        this.expectPunct("]");
        this.validateLiteralComputedProperty(property);
        node = this.node({
          kind: "member",
          object: node,
          property,
          computed: true,
          optional: false,
        });
        continue;
      }
      if (this.isPunct("(")) {
        this.next();
        const args = this.parseArgumentList();
        this.validateCallTarget(node);
        const call: CallNode = {
          kind: "call",
          callee: node,
          arguments: args,
        };
        node = this.node(call);
        continue;
      }
      break;
    }
    return node;
  }

  private parseArgumentList(): ExprNode[] {
    const args: ExprNode[] = [];
    if (this.matchPunct(")")) return args;
    while (true) {
      args.push(this.parseNestedExpression());
      if (this.matchPunct(")")) break;
      this.expectPunct(",");
      if (this.isPunct(")")) {
        this.fail("Trailing comma is not allowed in argument list");
      }
    }
    return args;
  }

  private parseNestedExpression(): ExprNode {
    this.enterNested();
    try {
      return this.parseConditional();
    } finally {
      this.exitNested();
    }
  }

  private validateLiteralComputedProperty(property: ExprNode): void {
    if (property.kind === "literal" && typeof property.value === "string") {
      if (isForbiddenPropertyName(property.value)) {
        this.fail(`Forbidden property "${property.value}"`);
      }
    }
  }

  private validateCallTarget(callee: ExprNode): void {
    if (callee.kind === "identifier") {
      if (isForbiddenIdentifier(callee.name)) {
        this.fail(`Forbidden function "${callee.name}"`);
      }
      if (isForbiddenKeyword(callee.name)) {
        this.fail(`Forbidden keyword "${callee.name}"`);
      }
      return;
    }
    if (
      callee.kind === "member" &&
      !callee.computed &&
      !callee.optional &&
      typeof callee.property === "string" &&
      callee.object.kind === "identifier" &&
      callee.object.name === "Math"
    ) {
      if (!isAllowedMathMethod(callee.property)) {
        this.fail(`Forbidden Math method "Math.${callee.property}"`);
      }
      return;
    }
    this.fail("Unsupported call target; only allowlisted functions may be called");
  }

  private parsePrimary(): ExprNode {
    const token = this.peek();
    if (token.type === "number") {
      this.next();
      const value = Number(token.value);
      if (!Number.isFinite(value)) {
        this.failAt(token, `Number literal "${token.value}" is out of range`);
      }
      return this.node({ kind: "literal", value });
    }
    if (token.type === "string") {
      this.next();
      return this.node({ kind: "literal", value: token.value });
    }
    if (token.type === "identifier") {
      this.next();
      const name = token.value;
      if (name === "true" || name === "false" || name === "null") {
        const value: LiteralValue =
          name === "true" ? true : name === "false" ? false : null;
        return this.node({ kind: "literal", value });
      }
      if (isForbiddenKeyword(name)) {
        this.failAt(token, `Forbidden keyword "${name}"`);
      }
      if (isForbiddenIdentifier(name)) {
        this.failAt(token, `Forbidden identifier "${name}"`);
      }
      return this.node({ kind: "identifier", name });
    }
    if (token.type === "punctuator") {
      if (token.value === "(") {
        this.next();
        const inner = this.parseNestedExpression();
        this.expectPunct(")");
        return inner;
      }
      if (token.value === "[") {
        this.next();
        const elements: ExprNode[] = [];
        if (!this.matchPunct("]")) {
          while (true) {
            elements.push(this.parseNestedExpression());
            if (this.matchPunct("]")) break;
            this.expectPunct(",");
            if (this.isPunct("]")) {
              this.fail("Trailing comma is not allowed in array literal");
            }
          }
        }
        const node: ArrayNode = { kind: "array", elements };
        return this.node(node);
      }
      if (token.value === "{") {
        this.next();
        const properties: ObjectPropertyNode[] = [];
        if (!this.matchPunct("}")) {
          while (true) {
            const keyToken = this.peek();
            let key: string;
            if (keyToken.type === "identifier" || keyToken.type === "string") {
              this.next();
              key = keyToken.value;
            } else {
              this.failAt(keyToken, "Expected object property name");
            }
            if (isForbiddenPropertyName(key)) {
              this.failAt(keyToken, `Forbidden property "${key}"`);
            }
            this.expectPunct(":");
            const value = this.parseNestedExpression();
            properties.push({ key, value });
            if (this.matchPunct("}")) break;
            this.expectPunct(",");
            if (this.isPunct("}")) {
              this.fail("Trailing comma is not allowed in object literal");
            }
          }
        }
        const node: ObjectNode = { kind: "object", properties };
        return this.node(node);
      }
      if (token.value === "/" || token.value === "...") {
        this.failAt(token, `Unexpected token "${token.value}"`);
      }
    }
    if (token.type === "eof") {
      this.failAt(token, "Unexpected end of expression");
    }
    this.failAt(token, `Unexpected token "${token.value}"`);
  }
}

function parseSourceUncached(source: string): InternalParseResult {
  if (typeof source !== "string") {
    return {
      ok: false,
      code: E_EXPR_PARSE,
      message: "Expression source must be a string",
      nodes: 0,
      depth: 0,
    };
  }
  if (source.length > HARD_MAX_SOURCE_LENGTH) {
    return {
      ok: false,
      code: E_EXPR_BUDGET,
      message: `Expression source exceeds the hard limit of ${HARD_MAX_SOURCE_LENGTH} characters`,
      detail: { length: source.length, limit: HARD_MAX_SOURCE_LENGTH },
      nodes: 0,
      depth: 0,
    };
  }

  const lexed = tokenize(source);
  if (!lexed.ok) {
    const error = lexed.error ?? { message: "Lexer error", position: 0 };
    return {
      ok: false,
      code: E_EXPR_PARSE,
      message: `${error.message} at position ${error.position}`,
      detail: { position: error.position },
      nodes: 0,
      depth: 0,
    };
  }

  const parser = new Parser(lexed.tokens);
  try {
    const rawAst = parser.parse();
    const stats = measureAst(rawAst);
    const depth = Math.max(stats.depth, parser.maxObservedNesting);
    if (stats.nodes > HARD_MAX_AST_NODES) {
      return {
        ok: false,
        code: E_EXPR_BUDGET,
        message: `Expression exceeds the hard node limit of ${HARD_MAX_AST_NODES}`,
        detail: { limit: HARD_MAX_AST_NODES, nodes: stats.nodes },
        nodes: stats.nodes,
        depth,
      };
    }
    if (depth > HARD_MAX_AST_DEPTH) {
      return {
        ok: false,
        code: E_EXPR_BUDGET,
        message: `Expression exceeds the hard depth limit of ${HARD_MAX_AST_DEPTH}`,
        detail: { limit: HARD_MAX_AST_DEPTH, depth },
        nodes: stats.nodes,
        depth,
      };
    }
    const ast = freezeAst(rawAst);
    rememberAstStats(ast, { nodes: stats.nodes, depth });
    return { ok: true, ast, nodes: stats.nodes, depth };
  } catch (error) {
    if (error instanceof ParserFailure) {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        detail: error.detail,
        nodes: parser.maxObservedNesting,
        depth: parser.maxObservedNesting,
      };
    }
    const message = error instanceof Error ? error.message : "Expression parse failed";
    return { ok: false, code: E_EXPR_PARSE, message, nodes: 0, depth: 0 };
  }
}

const expressionCache = new LruCache<string, InternalParseResult>(EXPRESSION_CACHE_CAPACITY);

/** Shared LRU cache stats for tests/debugging. */
export function expressionCacheSize(): number {
  return expressionCache.size;
}

export function clearExpressionCache(): void {
  expressionCache.clear();
}

function getInternalParse(source: string, useCache: boolean): InternalParseResult {
  if (!useCache) return parseSourceUncached(source);
  const cached = expressionCache.get(source);
  if (cached !== undefined) return cached;
  const parsed = parseSourceUncached(source);
  // Do not cache oversized inputs; they are rejected before parsing anyway.
  if (source.length <= HARD_MAX_SOURCE_LENGTH) {
    expressionCache.set(source, parsed);
  }
  return parsed;
}

function makeParseDiagnostic(
  result: InternalParseResult,
  options: ExprParseOptions,
): Diagnostic | undefined {
  if (result.ok) return undefined;
  return createDiagnostic(result.code, result.message, {
    key: options.key,
    attr: options.attr,
    detail: result.detail,
  });
}

/**
 * Compile an IU-Expr source string into an immutable AST. Uses the shared
 * 512-entry LRU cache by default. Never throws.
 */
export function parseExpression(
  source: string,
  options: ExprParseOptions = {},
): ExprParseResult {
  const budget = resolveExprBudget(options.budget);
  if (typeof source !== "string") {
    const diagnostic = createDiagnostic(E_EXPR_PARSE, "Expression source must be a string", {
      key: options.key,
      attr: options.attr,
    });
    return { ok: false, diagnostics: [diagnostic], error: diagnostic.message, nodes: 0, depth: 0 };
  }
  if (source.length > budget.maxSourceLength) {
    const diagnostic = createDiagnostic(
      E_EXPR_BUDGET,
      `Expression source length ${source.length} exceeds budget ${budget.maxSourceLength}`,
      {
        key: options.key,
        attr: options.attr,
        detail: { length: source.length, limit: budget.maxSourceLength },
      },
    );
    return { ok: false, diagnostics: [diagnostic], error: diagnostic.message, nodes: 0, depth: 0 };
  }

  const internal = getInternalParse(source, options.useCache !== false);
  if (!internal.ok) {
    const diagnostic = makeParseDiagnostic(internal, options) as Diagnostic;
    return {
      ok: false,
      diagnostics: [diagnostic],
      error: internal.message,
      nodes: internal.nodes,
      depth: internal.depth,
    };
  }

  if (internal.nodes > budget.maxNodes) {
    const message = `Expression has ${internal.nodes} AST nodes, exceeding budget ${budget.maxNodes}`;
    const diagnostic = createDiagnostic(E_EXPR_BUDGET, message, {
      key: options.key,
      attr: options.attr,
      detail: { nodes: internal.nodes, limit: budget.maxNodes },
    });
    return {
      ok: false,
      diagnostics: [diagnostic],
      error: message,
      nodes: internal.nodes,
      depth: internal.depth,
    };
  }
  if (internal.depth > budget.maxDepth) {
    const message = `Expression depth ${internal.depth} exceeds budget ${budget.maxDepth}`;
    const diagnostic = createDiagnostic(E_EXPR_BUDGET, message, {
      key: options.key,
      attr: options.attr,
      detail: { depth: internal.depth, limit: budget.maxDepth },
    });
    return {
      ok: false,
      diagnostics: [diagnostic],
      error: message,
      nodes: internal.nodes,
      depth: internal.depth,
    };
  }

  return {
    ok: true,
    ast: internal.ast,
    diagnostics: [],
    nodes: internal.nodes,
    depth: internal.depth,
  };
}

/** Alias used by callers that think in terms of compiling expressions. */
export const compileExpression = parseExpression;

/** Convenience: return the cached compiled AST or undefined on failure. */
export function getCompiledExpression(
  source: string,
  options: ExprParseOptions = {},
): ExprAst | undefined {
  const result = parseExpression(source, options);
  return result.ok ? result.ast : undefined;
}

// Action cache lives alongside the expression cache so both share one LRU
// implementation; the action parser registers its own store here.
export { ACTION_CACHE_CAPACITY, EXPRESSION_CACHE_CAPACITY, LruCache };
