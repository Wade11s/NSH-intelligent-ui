/**
 * Client SourceScheduler for Direct (no-gateway) mode (SPEC §3.6, §3.9).
 *
 * Watches the store's raw answer text with the shared StreamLexer, evaluates
 * completed source nodes' args against the answer store scope, calls host
 * client tools with an AbortSignal, dedupes by (id, source, canonical args),
 * and patches data slots through `store.patch` / `store.patchError`.
 *
 * A store that already received a server patch for an id is left alone
 * (server-managed slots are never duplicated by the client).
 */

import {
  evaluateExpressionResult,
  lexStream,
  W_ACTION_FAILED,
  W_UNKNOWN_TOOL,
  type ActionTool,
  type AnswerStore,
  type ComponentSpec,
  type SourceScheduler,
} from "nsh-intelligent-ui";
import { effect, signal, type Signal } from "nsh";
import { labComponentSpecs } from "./specs";
import { canonicalStringify, errorMessage, isPlainRecord } from "./util";

export interface ClientSourceSchedulerOptions {
  tools: Record<string, ActionTool>;
  specs?: readonly ComponentSpec[] | Record<string, ComponentSpec>;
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
  private readonly tools: Record<string, ActionTool>;
  private readonly specs: readonly ComponentSpec[] | Record<string, ComponentSpec>;
  private attachedStore: AnswerStore | undefined;
  private active = false;
  private generation = 0;
  private activeSignal: Signal<boolean> | undefined;
  private liveEffects = 0;
  private readonly last = new Map<string, LastTrigger>();
  private readonly inFlight = new Map<string, InFlightTask>();

  constructor(options: ClientSourceSchedulerOptions) {
    this.tools = { ...(options.tools ?? {}) };
    this.specs = options.specs ?? labComponentSpecs();
  }

  /** Called by AnswerStore on creation (and again after reset). Idempotent. */
  attach(store: AnswerStore): void {
    if (this.active && this.attachedStore === store) return;
    if (this.active || this.activeSignal !== undefined) this.dispose();
    this.cancelAll();
    this.last.clear();
    this.attachedStore = store;
    this.active = true;
    this.generation += 1;
    const generation = this.generation;
    // NSH effect() returns nothing; return a cleanup from its callback and
    // rerun it once on dispose via this signal so the text subscription drops
    // and the effect's cleanup runs (clearing its reference path to the store).
    const active = signal(true);
    this.activeSignal = active;
    effect(() => {
      if (!active()) return;
      this.liveEffects += 1;
      this.syncStore(generation);
      return () => {
        this.liveEffects -= 1;
      };
    });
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
    if (active !== undefined) active.set(false);
  }

  private syncStore(generation: number): void {
    if (!this.active || this.generation !== generation) return;
    const store = this.attachedStore;
    if (store === undefined) return;
    // Subscribe to raw text updates; every delta re-scans incrementally.
    store.text();
    this.scan(store, generation);
  }

  /** Number of live reactive effects (0 after dispose; 1 while attached). */
  liveEffectCount(): number {
    return this.liveEffects;
  }

  /** Trigger count for tests/debug: number of currently in-flight tools. */
  inFlightCount(): number {
    return this.inFlight.size;
  }

  private tokenLive(token: InFlightTask, store: AnswerStore): boolean {
    return (
      this.active &&
      !token.cancelled &&
      token.generation === this.generation &&
      this.attachedStore === store &&
      !store.isDisposed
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

  private scan(store: AnswerStore, generation: number): void {
    if (!this.active || generation !== this.generation) return;
    const raw = store.text();
    if (typeof raw !== "string" || raw.length === 0) return;
    const snapshot = lexStream(raw, {
      specs: this.specs,
      streaming: true,
    });
    snapshot.plans.forEach((plan, key) => {
      if (!this.active || generation !== this.generation) return;
      const source = plan.source;
      if (source === undefined || !source.hasId) return;
      // Server-managed slots (a patch arrived before the client scanned it)
      // must not be requested again by the client.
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
          for (const diagnostic of result.diagnostics) {
            store.reportDiagnostic(diagnostic);
          }
          store.patchError(key, "Invalid source arguments");
          return;
        }
        const value = result.value;
        if (isPlainRecord(value)) args = value;
        fingerprint = canonicalStringify(value === undefined ? {} : value);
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

      const tool = this.tools[sourceName];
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
          if (!this.tokenLive(task, store)) return;
          if (this.inFlight.get(key) === task) this.inFlight.delete(key);
          store.patch(key, value === undefined ? null : value);
        },
        (error: unknown) => {
          if (!this.tokenLive(task, store)) return;
          if (this.inFlight.get(key) === task) this.inFlight.delete(key);
          const message = errorMessage(error);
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
