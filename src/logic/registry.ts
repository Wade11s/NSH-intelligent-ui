/**
 * IU-Logic function registry and runtime (SPEC §3.5.1).
 *
 * Logic blocks merge into one answer-scoped function table. Duplicate function
 * names let the later definition win and record `W_DUPLICATE_LOGIC`. Blocks
 * that fail to parse/compile register none of their functions. Function count
 * and all execution budgets are enforced per answer/call.
 */

import {
  createDiagnostic,
  type Diagnostic,
  type DiagnosticCode,
  type DiagnosticInit,
  DiagnosticCollector,
  E_LOGIC_BUDGET,
  W_DUPLICATE_LOGIC,
} from "../protocol/diagnostics";
import type { DiagnosticSink } from "../expr/evaluator";
import {
  type LogicBudgetOptions,
  type ResolvedLogicBudget,
  mergeLogicBudget,
} from "./budget";
import {
  type LogicCompileOptions,
  type LogicCompileResult,
  type LogicValidationResult,
  compileModule,
  validateLogicSource,
} from "./parser";
import type { LogicFunctionDecl, LogicModule } from "./ast";
import {
  type LogicExecutionMode,
  type LogicInvokeOptions,
  type LogicInvokeResult,
  type LogicStateInput,
  createLogicExprCallables,
  invokeLogicAsync,
  invokeLogicSync,
} from "./interpreter";
import type { ExprCallable } from "../expr/evaluator";

export interface LogicRegistryOptions extends LogicBudgetOptions {
  diagnostics?: DiagnosticSink;
  maxDiagnostics?: number;
}

export interface LogicRegisterOptions extends LogicCompileOptions {
  /** Optional diagnostic sink override for this block. */
  diagnostics?: DiagnosticSink;
}

export interface LogicRegisterResult {
  ok: boolean;
  module?: LogicModule;
  diagnostics: Diagnostic[];
  functions: string[];
  error?: string;
}

function extractBudgetOptions(
  options: LogicBudgetOptions | undefined,
): LogicBudgetOptions {
  const source = options ?? {};
  const budget: LogicBudgetOptions = {};
  if (source.maxLogicBlockBytes !== undefined) {
    budget.maxLogicBlockBytes = source.maxLogicBlockBytes;
  }
  if (source.maxLogicFuncs !== undefined) {
    budget.maxLogicFuncs = source.maxLogicFuncs;
  }
  if (source.maxLogicFuncNodes !== undefined) {
    budget.maxLogicFuncNodes = source.maxLogicFuncNodes;
  }
  if (source.maxLogicSteps !== undefined) {
    budget.maxLogicSteps = source.maxLogicSteps;
  }
  if (source.maxLogicCallDepth !== undefined) {
    budget.maxLogicCallDepth = source.maxLogicCallDepth;
  }
  if (source.maxCanvasOps !== undefined) {
    budget.maxCanvasOps = source.maxCanvasOps;
  }
  return budget;
}

function forwardDiagnostic(sink: DiagnosticSink | undefined, diagnostic: Diagnostic): void {
  if (sink === undefined) return;
  try {
    if (typeof sink === "function") {
      sink(diagnostic);
      return;
    }
    if (typeof (sink as { add?: unknown }).add === "function") {
      (sink as { add(d: Diagnostic): unknown }).add(diagnostic);
      return;
    }
    if (typeof (sink as { report?: unknown }).report === "function") {
      (sink as {
        report(code: DiagnosticCode, message: string, init?: DiagnosticInit): unknown;
      }).report(diagnostic.code, diagnostic.message, {
        key: diagnostic.key,
        attr: diagnostic.attr,
        detail: diagnostic.detail,
      });
    }
  } catch {
    // Host diagnostic callbacks must never break logic compilation.
  }
}

export class LogicRegistry {
  private readonly functions = new Map<string, LogicFunctionDecl>();
  private readonly budgetOptions: LogicBudgetOptions;
  private readonly collector: DiagnosticCollector;
  private readonly sink?: DiagnosticSink;
  private revision = 0;

  constructor(options: LogicRegistryOptions = {}) {
    this.budgetOptions = extractBudgetOptions(options);
    this.collector = new DiagnosticCollector(
      typeof options.maxDiagnostics === "number" ? options.maxDiagnostics : 100,
    );
    this.sink = options.diagnostics;
  }

  /** Monotonic revision bumped when the function table changes. */
  get version(): number {
    return this.revision;
  }

  /** Snapshot of diagnostics recorded by this registry (bounded/deduplicated). */
  diagnostics(): Diagnostic[] {
    return this.collector.list();
  }

  getFunctionNames(): string[] {
    return Array.from(this.functions.keys());
  }

  hasFunction(name: string): boolean {
    return this.functions.has(name);
  }

  getFunction(name: string): LogicFunctionDecl | undefined {
    return this.functions.get(name);
  }

  functionCount(): number {
    return this.functions.size;
  }

  /** Read-only view of the merged function table (for the interpreter). */
  functionMap(): ReadonlyMap<string, LogicFunctionDecl> {
    return this.functions;
  }

  /** Synchronous invocation against this registry (no effect dispatch). */
  invokeSync(
    name: string,
    args: readonly unknown[] = [],
    options: LogicInvokeOptions = {},
  ): LogicInvokeResult {
    return invokeLogicSync(
      this.functions,
      name,
      args,
      options,
      this.budgetOptions,
    );
  }

  /** Async invocation against this registry (commits writes, dispatches effects). */
  invoke(
    name: string,
    args: readonly unknown[] = [],
    options: LogicInvokeOptions = {},
  ): Promise<LogicInvokeResult> {
    return invokeLogicAsync(
      this.functions,
      name,
      args,
      options,
      this.budgetOptions,
    );
  }

  /** Remove all registered functions and diagnostics. */
  clear(): void {
    this.functions.clear();
    this.collector.clear();
    this.revision += 1;
  }

  reset(): void {
    this.clear();
  }

  private addDiagnostic(
    diagnostic: Diagnostic,
    sink: DiagnosticSink | undefined = this.sink,
  ): void {
    this.collector.add(diagnostic);
    forwardDiagnostic(sink, diagnostic);
  }

  /**
   * Compile and merge one `logic` block. On parse/budget failure none of the
   * block's functions are registered. Duplicate names let the later definition
   * win and record `W_DUPLICATE_LOGIC`.
   */
  registerBlock(
    source: string,
    options: LogicRegisterOptions = {},
  ): LogicRegisterResult {
    const budget = mergeLogicBudget(this.budgetOptions, options);
    const compiled: LogicCompileResult = compileModule(source, {
      maxLogicBlockBytes: budget.maxLogicBlockBytes,
      maxLogicFuncs: budget.maxLogicFuncs,
      maxLogicFuncNodes: budget.maxLogicFuncNodes,
      maxLogicSteps: budget.maxLogicSteps,
      maxLogicCallDepth: budget.maxLogicCallDepth,
      maxCanvasOps: budget.maxCanvasOps,
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.attr !== undefined ? { attr: options.attr } : {}),
    });
    if (!compiled.ok || compiled.module === undefined) {
      for (const diagnostic of compiled.diagnostics) {
        this.addDiagnostic(diagnostic, options.diagnostics ?? this.sink);
      }
      return {
        ok: false,
        diagnostics: compiled.diagnostics.slice(),
        functions: [],
        ...(compiled.error !== undefined ? { error: compiled.error } : {}),
      };
    }

    const module = compiled.module;
    const uniqueNames = new Set<string>();
    for (const fn of module.functions) uniqueNames.add(fn.name);
    const newNames: string[] = [];
    for (const name of uniqueNames) {
      if (!this.functions.has(name)) newNames.push(name);
    }
    if (this.functions.size + newNames.length > budget.maxLogicFuncs) {
      const message = `Logic function count exceeds maxLogicFuncs (${budget.maxLogicFuncs})`;
      const diagnostic = createDiagnostic(E_LOGIC_BUDGET, message, {
        key: options.key,
        attr: options.attr,
        detail: {
          limit: budget.maxLogicFuncs,
          existing: this.functions.size,
          adding: newNames.length,
        },
      });
      this.addDiagnostic(diagnostic, options.diagnostics ?? this.sink);
      return {
        ok: false,
        diagnostics: [diagnostic],
        functions: [],
        error: message,
      };
    }

    const diagnostics: Diagnostic[] = [];
    const seenInBlock = new Set<string>();
    for (const fn of module.functions) {
      if (this.functions.has(fn.name) || seenInBlock.has(fn.name)) {
        const diagnostic = createDiagnostic(
          W_DUPLICATE_LOGIC,
          `Duplicate logic function "${fn.name}"; later definition wins`,
          {
            key: options.key,
            attr: options.attr,
            detail: { name: fn.name },
          },
        );
        diagnostics.push(diagnostic);
        this.addDiagnostic(diagnostic, options.diagnostics ?? this.sink);
      }
      this.functions.set(fn.name, fn);
      seenInBlock.add(fn.name);
    }
    if (module.functions.length > 0) this.revision += 1;
    return {
      ok: true,
      module,
      diagnostics,
      functions: Array.from(uniqueNames),
    };
  }
}

export interface LogicRuntimeOptions extends LogicRegistryOptions {}

/**
 * Answer-scoped logic runtime: owns a registry plus default budgets and
 * exposes compile/validate/invoke helpers for `<IntelligentAnswer>`,
 * `checkAnswer`, IU-Expr and Canvas draw functions.
 */
export class LogicRuntime {
  readonly registry: LogicRegistry;
  private readonly budgetOptions: LogicBudgetOptions;
  private readonly defaultDiagnostics?: DiagnosticSink;

  constructor(options: LogicRuntimeOptions = {}) {
    this.registry = new LogicRegistry(options);
    this.budgetOptions = extractBudgetOptions(options);
    this.defaultDiagnostics = options.diagnostics;
  }

  get version(): number {
    return this.registry.version;
  }

  diagnostics(): Diagnostic[] {
    return this.registry.diagnostics();
  }

  registerBlock(
    source: string,
    options: LogicRegisterOptions = {},
  ): LogicRegisterResult {
    return this.registry.registerBlock(source, options);
  }

  compileModule(
    source: string,
    options: LogicCompileOptions = {},
  ): LogicCompileResult {
    const budget = mergeLogicBudget(this.budgetOptions, options);
    return compileModule(source, {
      maxLogicBlockBytes: budget.maxLogicBlockBytes,
      maxLogicFuncs: budget.maxLogicFuncs,
      maxLogicFuncNodes: budget.maxLogicFuncNodes,
      maxLogicSteps: budget.maxLogicSteps,
      maxLogicCallDepth: budget.maxLogicCallDepth,
      maxCanvasOps: budget.maxCanvasOps,
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.attr !== undefined ? { attr: options.attr } : {}),
    });
  }

  validate(
    source: string,
    options: LogicCompileOptions = {},
  ): LogicValidationResult {
    const budget = mergeLogicBudget(this.budgetOptions, options);
    return validateLogicSource(source, {
      maxLogicBlockBytes: budget.maxLogicBlockBytes,
      maxLogicFuncs: budget.maxLogicFuncs,
      maxLogicFuncNodes: budget.maxLogicFuncNodes,
      maxLogicSteps: budget.maxLogicSteps,
      maxLogicCallDepth: budget.maxLogicCallDepth,
      maxCanvasOps: budget.maxCanvasOps,
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.attr !== undefined ? { attr: options.attr } : {}),
    });
  }

  getFunctionNames(): string[] {
    return this.registry.getFunctionNames();
  }

  hasFunction(name: string): boolean {
    return this.registry.hasFunction(name);
  }

  getFunction(name: string): LogicFunctionDecl | undefined {
    return this.registry.getFunction(name);
  }

  functionCount(): number {
    return this.registry.functionCount();
  }

  functionMap(): ReadonlyMap<string, LogicFunctionDecl> {
    return this.registry.functionMap();
  }

  clear(): void {
    this.registry.clear();
  }

  reset(): void {
    this.registry.reset();
  }

  /** Synchronous invocation (read-only/canvas/pure action); no effect dispatch. */
  invokeSync(
    name: string,
    args: readonly unknown[] = [],
    options: LogicInvokeOptions = {},
  ): LogicInvokeResult {
    const merged: LogicInvokeOptions = {
      ...options,
      ...(options.diagnostics === undefined && this.defaultDiagnostics !== undefined
        ? { diagnostics: this.defaultDiagnostics }
        : {}),
    };
    return invokeLogicSync(
      this.registry.functionMap(),
      name,
      args,
      merged,
      this.budgetOptions,
    );
  }

  /** Async invocation: commits writes then dispatches queued call/emit effects. */
  invoke(
    name: string,
    args: readonly unknown[] = [],
    options: LogicInvokeOptions = {},
  ): Promise<LogicInvokeResult> {
    const merged: LogicInvokeOptions = {
      ...options,
      ...(options.diagnostics === undefined && this.defaultDiagnostics !== undefined
        ? { diagnostics: this.defaultDiagnostics }
        : {}),
    };
    return invokeLogicAsync(
      this.registry.functionMap(),
      name,
      args,
      merged,
      this.budgetOptions,
    );
  }

  /** Read-only IU-Expr callable table bound to this runtime's functions. */
  createExprFunctions(
    options: {
      getState?: (key: string) => unknown;
      state?: LogicStateInput;
      key?: string;
      attr?: string;
      budget?: LogicBudgetOptions;
    } = {},
  ): Record<string, ExprCallable> {
    return createLogicExprCallables(this.registry.functionMap(), {
      ...(options.getState !== undefined ? { getState: options.getState } : {}),
      ...(options.state !== undefined ? { state: options.state } : {}),
      ...(options.key !== undefined ? { key: options.key } : {}),
      ...(options.attr !== undefined ? { attr: options.attr } : {}),
      ...(options.budget !== undefined ? { budget: options.budget } : {}),
      baseBudget: this.budgetOptions,
    });
  }

  /** Convenience alias for future Canvas draw mode callers. */
  invokeCanvas(
    name: string,
    args: readonly unknown[],
    options: Omit<LogicInvokeOptions, "mode"> = {},
  ): LogicInvokeResult {
    return this.invokeSync(name, args, { ...options, mode: "canvas" });
  }

  /** Convenience alias for read-only expression mode callers. */
  invokeReadOnly(
    name: string,
    args: readonly unknown[],
    options: Omit<LogicInvokeOptions, "mode"> = {},
  ): LogicInvokeResult {
    return this.invokeSync(name, args, { ...options, mode: "readonly" });
  }
}

export function createLogicRegistry(
  options: LogicRegistryOptions = {},
): LogicRegistry {
  return new LogicRegistry(options);
}

export function createLogicRuntime(
  options: LogicRuntimeOptions = {},
): LogicRuntime {
  return new LogicRuntime(options);
}

export type { LogicExecutionMode, LogicInvokeOptions, LogicInvokeResult };
export type { ResolvedLogicBudget };
