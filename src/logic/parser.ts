/**
 * Parser for IU-Logic blocks (SPEC §3.5.1).
 *
 * Grammar (bounded JS-like subset):
 *   module       := functionDecl*
 *   functionDecl := 'function' IDENT '(' params? ')' block
 *   statement    := const/let decl | local assign | state.x = expr
 *                 | if/else | for | while | return | break | continue
 *                 | action statement | expression statement
 *
 * Expressions reuse the IU-Expr parser (AST only) and are validated against
 * the logic subset (no action calls in expressions, no data/answer/props
 * roots, state reads only as state.<key>). Parse failures become diagnostics
 * (`E_LOGIC_PARSE` / `E_LOGIC_BUDGET`) and never throw.
 */

import {
  type ActionNode,
  parseAction,
} from "../expr/action";
import { type ExprAst, deepFreeze, getAstStats } from "../expr/ast";
import { parseExpression } from "../expr/parser";
import {
  isForbiddenIdentifier,
  isForbiddenKeyword,
  isForbiddenPropertyName,
  isReservedRootIdentifier,
  isValidStateKey,
} from "../expr/security";
import {
  createDiagnostic,
  type Diagnostic,
  E_LOGIC_BUDGET,
  E_LOGIC_PARSE,
  E_EXPR_BUDGET,
} from "../protocol/diagnostics";
import {
  type LogicActionNode,
  type LogicAssignmentOperator,
  type LogicBlock,
  type LogicDeclStatement,
  type LogicForStatement,
  type LogicFunctionDecl,
  type LogicIfStatement,
  type LogicModule,
  type LogicStatement,
  isLogicActionName,
  isLogicActionStatementName,
  isLogicCanvasCommandName,
} from "./ast";
import { type LogicBudgetOptions, resolveLogicBudget, utf8ByteLength } from "./budget";
import {
  type LogicToken,
  maskLogicComments,
  tokenizeLogic,
} from "./tokenizer";

export interface LogicCompileOptions extends LogicBudgetOptions {
  /** Optional node key for diagnostics. */
  key?: string;
  /** Optional attribute name for diagnostics. */
  attr?: string;
}

export interface LogicCompileResult {
  ok: boolean;
  module?: LogicModule;
  diagnostics: Diagnostic[];
  error?: string;
}

class LogicParseError extends Error {
  readonly code: typeof E_LOGIC_PARSE | typeof E_LOGIC_BUDGET;
  readonly detail?: unknown;

  constructor(
    code: typeof E_LOGIC_PARSE | typeof E_LOGIC_BUDGET,
    message: string,
    detail?: unknown,
  ) {
    super(message);
    this.name = "LogicParseError";
    this.code = code;
    this.detail = detail;
  }
}

interface ParsedExpression {
  readonly ast: ExprAst;
  readonly nodes: number;
}

const FORBIDDEN_BINDING_KEYWORDS = new Set<string>([
  "state",
  "data",
  "answer",
  "props",
  "Math",
  "true",
  "false",
  "null",
  "undefined",
]);

function validateBindingName(name: string, role: string): void {
  if (isForbiddenKeyword(name) || isForbiddenIdentifier(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Forbidden ${role} name "${name}"`,
      { name },
    );
  }
  if (FORBIDDEN_BINDING_KEYWORDS.has(name) || isReservedRootIdentifier(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Reserved ${role} name "${name}"`,
      { name },
    );
  }
  if (isLogicActionName(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Action name "${name}" cannot be used as a ${role}`,
      { name },
    );
  }
}

function validateFunctionName(name: string): void {
  if (isForbiddenKeyword(name) || isForbiddenIdentifier(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Forbidden function name "${name}"`,
      { name },
    );
  }
  if (FORBIDDEN_BINDING_KEYWORDS.has(name) || isReservedRootIdentifier(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Reserved function name "${name}"`,
      { name },
    );
  }
  if (isLogicActionName(name)) {
    throw new LogicParseError(
      E_LOGIC_PARSE,
      `Function name "${name}" conflicts with a built-in action`,
      { name },
    );
  }
}

function validateExpressionAst(node: ExprAst): void {
  switch (node.kind) {
    case "literal":
      return;
    case "identifier": {
      const name = node.name;
      if (name === "state") {
        throw new LogicParseError(
          E_LOGIC_PARSE,
          "state must be read as state.<key>",
        );
      }
      if (name === "data" || name === "answer" || name === "props") {
        throw new LogicParseError(
          E_LOGIC_PARSE,
          `Identifier "${name}" is not available in logic blocks`,
        );
      }
      if (name === "Math") {
        throw new LogicParseError(
          E_LOGIC_PARSE,
          "Math methods must be called directly",
        );
      }
      if (isForbiddenIdentifier(name) || isForbiddenKeyword(name)) {
        throw new LogicParseError(
          E_LOGIC_PARSE,
          `Forbidden identifier "${name}"`,
        );
      }
      return;
    }
    case "array":
      for (const element of node.elements) validateExpressionAst(element);
      return;
    case "object":
      for (const prop of node.properties) {
        if (isForbiddenPropertyName(prop.key)) {
          throw new LogicParseError(
            E_LOGIC_PARSE,
            `Forbidden property "${prop.key}"`,
          );
        }
        validateExpressionAst(prop.value);
      }
      return;
    case "unary":
      validateExpressionAst(node.argument);
      return;
    case "binary":
    case "logical":
      validateExpressionAst(node.left);
      validateExpressionAst(node.right);
      return;
    case "conditional":
      validateExpressionAst(node.test);
      validateExpressionAst(node.consequent);
      validateExpressionAst(node.alternate);
      return;
    case "member": {
      const object = node.object;
      if (object.kind === "identifier" && object.name === "state") {
        if (!node.computed && typeof node.property === "string") {
          if (!isValidStateKey(node.property)) {
            throw new LogicParseError(
              E_LOGIC_PARSE,
              `Invalid state key "${node.property}"`,
            );
          }
          return;
        }
        if (node.computed && typeof node.property !== "string") {
          if (
            node.property.kind === "literal" &&
            typeof node.property.value === "string" &&
            isValidStateKey(node.property.value)
          ) {
            return;
          }
        }
        throw new LogicParseError(
          E_LOGIC_PARSE,
          "state reads must use a literal state.<key> or state['<key>']",
        );
      }
      validateExpressionAst(object);
      if (node.computed && typeof node.property !== "string") {
        validateExpressionAst(node.property);
      }
      return;
    }
    case "call": {
      const callee = node.callee;
      if (callee.kind === "identifier") {
        const name = callee.name;
        if (isLogicActionName(name) || name === "seq") {
          throw new LogicParseError(
            E_LOGIC_PARSE,
            `Action "${name}" can only be used as a statement`,
          );
        }
        if (
          name === "state" ||
          name === "data" ||
          name === "answer" ||
          name === "props" ||
          name === "Math"
        ) {
          throw new LogicParseError(
            E_LOGIC_PARSE,
            `"${name}" cannot be called`,
          );
        }
        if (isForbiddenIdentifier(name) || isForbiddenKeyword(name)) {
          throw new LogicParseError(
            E_LOGIC_PARSE,
            `Forbidden function "${name}"`,
          );
        }
      } else if (callee.kind === "member") {
        validateExpressionAst(callee);
      } else {
        throw new LogicParseError(
          E_LOGIC_PARSE,
          "Unsupported call target in logic expression",
        );
      }
      for (const arg of node.arguments) validateExpressionAst(arg);
      return;
    }
  }
}

function countActionExpressionNodes(action: ActionNode): number {
  let nodes = 0;
  switch (action.kind) {
    case "set":
      nodes += getAstStats(action.value).nodes;
      break;
    case "toggle":
    case "reset":
      break;
    case "inc":
      if (action.amount !== undefined) nodes += getAstStats(action.amount).nodes;
      break;
    case "call":
      if (action.args !== undefined) nodes += getAstStats(action.args).nodes;
      break;
    case "emit":
      if (action.payload !== undefined) nodes += getAstStats(action.payload).nodes;
      break;
    case "seq":
      for (const child of action.actions) nodes += countActionExpressionNodes(child);
      break;
    case "function":
      for (const arg of action.args) nodes += getAstStats(arg).nodes;
      break;
  }
  return nodes;
}

function validateActionExpressions(action: ActionNode): void {
  switch (action.kind) {
    case "set":
      validateExpressionAst(action.value);
      break;
    case "toggle":
    case "reset":
      break;
    case "inc":
      if (action.amount !== undefined) validateExpressionAst(action.amount);
      break;
    case "call":
      if (action.args !== undefined) validateExpressionAst(action.args);
      break;
    case "emit":
      if (action.payload !== undefined) validateExpressionAst(action.payload);
      break;
    case "seq":
      for (const child of action.actions) validateActionExpressions(child);
      break;
    case "function":
      for (const arg of action.args) validateExpressionAst(arg);
      break;
  }
}

class LogicParser {
  private index = 0;
  private nesting = 0;
  private loopDepth = 0;
  private functionNodes = 0;
  private readonly maskedSource: string;
  private readonly tokens: readonly LogicToken[];
  private readonly budget: ReturnType<typeof resolveLogicBudget>;
  private readonly exprParseBudget: {
    maxNodes: number;
    maxDepth: number;
    maxSteps: number;
    maxSourceLength: number;
  };

  constructor(source: string, tokens: readonly LogicToken[], budget: ReturnType<typeof resolveLogicBudget>) {
    this.maskedSource = maskLogicComments(source);
    this.tokens = tokens;
    this.budget = budget;
    this.exprParseBudget = {
      maxNodes: Math.min(2048, budget.maxLogicFuncNodes),
      maxDepth: 128,
      maxSteps: budget.maxLogicSteps,
      maxSourceLength: Math.max(1, budget.maxLogicBlockBytes),
    };
  }

  parseModule(): LogicFunctionDecl[] {
    const functions: LogicFunctionDecl[] = [];
    while (!this.isEof()) {
      const token = this.peek();
      if (token.type !== "identifier" || token.value !== "function") {
        throw this.failAt(
          token,
          "Only function declarations are allowed at top level",
        );
      }
      functions.push(this.parseFunction());
    }
    return functions;
  }

  private peek(offset = 0): LogicToken {
    return (
      this.tokens[this.index + offset] ??
      this.tokens[this.tokens.length - 1]
    );
  }

  private next(): LogicToken {
    const token = this.peek();
    if (token.type !== "eof") this.index += 1;
    return token;
  }

  private isEof(): boolean {
    return this.peek().type === "eof";
  }

  private isPunct(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "punctuator" && token.value === value;
  }

  private isIdent(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "identifier" && token.value === value;
  }

  private matchPunct(value: string): boolean {
    if (!this.isPunct(value)) return false;
    this.index += 1;
    return true;
  }

  private expectPunct(value: string): LogicToken {
    const token = this.peek();
    if (token.type !== "punctuator" || token.value !== value) {
      throw this.failAt(token, `Expected "${value}"`);
    }
    this.index += 1;
    return token;
  }

  private expectIdentifier(role: string): LogicToken {
    const token = this.peek();
    if (token.type !== "identifier") {
      throw this.failAt(token, `Expected ${role} name`);
    }
    this.index += 1;
    return token;
  }

  private failAt(token: LogicToken, message: string, detail?: unknown): LogicParseError {
    return new LogicParseError(E_LOGIC_PARSE, `${message} at position ${token.start}`, {
      position: token.start,
      ...(detail !== null && typeof detail === "object"
        ? (detail as Record<string, unknown>)
        : {}),
    });
  }

  private failBudget(message: string, detail?: unknown): LogicParseError {
    return new LogicParseError(E_LOGIC_BUDGET, message, detail);
  }

  private addNodes(count: number): void {
    this.functionNodes += count;
    if (this.functionNodes > this.budget.maxLogicFuncNodes) {
      throw this.failBudget(
        `Logic function exceeds ${this.budget.maxLogicFuncNodes} AST nodes`,
        {
          limit: this.budget.maxLogicFuncNodes,
          nodes: this.functionNodes,
        },
      );
    }
  }

  private enterNesting(): void {
    this.nesting += 1;
    if (this.nesting > 128) {
      throw this.failBudget("Logic block nesting exceeds the hard depth limit of 128", {
        limit: 128,
      });
    }
  }

  private exitNesting(): void {
    this.nesting -= 1;
  }

  private parseFunction(): LogicFunctionDecl {
    this.expectIdentifier("function");
    const nameToken = this.expectIdentifier("function");
    const name = nameToken.value;
    validateFunctionName(name);
    this.expectPunct("(");
    const params: string[] = [];
    if (!this.matchPunct(")")) {
      while (true) {
        const paramToken = this.expectIdentifier("parameter");
        validateBindingName(paramToken.value, "parameter");
        if (params.indexOf(paramToken.value) >= 0) {
          throw this.failAt(
            paramToken,
            `Duplicate parameter "${paramToken.value}"`,
          );
        }
        params.push(paramToken.value);
        if (this.matchPunct(")")) break;
        this.expectPunct(",");
        if (this.isPunct(")")) {
          throw this.failAt(this.peek(), "Trailing comma in parameter list");
        }
      }
    }
    this.functionNodes = 0;
    const previousLoopDepth = this.loopDepth;
    this.loopDepth = 0;
    try {
      const body = this.parseBlock();
      return {
        kind: "function",
        name,
        params,
        body,
        nodes: this.functionNodes,
      };
    } finally {
      this.loopDepth = previousLoopDepth;
    }
  }

  private parseBlock(): LogicBlock {
    this.enterNesting();
    try {
      this.expectPunct("{");
      const statements: LogicStatement[] = [];
      while (!this.isPunct("}")) {
        if (this.isEof()) {
          throw this.failAt(this.peek(), "Unexpected end of logic block");
        }
        statements.push(this.parseStatement());
      }
      this.expectPunct("}");
      return { kind: "block", statements };
    } finally {
      this.exitNesting();
    }
  }

  private parseStatement(): LogicStatement {
    const token = this.peek();

    if (token.type === "identifier") {
      const value = token.value;
      if (value === "function") {
        throw this.failAt(
          token,
          "Nested function declarations are forbidden",
        );
      }
      if (value === "const" || value === "let") {
        return this.parseDeclaration();
      }
      if (value === "if") {
        return this.parseIf();
      }
      if (value === "for") {
        return this.parseFor();
      }
      if (value === "while") {
        return this.parseWhile();
      }
      if (value === "return") {
        return this.parseReturn();
      }
      if (value === "break" || value === "continue") {
        return this.parseBreakOrContinue(value);
      }
      if (isLogicActionStatementName(value)) {
        if (value === "seq") {
          throw this.failAt(token, "seq() is not supported in logic blocks");
        }
        return this.parseActionStatement();
      }
      if (isForbiddenKeyword(value) || isForbiddenIdentifier(value)) {
        throw this.failAt(token, `Forbidden keyword "${value}"`);
      }
      if (
        value === "state" &&
        this.isPunct(".", 1) &&
        this.peek(2).type === "identifier" &&
        this.isPunct("=", 3)
      ) {
        return this.parseStateAssignment();
      }
      if (this.isPunct("=", 1) || this.isPunct("+=", 1) || this.isPunct("-=", 1)) {
        return this.parseAssignment();
      }
    }

    return this.parseExpressionStatement();
  }

  private parseDeclaration(): LogicDeclStatement {
    const keyword = this.next();
    const declKind = keyword.value === "const" ? "const" : "let";
    const nameToken = this.expectIdentifier("variable");
    validateBindingName(nameToken.value, "variable");
    this.expectPunct("=");
    const expr = this.takeExpression([";"]);
    this.expectPunct(";");
    this.addNodes(1 + expr.nodes);
    return {
      kind: "decl",
      declKind,
      name: nameToken.value,
      value: expr.ast,
    };
  }

  private parseAssignment(): LogicStatement {
    const nameToken = this.expectIdentifier("variable");
    validateBindingName(nameToken.value, "variable");
    const operatorToken = this.peek();
    if (
      operatorToken.type !== "punctuator" ||
      (operatorToken.value !== "=" &&
        operatorToken.value !== "+=" &&
        operatorToken.value !== "-=")
    ) {
      throw this.failAt(operatorToken, "Expected assignment operator");
    }
    this.next();
    const expr = this.takeExpression([";"]);
    this.expectPunct(";");
    this.addNodes(1 + expr.nodes);
    return {
      kind: "assign",
      name: nameToken.value,
      operator: operatorToken.value as LogicAssignmentOperator,
      value: expr.ast,
    };
  }

  private parseStateAssignment(): LogicStatement {
    this.expectIdentifier("state");
    this.expectPunct(".");
    const keyToken = this.expectIdentifier("state key");
    if (!isValidStateKey(keyToken.value)) {
      throw this.failAt(
        keyToken,
        `Invalid state key "${keyToken.value}"`,
      );
    }
    this.expectPunct("=");
    const expr = this.takeExpression([";"]);
    this.expectPunct(";");
    this.addNodes(1 + expr.nodes);
    return {
      kind: "stateAssign",
      key: keyToken.value,
      value: expr.ast,
    };
  }

  private parseIf(): LogicIfStatement {
    this.expectIdentifier("if");
    this.expectPunct("(");
    const test = this.takeExpression([")"]);
    this.expectPunct(")");
    this.addNodes(1 + test.nodes);
    const consequent = this.parseBlock();
    let alternate: LogicBlock | LogicIfStatement | undefined;
    if (this.isIdent("else")) {
      this.next();
      if (this.isIdent("if")) {
        alternate = this.parseIf();
      } else {
        alternate = this.parseBlock();
      }
    }
    return {
      kind: "if",
      test: test.ast,
      consequent,
      ...(alternate !== undefined ? { alternate } : {}),
    };
  }

  private parseFor(): LogicForStatement {
    this.expectIdentifier("for");
    this.expectPunct("(");
    if (!this.isIdent("const") && !this.isIdent("let")) {
      throw this.failAt(this.peek(), "for loop requires a const/let initializer");
    }
    this.next();
    const initName = this.expectIdentifier("loop variable");
    validateBindingName(initName.value, "loop variable");
    this.expectPunct("=");
    const initValue = this.takeExpression([";"]);
    this.expectPunct(";");
    const test = this.takeExpression([";"]);
    this.expectPunct(";");
    const updateName = this.expectIdentifier("loop variable");
    validateBindingName(updateName.value, "loop variable");
    const updateOpToken = this.peek();
    if (
      updateOpToken.type !== "punctuator" ||
      (updateOpToken.value !== "=" &&
        updateOpToken.value !== "+=" &&
        updateOpToken.value !== "-=")
    ) {
      throw this.failAt(updateOpToken, "Expected assignment operator in for update");
    }
    this.next();
    const updateValue = this.takeExpression([")"]);
    this.expectPunct(")");
    this.addNodes(1 + initValue.nodes + test.nodes + updateValue.nodes);
    this.loopDepth += 1;
    let body: LogicBlock;
    try {
      body = this.parseBlock();
    } finally {
      this.loopDepth -= 1;
    }
    return {
      kind: "for",
      init: { name: initName.value, value: initValue.ast },
      test: test.ast,
      update: {
        name: updateName.value,
        operator: updateOpToken.value as LogicAssignmentOperator,
        value: updateValue.ast,
      },
      body,
    };
  }

  private parseWhile(): LogicStatement {
    this.expectIdentifier("while");
    this.expectPunct("(");
    const test = this.takeExpression([")"]);
    this.expectPunct(")");
    this.addNodes(1 + test.nodes);
    this.loopDepth += 1;
    let body: LogicBlock;
    try {
      body = this.parseBlock();
    } finally {
      this.loopDepth -= 1;
    }
    return { kind: "while", test: test.ast, body };
  }

  private parseReturn(): LogicStatement {
    this.expectIdentifier("return");
    if (this.isPunct(";")) {
      this.next();
      this.addNodes(1);
      return { kind: "return" };
    }
    const expr = this.takeExpression([";"]);
    this.expectPunct(";");
    this.addNodes(1 + expr.nodes);
    return { kind: "return", value: expr.ast };
  }

  private parseBreakOrContinue(kind: "break" | "continue"): LogicStatement {
    this.expectIdentifier(kind);
    this.expectPunct(";");
    if (this.loopDepth <= 0) {
      throw this.failAt(this.peek(), `"${kind}" is only allowed inside a loop`);
    }
    this.addNodes(1);
    return { kind };
  }

  private parseActionStatement(): LogicStatement {
    const startToken = this.peek();
    let depth = 0;
    let i = this.index;
    let stopIndex = -1;
    while (i < this.tokens.length) {
      const token = this.tokens[i];
      if (token.type === "eof") break;
      if (token.type === "punctuator") {
        if (token.value === "(" || token.value === "[" || token.value === "{") {
          depth += 1;
        } else if (
          token.value === ")" ||
          token.value === "]" ||
          token.value === "}"
        ) {
          if (depth === 0) {
            throw this.failAt(token, "Unexpected closing delimiter in action");
          }
          depth -= 1;
        } else if (token.value === ";" && depth === 0) {
          stopIndex = i;
          break;
        }
      }
      i += 1;
    }
    if (stopIndex < 0) {
      throw this.failAt(this.peek(), "Expected \";\" after action statement");
    }
    const stopToken = this.tokens[stopIndex];
    const slice = this.maskedSource.slice(startToken.start, stopToken.start).trim();
    if (slice.length === 0) {
      throw this.failAt(startToken, "Expected action statement");
    }
    const parsed = parseAction(slice, {
      key: undefined,
      attr: undefined,
      useCache: true,
    });
    if (!parsed.ok || parsed.plan === undefined) {
      const first = parsed.diagnostics[0];
      throw this.failAt(
        startToken,
        `Invalid action statement: ${first?.message ?? parsed.error ?? "parse error"}`,
        first?.detail !== undefined ? { detail: first.detail } : undefined,
      );
    }
    const action = parsed.plan.ast;
    if (
      action.kind !== "set" &&
      action.kind !== "toggle" &&
      action.kind !== "inc" &&
      action.kind !== "reset" &&
      action.kind !== "call" &&
      action.kind !== "emit"
    ) {
      throw this.failAt(
        startToken,
        `Action "${action.kind}" is not supported as a logic statement`,
      );
    }
    validateActionExpressions(action);
    this.index = stopIndex;
    this.expectPunct(";");
    this.addNodes(1 + countActionExpressionNodes(action));
    return {
      kind: "action",
      action: action as LogicActionNode,
    };
  }

  private parseExpressionStatement(): LogicStatement {
    const expr = this.takeExpression([";"]);
    this.expectPunct(";");
    this.addNodes(1 + expr.nodes);
    return { kind: "expr", expression: expr.ast };
  }

  /**
   * Extract the source slice from the current token up to (but not including)
   * a top-level stop punctuator, parse it with IU-Expr, validate the logic
   * subset, and leave the cursor at the stop token.
   */
  private takeExpression(stopValues: readonly string[]): ParsedExpression {
    const startToken = this.peek();
    if (startToken.type === "eof") {
      throw this.failAt(startToken, "Expected expression");
    }
    let depth = 0;
    let i = this.index;
    let stopIndex = -1;
    while (i < this.tokens.length) {
      const token = this.tokens[i];
      if (token.type === "eof") break;
      if (token.type === "punctuator") {
        if (token.value === "(" || token.value === "[" || token.value === "{") {
          depth += 1;
        } else if (
          token.value === ")" ||
          token.value === "]" ||
          token.value === "}"
        ) {
          if (depth === 0) {
            if (stopValues.indexOf(token.value) >= 0) {
              stopIndex = i;
              break;
            }
            throw this.failAt(token, `Unexpected token "${token.value}"`);
          }
          depth -= 1;
        } else if (depth === 0 && stopValues.indexOf(token.value) >= 0) {
          stopIndex = i;
          break;
        }
      }
      i += 1;
    }
    if (stopIndex < 0) {
      throw this.failAt(
        this.peek(),
        `Expected "${stopValues.join("\" or \"")}" after expression`,
      );
    }
    const stopToken = this.tokens[stopIndex];
    if (stopIndex === this.index) {
      throw this.failAt(stopToken, "Expected expression");
    }
    const slice = this.maskedSource.slice(startToken.start, stopToken.start).trim();
    if (slice.length === 0) {
      throw this.failAt(startToken, "Expected expression");
    }
    const parsed = parseExpression(slice, {
      budget: this.exprParseBudget,
      useCache: true,
    });
    if (!parsed.ok || parsed.ast === undefined) {
      const first = parsed.diagnostics[0];
      const message = first?.message ?? parsed.error ?? "Expression parse failed";
      if (first?.code === E_EXPR_BUDGET) {
        throw new LogicParseError(E_LOGIC_BUDGET, message, first.detail);
      }
      throw this.failAt(
        startToken,
        `Invalid expression: ${message}`,
        first?.detail !== undefined ? { detail: first.detail } : undefined,
      );
    }
    validateExpressionAst(parsed.ast);
    this.index = stopIndex;
    return { ast: parsed.ast, nodes: parsed.nodes };
  }
}

/** Compile one logic module source into an immutable module AST. Never throws. */
export function compileModule(
  source: string,
  options: LogicCompileOptions = {},
): LogicCompileResult {
  const budget = resolveLogicBudget(options);
  const key = options.key;
  const attr = options.attr;
  if (typeof source !== "string") {
    const message = "Logic source must be a string";
    return {
      ok: false,
      diagnostics: [createDiagnostic(E_LOGIC_PARSE, message, { key, attr })],
      error: message,
    };
  }
  const bytes = utf8ByteLength(source);
  if (bytes > budget.maxLogicBlockBytes) {
    const message = `Logic block is ${bytes} bytes, exceeding budget ${budget.maxLogicBlockBytes}`;
    return {
      ok: false,
      diagnostics: [
        createDiagnostic(E_LOGIC_BUDGET, message, {
          key,
          attr,
          detail: { bytes, limit: budget.maxLogicBlockBytes },
        }),
      ],
      error: message,
    };
  }
  const lexed = tokenizeLogic(source);
  if (!lexed.ok) {
    const error = lexed.error ?? { message: "Lexer error", position: 0 };
    const message = `${error.message} at position ${error.position}`;
    return {
      ok: false,
      diagnostics: [
        createDiagnostic(E_LOGIC_PARSE, message, {
          key,
          attr,
          detail: { position: error.position },
        }),
      ],
      error: message,
    };
  }
  try {
    const parser = new LogicParser(source, lexed.tokens, budget);
    const functions = parser.parseModule();
    const uniqueNames = new Set<string>();
    let totalNodes = 0;
    for (const fn of functions) {
      uniqueNames.add(fn.name);
      totalNodes += fn.nodes;
    }
    if (uniqueNames.size > budget.maxLogicFuncs) {
      const message = `Logic module has ${uniqueNames.size} functions, exceeding budget ${budget.maxLogicFuncs}`;
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(E_LOGIC_BUDGET, message, {
            key,
            attr,
            detail: { functions: uniqueNames.size, limit: budget.maxLogicFuncs },
          }),
        ],
        error: message,
      };
    }
    const module: LogicModule = deepFreeze({
      kind: "logic-module" as const,
      source,
      bytes,
      functions,
      nodes: totalNodes,
    });
    return { ok: true, module, diagnostics: [] };
  } catch (error) {
    if (error instanceof LogicParseError) {
      return {
        ok: false,
        diagnostics: [
          createDiagnostic(error.code, error.message, {
            key,
            attr,
            detail: error.detail,
          }),
        ],
        error: error.message,
      };
    }
    const message =
      error instanceof Error ? error.message : "Logic parse failed";
    return {
      ok: false,
      diagnostics: [createDiagnostic(E_LOGIC_PARSE, message, { key, attr })],
      error: message,
    };
  }
}

export const compileLogicModule = compileModule;

export interface LogicValidationResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  functions: string[];
}

/** Static validation helper for checkAnswer: compile without executing. */
export function validateLogicSource(
  source: string,
  options: LogicCompileOptions = {},
): LogicValidationResult {
  const compiled = compileModule(source, options);
  if (!compiled.ok || compiled.module === undefined) {
    return {
      ok: false,
      diagnostics: compiled.diagnostics,
      functions: [],
    };
  }
  const names: string[] = [];
  for (const fn of compiled.module.functions) {
    if (names.indexOf(fn.name) < 0) names.push(fn.name);
  }
  return { ok: true, diagnostics: [], functions: names };
}
