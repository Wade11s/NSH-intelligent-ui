/**
 * Client-side source scheduling (SPEC §3.6, §3.9) and store hook contract.
 *
 * `ClientSourceScheduler` watches `source` NodePlans (driven incrementally by
 * `<IntelligentAnswer>`'s StreamLexer via `syncPlans`, or by a store text effect
 * for standalone store attachment), evaluates `args` against the store scope,
 * calls host tools with an AbortSignal, dedupes by (id, source, canonical args),
 * and patches data slots through `store.patch` / `store.patchError`.
 *
 * Server-managed coordination:
 * - An id already patched by a server `answer.patch` frame (`store.isServerPatched`)
 *   is never fetched by the client (SPEC §3.6 MUST rule).
 * - In `serverManaged` (gateway) mode, server-safe `args` are left to the server
 *   early trigger, while runtime-dependent args (`state`/`data` refs) that the
 *   server deliberately skips (SPEC §7.3) are fetched on the client.
 */

import { effect, signal, type Signal } from "nsh";
import type { ActionTool } from "../expr/action";
import { evaluateExpressionResult } from "../expr/evaluator";
import { isServerSafeSourceArgs } from "../expr/source-args";
import {
  W_ACTION_FAILED,
  W_UNKNOWN_TOOL,
} from "../protocol/diagnostics";
import {
  lexStream,
  type NodePlan,
  type SpecInput,
} from "../stream/stream-lexer";
import { builtinSpecs } from "../prompt/builtin-specs";
import type { AnswerStore } from "./answer-store";

export interface SourceScheduler {
  /**
   * Called once when the store is created (and again after `store.reset()`).
   * The scheduler may call `store.registerCleanup`, read `store.getData`, or
   * patch data slots through the store.
   */
  attach?(store: AnswerStore): void;
  /**
   * Called once on `store.dispose()` (and before re-attaching on reset).
   * Must release timers, abort in-flight requests, and drop references.
   */
  dispose?(): void;
  /**
   * Optional plan-driven update from `<IntelligentAnswer>`'s StreamLexer
   * snapshot. When present, avoids re-lexing raw text on each token.
   */
  syncPlans?(plans: ReadonlyMap<string, NodePlan>): void;
}

export interface ClientSourceSchedulerOptions {
  /** Client tools called for `source` nodes. */
  tools?: Record<string, ActionTool>;
  /** Live getter for client tools (takes precedence over `tools` when set). */
  getTools?: () => Record<string, ActionTool> | undefined;
  /** Specs used only by the standalone store-text fallback lexer. */
  specs?: SpecInput;
  /**
   * `true` (or getter returning true): gateway/server-managed mode — skip
   * server-safe `args` for the server scheduler and fetch only non-server-safe
   * (runtime-state/data) args plus unpatched fallback ids. Default/false: client
   * fetches all source nodes directly. In both modes ids already server-patched
   * (`store.isServerPatched`) are never re-fetched.
   */
  serverManaged?: boolean | (() => boolean | undefined);
}

interface LastTrigger {
  source: string;
  fingerprint: string;
}

interface InFlightTask {
  key: string;
  source: string;
  fingerprint: string;
  controller: AbortController;
  cancelled: boolean;
  generation: number;
}

export class ClientSourceScheduler implements SourceScheduler {
  private readonly optionsTools: Record<string, ActionTool>;
  private readonly getTools?: () => Record<string, ActionTool> | undefined;
  private readonly specs: SpecInput;
  private readonly serverManagedOption: boolean | (() => boolean | undefined) | undefined;

  private attachedStore: AnswerStore | undefined;
  private active = false;
  private generation = 0;
  private planDriven = false;
  private activeSignal: Signal<boolean> | undefined;
  private liveEffects = 0;
  private readonly last = new Map<string, LastTrigger>();
  private readonly inFlight = new Map<string, InFlightTask>();

  constructor(options: ClientSourceSchedulerOptions = {}) {
    this.optionsTools = { ...(options.tools ?? {}) };
    this.getTools = options.getTools;
    this.specs = options.specs ?? builtinSpecs();
    this.serverManagedOption = options.serverManaged;
  }

  private tools(): Record<string, ActionTool> {
    return this.getTools?.() ?? this.optionsTools;
  }

  private isServerManagedMode(): boolean {
    return typeof this.serverManagedOption === "function"
      ? this.serverManagedOption() === true
      : this.serverManagedOption === true;
  }

  /** Called by AnswerStore on creation (and again after reset). Idempotent. */
  attach(store: AnswerStore): void {
    if (this.active && this.attachedStore === store) return;
    if (this.active || this.activeSignal !== undefined) this.dispose();
    this.cancelAll();
    this.last.clear();
    this.attachedStore = store;
    this.active = true;
    this.planDriven = false;
    this.generation += 1;
    const generation = this.generation;
    // NSH effect() returns nothing; a reactive active signal tears down the
    // effect's text/state subscriptions on dispose so nothing leaks.
    const active = signal(true);
    this.activeSignal = active;
    effect(() => {
      if (!active()) return;
      this.liveEffects += 1;
      if (!this.planDriven) {
        const raw = store.text();
        if (raw.length > 0) {
          const snapshot = lexStream(raw, {
            specs: this.specs,
            streaming: true,
          });
          this.reconcilePlans(store, snapshot.plans, generation);
        }
      }
      return () => {
        this.liveEffects -= 1;
      };
    });
  }

  /** Plan-driven entry called by `<IntelligentAnswer>` via AnswerStore. */
  syncPlans(plans: ReadonlyMap<string, NodePlan>): void {
    const store = this.attachedStore;
    if (!this.active || store === undefined || store.isDisposed) return;
    this.planDriven = true;
    this.reconcilePlans(store, plans, this.generation);
  }

  /** Called by AnswerStore on dispose/reset. */
  dispose(): void {
    const active = this.activeSignal;
    this.active = false;
    this.generation += 1;
    this.cancelAll();
    this.last.clear();
    this.attachedStore = undefined;
    this.activeSignal = undefined;
    this.planDriven = false;
    if (active !== undefined) active.set(false);
  }

  /** Number of live reactive effects (0 after dispose; 1 while attached). */
  liveEffectCount(): number {
    return this.liveEffects;
  }

  /** Number of currently in-flight source tool requests. */
  inFlightCount(): number {
    return this.inFlight.size;
  }

  private tokenLive(task: InFlightTask, store: AnswerStore): boolean {
    const last = this.last.get(task.key);
    return (
      this.active &&
      !task.cancelled &&
      task.generation === this.generation &&
      this.attachedStore === store &&
      !store.isDisposed &&
      !store.isServerPatched(task.key) &&
      last !== undefined &&
      last.fingerprint === task.fingerprint &&
      last.source === task.source
    );
  }

  private cancel(key: string): void {
    const task = this.inFlight.get(key);
    if (task === undefined) return;
    task.cancelled = true;
    this.inFlight.delete(key);
    try {
      task.controller.abort();
    } catch {
      // Abort listeners must not break scheduling.
    }
  }

  private cancelAll(): void {
    for (const task of Array.from(this.inFlight.values())) {
      task.cancelled = true;
      try {
        task.controller.abort();
      } catch {
        // Ignore abort failures.
      }
    }
    this.inFlight.clear();
  }

  private reconcilePlans(
    store: AnswerStore,
    plans: ReadonlyMap<string, NodePlan>,
    generation: number,
  ): void {
    if (!this.active || this.attachedStore !== store || this.generation !== generation) {
      return;
    }
    const present = new Set<string>();
    plans.forEach((plan, key) => {
      if (plan.source !== undefined && plan.source.hasId) present.add(key);
    });
    for (const key of Array.from(this.inFlight.keys())) {
      if (!present.has(key)) this.cancel(key);
    }
    for (const key of Array.from(this.last.keys())) {
      if (!present.has(key)) this.last.delete(key);
    }

    plans.forEach((plan, key) => {
      if (generation !== this.generation || store.isDisposed) return;
      const source = plan.source;
      if (source === undefined || !source.hasId) return;

      // Subscribe the effect to slot changes first so a server patch arriving
      // mid-fetch re-runs and aborts any in-flight client request for the id.
      store.getData(key);
      if (store.isServerPatched(key)) {
        this.cancel(key);
        return;
      }
      const serverManagedMode = this.isServerManagedMode();
      if (serverManagedMode) {
        const hasArgs = source.argsRaw !== undefined || source.args !== undefined;
        if (isServerSafeSourceArgs(source.args, hasArgs)) {
          // Static server-safe source tags are fetched by the server early
          // trigger (SPEC §7.3); never duplicate them on the client.
          return;
        }
      }
      if (!this.last.has(key) && store.hasData(key)) return;

      const sourceName = source.name;
      let args: Record<string, unknown> = {};
      let fingerprint: string;
      if (source.args !== undefined) {
        const scope = store.scope({ key, data: store.getData(key) });
        const result = evaluateExpressionResult(source.args, scope, {
          key,
          attr: "args",
          silent: true,
        });
        if (!result.ok) {
          fingerprint = `invalid:${source.argsRaw ?? ""}`;
          const previous = this.last.get(key);
          if (
            previous !== undefined &&
            previous.source === sourceName &&
            previous.fingerprint === fingerprint
          ) {
            return;
          }
          this.last.set(key, { source: sourceName, fingerprint });
          this.cancel(key);
          for (const diagnostic of result.diagnostics) {
            store.reportDiagnostic(diagnostic);
          }
          store.patchError(key, "Invalid source arguments");
          return;
        }
        const value = result.value;
        if (isPlainRecord(value)) args = value;
        fingerprint = canonicalSourceArgs(value === undefined ? {} : value);
      } else {
        fingerprint = "{}";
      }

      const previous = this.last.get(key);
      if (
        previous !== undefined &&
        previous.source === sourceName &&
        previous.fingerprint === fingerprint
      ) {
        return;
      }
      this.last.set(key, { source: sourceName, fingerprint });
      this.cancel(key);

      const tools = this.tools();
      // Own-property lookup only: never call Object.prototype members such as
      // toString/constructor for model-supplied source names (server parity).
      const tool = Object.prototype.hasOwnProperty.call(tools, sourceName)
        ? tools[sourceName]
        : undefined;
      if (typeof tool !== "function") {
        store.report(
          W_UNKNOWN_TOOL,
          `Unknown source tool "${sourceName}"`,
          { key, detail: { tool: sourceName } },
        );
        store.patchError(key, `Unknown tool: ${sourceName}`);
        return;
      }

      const controller = new AbortController();
      const task: InFlightTask = {
        key,
        source: sourceName,
        fingerprint,
        controller,
        cancelled: false,
        generation,
      };
      this.inFlight.set(key, task);
      const callArgs = args;
      let pending: unknown;
      try {
        pending = tool(callArgs, { signal: controller.signal });
      } catch (error) {
        pending = Promise.reject(error);
      }
      Promise.resolve(pending).then(
        (value: unknown) => {
          if (this.inFlight.get(key) === task) this.inFlight.delete(key);
          if (!this.tokenLive(task, store)) return;
          store.patch(key, value === undefined ? null : value);
        },
        (error: unknown) => {
          if (this.inFlight.get(key) === task) this.inFlight.delete(key);
          if (!this.tokenLive(task, store)) return;
          const message = error instanceof Error ? error.message : String(error);
          store.report(
            W_ACTION_FAILED,
            `Source tool "${sourceName}" failed: ${message}`,
            { key, detail: { tool: sourceName } },
          );
          store.patchError(key, message);
        },
      );
    });
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Stable key-sorted string for canonical `(id, source, args)` deduplication. */
function canonicalSourceArgs(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") {
    return JSON.stringify(value);
  }
  if (depth >= 16 || (kind === "object" && seen.has(value as object))) {
    return '"[unserializable]"';
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const text = `[${value.map((item) => canonicalSourceArgs(item, depth + 1, seen)).join(",")}]`;
    seen.delete(value);
    return text;
  }
  if (kind === "object") {
    const record = value as Record<string, unknown>;
    seen.add(record);
    const keys = Object.keys(record).sort();
    const text = `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalSourceArgs(record[key], depth + 1, seen)}`)
      .join(",")}}`;
    seen.delete(record);
    return text;
  }
  return String(value);
}

export type SourceSchedulerInput =
  | SourceScheduler
  | readonly SourceScheduler[]
  | undefined;

export function normalizeSourceSchedulers(
  sources: SourceSchedulerInput,
  sourceScheduler: SourceScheduler | undefined,
): SourceScheduler[] {
  const list: SourceScheduler[] = [];
  const seen = new Set<SourceScheduler>();
  const add = (item: SourceScheduler | null | undefined): void => {
    if (item !== null && item !== undefined && typeof item === "object" && !seen.has(item)) {
      seen.add(item);
      list.push(item);
    }
  };
  if (Array.isArray(sources)) {
    for (const item of sources) add(item as SourceScheduler);
  } else if (sources !== undefined && sources !== null && typeof sources === "object") {
    add(sources as SourceScheduler);
  }
  if (sourceScheduler !== undefined && sourceScheduler !== null) {
    add(sourceScheduler);
  }
  return list;
}
