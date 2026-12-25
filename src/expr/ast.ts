/**
 * IU-Expr AST types (SPEC §3.4).
 *
 * The AST is plain data: it contains no functions, getters, or references to
 * the runtime, and every node/array is deeply frozen after parsing.
 */

export type LiteralValue = string | number | boolean | null;

export type BinaryOperator =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "=="
  | "!="
  | "==="
  | "!=="
  | "<"
  | "<="
  | ">"
  | ">=";

export type LogicalOperator = "&&" | "||";

export type UnaryOperator = "!" | "-";

export interface LiteralNode {
  readonly kind: "literal";
  readonly value: LiteralValue;
}

export interface IdentifierNode {
  readonly kind: "identifier";
  readonly name: string;
}

export interface ArrayNode {
  readonly kind: "array";
  readonly elements: readonly ExprNode[];
}

export interface ObjectPropertyNode {
  readonly key: string;
  readonly value: ExprNode;
}

export interface ObjectNode {
  readonly kind: "object";
  readonly properties: readonly ObjectPropertyNode[];
}

export interface UnaryNode {
  readonly kind: "unary";
  readonly operator: UnaryOperator;
  readonly argument: ExprNode;
}

export interface BinaryNode {
  readonly kind: "binary";
  readonly operator: BinaryOperator;
  readonly left: ExprNode;
  readonly right: ExprNode;
}

export interface LogicalNode {
  readonly kind: "logical";
  readonly operator: LogicalOperator;
  readonly left: ExprNode;
  readonly right: ExprNode;
}

export interface ConditionalNode {
  readonly kind: "conditional";
  readonly test: ExprNode;
  readonly consequent: ExprNode;
  readonly alternate: ExprNode;
}

export interface MemberNode {
  readonly kind: "member";
  /** Non-computed access stores the property name here; computed stores an AST. */
  readonly property: string | ExprNode;
  readonly object: ExprNode;
  readonly computed: boolean;
  readonly optional: boolean;
}

export interface CallNode {
  readonly kind: "call";
  readonly callee: ExprNode;
  readonly arguments: readonly ExprNode[];
}

export type ExprNode =
  | LiteralNode
  | IdentifierNode
  | ArrayNode
  | ObjectNode
  | UnaryNode
  | BinaryNode
  | LogicalNode
  | ConditionalNode
  | MemberNode
  | CallNode;

/** Root AST type returned by the expression compiler. */
export type ExprAst = ExprNode;

export interface AstStats {
  readonly nodes: number;
  readonly depth: number;
}

const astStats = new WeakMap<object, AstStats>();

export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreeze(value[i]);
    }
  } else {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      deepFreeze(record[key]);
    }
  }
  return value;
}

export function freezeAst<T extends ExprNode>(node: T): T {
  return deepFreeze(node);
}

/** Measure an AST (nodes and depth) with a memoized WeakMap. */
export function measureAst(node: ExprNode): AstStats {
  const cached = astStats.get(node);
  if (cached !== undefined) return cached;

  let nodes = 0;
  let depth = 0;

  const visit = (current: ExprNode, level: number): void => {
    nodes += 1;
    if (level > depth) depth = level;
    switch (current.kind) {
      case "literal":
      case "identifier":
        return;
      case "array":
        for (const element of current.elements) visit(element, level + 1);
        return;
      case "object":
        for (const prop of current.properties) visit(prop.value, level + 1);
        return;
      case "unary":
        visit(current.argument, level + 1);
        return;
      case "binary":
      case "logical":
        visit(current.left, level + 1);
        visit(current.right, level + 1);
        return;
      case "conditional":
        visit(current.test, level + 1);
        visit(current.consequent, level + 1);
        visit(current.alternate, level + 1);
        return;
      case "member":
        visit(current.object, level + 1);
        if (current.computed && typeof current.property !== "string") {
          visit(current.property, level + 1);
        }
        return;
      case "call":
        visit(current.callee, level + 1);
        for (const arg of current.arguments) visit(arg, level + 1);
        return;
    }
  };

  visit(node, 1);
  const stats: AstStats = { nodes, depth };
  astStats.set(node, stats);
  return stats;
}

export function getAstStats(node: ExprNode): AstStats {
  return measureAst(node);
}

export function rememberAstStats(node: ExprNode, stats: AstStats): void {
  astStats.set(node, stats);
}
