/**
 * Integration helpers between IU-Logic, IU-Action and IU-Expr (SPEC §3.5.1).
 *
 * `<IntelligentAnswer>` and `checkAnswer` use these to expose registered logic
 * functions:
 *   - `createReadOnlyLogicFunctions`: IU-Expr callable table (read-only mode);
 *   - `createLogicActionFunctions`: IU-Action function handlers (action mode,
 *     transactional writes + queued call/emit dispatch).
 */

import {
  type ActionFunction,
  type ActionFunctionContext,
  type ActionRuntimeOptions,
} from "../expr/action";
import {
  ExprRuntimeError,
  type ExprCallable,
} from "../expr/evaluator";
import { W_LOGIC_ERROR } from "../protocol/diagnostics";
import type { LogicBudgetOptions } from "./budget";
import type { LogicStateInput } from "./interpreter";
import type { LogicRuntime } from "./registry";

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function actionStateReset(
  context: ActionFunctionContext,
  key: string,
): void {
  const runtime: ActionRuntimeOptions = context.runtime;
  const state = runtime.state as unknown;
  if (state !== null && typeof state === "object") {
    const candidate = state as { reset?: unknown; getInitial?: unknown };
    if (typeof candidate.reset === "function") {
      (candidate.reset as (this: unknown, key: string) => void).call(state, key);
      return;
    }
    if (typeof candidate.getInitial === "function") {
      const initial = (
        candidate.getInitial as (this: unknown, key: string) => unknown
      ).call(state, key);
      context.setState(key, initial);
      return;
    }
  }
  if (runtime.initialValues !== undefined && hasOwn(runtime.initialValues, key)) {
    context.setState(key, runtime.initialValues[key]);
    return;
  }
  context.setState(key, undefined);
}

function actionStateInitial(
  context: ActionFunctionContext,
  key: string,
): unknown {
  const runtime: ActionRuntimeOptions = context.runtime;
  const state = runtime.state as unknown;
  if (state !== null && typeof state === "object") {
    const candidate = state as { getInitial?: unknown };
    if (typeof candidate.getInitial === "function") {
      return (
        candidate.getInitial as (this: unknown, key: string) => unknown
      ).call(state, key);
    }
  }
  if (runtime.initialValues !== undefined && hasOwn(runtime.initialValues, key)) {
    return runtime.initialValues[key];
  }
  return undefined;
}

export interface ReadOnlyLogicFunctionsOptions {
  getState?: (key: string) => unknown;
  state?: LogicStateInput;
  key?: string;
  attr?: string;
  budget?: LogicBudgetOptions;
}

/** Build read-only IU-Expr callables for all registered logic functions. */
export function createReadOnlyLogicFunctions(
  runtime: LogicRuntime,
  options: ReadOnlyLogicFunctionsOptions = {},
): Record<string, ExprCallable> {
  return runtime.createExprFunctions({
    ...(options.getState !== undefined ? { getState: options.getState } : {}),
    ...(options.state !== undefined ? { state: options.state } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.attr !== undefined ? { attr: options.attr } : {}),
    ...(options.budget !== undefined ? { budget: options.budget } : {}),
  });
}

export interface LogicActionFunctionsOptions {
  budget?: LogicBudgetOptions;
}

/**
 * Build IU-Action function handlers for all registered logic functions. Each
 * call runs in action mode against the action runtime's state/tools/onEvent.
 */
export function createLogicActionFunctions(
  runtime: LogicRuntime,
  options: LogicActionFunctionsOptions = {},
): Record<string, ActionFunction> {
  const functions: Record<string, ActionFunction> = {};
  for (const name of runtime.getFunctionNames()) {
    const handler: ActionFunction = async (
      args: readonly unknown[],
      context: ActionFunctionContext,
    ) => {
      if (context.readOnly) {
        const result = runtime.invokeSync(name, args, {
          mode: "readonly",
          getState: context.getState,
          key: context.key,
          attr: context.attr,
          ...(options.budget !== undefined ? { budget: options.budget } : {}),
        });
        for (const diagnostic of result.diagnostics) {
          context.report(diagnostic.code, diagnostic.message, diagnostic.detail);
        }
        return result.ok ? result.value : undefined;
      }

      const actionRuntime = context.runtime;
      const result = await runtime.invoke(name, args, {
        mode: "action",
        // Also pass underlying ActionState so adapter can use genuine has()/delete()
        // for exact rollback key-presence restoration; getState/setState still win.
        state: actionRuntime.state,
        getState: context.getState,
        setState: context.setState,
        resetState: (key) => actionStateReset(context, key),
        getInitialState: (key) => actionStateInitial(context, key),
        ...(actionRuntime.tools !== undefined
          ? { tools: actionRuntime.tools }
          : {}),
        ...(actionRuntime.onEvent !== undefined
          ? { onEvent: actionRuntime.onEvent }
          : {}),
        ...(actionRuntime.signal !== undefined
          ? { signal: actionRuntime.signal }
          : {}),
        key: context.key,
        attr: context.attr,
        ...(options.budget !== undefined ? { budget: options.budget } : {}),
      });

      if (!result.ok) {
        const primary = result.error;
        for (const diagnostic of result.diagnostics) {
          if (
            primary !== undefined &&
            diagnostic.code === primary.code &&
            diagnostic.message === primary.message
          ) {
            continue;
          }
          context.report(diagnostic.code, diagnostic.message, diagnostic.detail);
        }
        if (primary !== undefined) {
          throw new ExprRuntimeError(primary.code, primary.message, primary.detail);
        }
        throw new ExprRuntimeError(
          W_LOGIC_ERROR,
          `Logic function "${name}" failed`,
        );
      }
      for (const diagnostic of result.diagnostics) {
        context.report(diagnostic.code, diagnostic.message, diagnostic.detail);
      }
      return result.value;
    };
    Object.defineProperty(functions, name, {
      value: handler,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return functions;
}
