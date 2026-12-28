/**
 * Pure AST predicate for `source` `args` server safety (SPEC §3.6, §7.3).
 *
 * Shared by the server source scheduler/compiler pass (which may only early-
 * trigger when args are server-safe) and the client SourceScheduler (which must
 * handle runtime-state/data-dependent args the server leaves to the client).
 */

import type { ExprAst, ExprNode } from "./ast";
import { isBuiltinFunctionName } from "./builtins";

const RUNTIME_ARG_ROOTS = new Set(["state", "data", "answer", "props"]);

/**
 * Conservative AST walk deciding whether `args` may be evaluated on the server
 * without runtime state. `state.foo` is a MemberNode whose `object` is an
 * IdentifierNode named "state"; the recursive walk rejects that (and other
 * runtime roots / free identifiers).
 */
function isServerSafeArgsNode(node: ExprNode): boolean {
  switch (node.kind) {
    case "literal":
      return true;
    case "identifier":
      if (RUNTIME_ARG_ROOTS.has(node.name)) return false;
      // `Math.<method>(...)` is pure when called directly (checked in `call`).
      return node.name === "Math";
    case "array":
      return node.elements.every((element) => isServerSafeArgsNode(element));
    case "object":
      return node.properties.every((property) =>
        isServerSafeArgsNode(property.value),
      );
    case "unary":
      return isServerSafeArgsNode(node.argument);
    case "binary":
    case "logical":
      return (
        isServerSafeArgsNode(node.left) && isServerSafeArgsNode(node.right)
      );
    case "conditional":
      return (
        isServerSafeArgsNode(node.test) &&
        isServerSafeArgsNode(node.consequent) &&
        isServerSafeArgsNode(node.alternate)
      );
    case "member": {
      if (!isServerSafeArgsNode(node.object)) return false;
      if (node.computed && typeof node.property !== "string") {
        return isServerSafeArgsNode(node.property);
      }
      return true;
    }
    case "call": {
      const callee = node.callee;
      if (callee.kind === "identifier") {
        if (!isBuiltinFunctionName(callee.name)) return false;
      } else if (callee.kind === "member") {
        if (!isServerSafeArgsNode(callee)) return false;
      } else {
        return false;
      }
      return node.arguments.every((argument) =>
        isServerSafeArgsNode(argument),
      );
    }
  }
}

/**
 * True when `args` can be evaluated server-side without runtime state:
 * only literals/containers/operators and pure builtin/Math calls, with no
 * `state`/`data`/`answer`/`props` roots or free identifiers.
 */
export function isServerSafeSourceArgs(
  argsAst: ExprAst | undefined,
  hasArgs: boolean,
): boolean {
  if (argsAst === undefined) return !hasArgs;
  return isServerSafeArgsNode(argsAst);
}
