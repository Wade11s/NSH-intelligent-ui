/**
 * IU-Logic AST types (SPEC §3.5.1).
 *
 * The AST is plain frozen data: no functions, getters, or runtime references.
 * Expression nodes reuse the IU-Expr AST (`ExprAst`), and action statements
 * reuse the converted IU-Action AST nodes from `expr/action.ts`.
 */

import type { ActionNode } from "../expr/action";
import type { ExprAst } from "../expr/ast";

export type LogicAssignmentOperator = "=" | "+=" | "-=";

export interface LogicDeclStatement {
  readonly kind: "decl";
  readonly declKind: "const" | "let";
  readonly name: string;
  readonly value: ExprAst;
}

export interface LogicAssignStatement {
  readonly kind: "assign";
  readonly name: string;
  readonly operator: LogicAssignmentOperator;
  readonly value: ExprAst;
}

export interface LogicStateAssignStatement {
  readonly kind: "stateAssign";
  readonly key: string;
  readonly value: ExprAst;
}

export interface LogicBlock {
  readonly kind: "block";
  readonly statements: readonly LogicStatement[];
}

export interface LogicIfStatement {
  readonly kind: "if";
  readonly test: ExprAst;
  readonly consequent: LogicBlock;
  readonly alternate?: LogicBlock | LogicIfStatement;
}

export interface LogicForStatement {
  readonly kind: "for";
  readonly init: {
    readonly name: string;
    readonly value: ExprAst;
  };
  readonly test: ExprAst;
  readonly update: {
    readonly name: string;
    readonly operator: LogicAssignmentOperator;
    readonly value: ExprAst;
  };
  readonly body: LogicBlock;
}

export interface LogicWhileStatement {
  readonly kind: "while";
  readonly test: ExprAst;
  readonly body: LogicBlock;
}

export interface LogicReturnStatement {
  readonly kind: "return";
  readonly value?: ExprAst;
}

export interface LogicBreakStatement {
  readonly kind: "break";
}

export interface LogicContinueStatement {
  readonly kind: "continue";
}

export type LogicActionNode = Extract<
  ActionNode,
  { kind: "set" | "toggle" | "inc" | "reset" | "call" | "emit" }
>;

export interface LogicActionStatement {
  readonly kind: "action";
  readonly action: LogicActionNode;
}

export interface LogicExpressionStatement {
  readonly kind: "expr";
  readonly expression: ExprAst;
}

export type LogicStatement =
  | LogicDeclStatement
  | LogicAssignStatement
  | LogicStateAssignStatement
  | LogicIfStatement
  | LogicForStatement
  | LogicWhileStatement
  | LogicReturnStatement
  | LogicBreakStatement
  | LogicContinueStatement
  | LogicActionStatement
  | LogicExpressionStatement;

export interface LogicFunctionDecl {
  readonly kind: "function";
  readonly name: string;
  readonly params: readonly string[];
  readonly body: LogicBlock;
  /** Total AST nodes in this function (statements + expression nodes). */
  readonly nodes: number;
}

export interface LogicModule {
  readonly kind: "logic-module";
  readonly source: string;
  readonly bytes: number;
  readonly functions: readonly LogicFunctionDecl[];
  readonly nodes: number;
}

export const LOGIC_ACTION_NAMES: readonly string[] = [
  "set",
  "toggle",
  "inc",
  "reset",
  "call",
  "emit",
];

export const LOGIC_ACTION_STATEMENT_NAMES: readonly string[] = [
  "set",
  "toggle",
  "inc",
  "reset",
  "call",
  "emit",
  "seq",
];

export type LogicCanvasCommandName =
  | "clear"
  | "rect"
  | "line"
  | "circle"
  | "path"
  | "text";

export const LOGIC_CANVAS_COMMAND_NAMES: readonly LogicCanvasCommandName[] = [
  "clear",
  "rect",
  "line",
  "circle",
  "path",
  "text",
];

export function isLogicActionName(name: string): boolean {
  return LOGIC_ACTION_NAMES.indexOf(name) >= 0;
}

export function isLogicActionStatementName(name: string): boolean {
  return LOGIC_ACTION_STATEMENT_NAMES.indexOf(name) >= 0;
}

export function isLogicCanvasCommandName(
  name: string,
): name is LogicCanvasCommandName {
  return (LOGIC_CANVAS_COMMAND_NAMES as readonly string[]).indexOf(name) >= 0;
}
