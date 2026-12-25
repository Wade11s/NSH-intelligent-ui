/**
 * SessionManager: host-owned conversation state and per-message AnswerStore
 * lifecycle (SPEC §6, §7.1, §8.2).
 *
 * Stores live in a `Map<messageId, AnswerStore>` at session level (NEVER
 * inside List rows). At most `MAX_LIVE_STORES` answer stores are kept alive;
 * when the cap is exceeded the oldest non-streaming store is disposed and its
 * final raw text, reasoning and diagnostics are retained as a compacted cold
 * snapshot for static rendering. Actively streaming stores are never disposed
 * by retention.
 */

import { signal, type Accessor, type Signal } from "nsh";
import {
  createAnswerStore,
  type ActionTool,
  type AnswerStore,
  type AnswerStoreOptions,
  type Diagnostic,
  type FinishReason,
  type Frame,
  type SourceScheduler,
} from "nsh-intelligent-ui";
import type {
  ChatMessage,
  CompactedAnswer,
  LabMode,
  MessageStatus,
  TraceInfo,
} from "./types";

export const MAX_LIVE_STORES = 24;

export interface SessionManagerOptions {
  maxLiveStores?: number;
  /** Legacy/fallback client tools map (used for Direct mode when no per-mode map is set). */
  tools?: Record<string, ActionTool>;
  /** Per-mode client tools: only Direct messages receive client tools in the lab. */
  toolsByMode?: Partial<Record<LabMode, Record<string, ActionTool>>>;
  sourceSchedulerFactory?: (
    messageId: string,
    mode: LabMode,
  ) => SourceScheduler | undefined;
  storeOptions?: Omit<AnswerStoreOptions, "tools" | "sources" | "sourceScheduler">;
  now?: () => number;
}

export interface RetryTarget {
  prompt: string;
  scenarioId?: string;
  userMessageId: string;
}

function isAssistantStatus(value: unknown): value is MessageStatus {
  return value === "streaming" || value === "done" || value === "aborted" || value === "error";
}

export class SessionManager {
  readonly maxLiveStores: number;
  readonly messages: Accessor<ChatMessage[]>;
  /** Message ids whose AnswerStore has been disposed (compaction/unmount). */
  readonly disposedIds = new Set<string>();
  readonly disposedOrder: string[] = [];

  private readonly messagesSignal: Signal<ChatMessage[]>;
  private readonly liveStores = new Map<string, AnswerStore>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly compactedMap = new Map<string, CompactedAnswer>();
  private readonly traceMap = new Map<string, TraceInfo>();
  private readonly order: string[] = [];
  private readonly diagSignal: Signal<number>;
  private readonly traceSignal: Signal<number>;
  private readonly options: SessionManagerOptions;
  private idCounter = 0;

  constructor(options: SessionManagerOptions = {}) {
    this.options = options;
    const requested = options.maxLiveStores;
    this.maxLiveStores =
      typeof requested === "number" && Number.isFinite(requested) && requested >= 0
        ? Math.floor(requested)
        : MAX_LIVE_STORES;
    this.messagesSignal = signal<ChatMessage[]>([]);
    this.diagSignal = signal(0);
    this.traceSignal = signal(0);
    this.messages = () => this.messagesSignal();
  }

  // -------------------------------------------------------------------------
  // Accessors
  // -------------------------------------------------------------------------

  get diagnosticVersion(): Accessor<number> {
    return () => this.diagSignal();
  }

  get traceVersion(): Accessor<number> {
    return () => this.traceSignal();
  }

  liveStoreCount(): number {
    return this.liveStores.size;
  }

  liveStoreIds(): string[] {
    return Array.from(this.liveStores.keys());
  }

  getStore(id: string): AnswerStore | undefined {
    return this.liveStores.get(id);
  }

  getCompacted(id: string): CompactedAnswer | undefined {
    return this.compactedMap.get(id);
  }

  getTraceInfo(id: string): TraceInfo | undefined {
    return this.traceMap.get(id);
  }

  setTraceInfo(id: string, info: TraceInfo): void {
    this.traceMap.set(id, info);
    this.traceSignal.update((version) => version + 1);
  }

  messageById(id: string): ChatMessage | undefined {
    for (const message of this.messagesSignal()) {
      if (message.id === id) return message;
    }
    return undefined;
  }

  allocateId(prefix: string): string {
    this.idCounter += 1;
    let id = `${prefix}-${this.idCounter}`;
    while (this.messageById(id) !== undefined || this.liveStores.has(id)) {
      this.idCounter += 1;
      id = `${prefix}-${this.idCounter}`;
    }
    return id;
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  addUserMessage(id: string, text: string, scenarioId?: string): ChatMessage {
    if (this.messageById(id) !== undefined) {
      throw new Error(`Duplicate message id "${id}"`);
    }
    const message: ChatMessage = {
      id,
      role: "user",
      text,
      createdAt: (this.options.now ?? Date.now)(),
      ...(scenarioId !== undefined ? { scenarioId } : {}),
    };
    this.messagesSignal.update((list) => [...list, message]);
    return message;
  }

  createAssistantMessage(
    id: string,
    options: { scenarioId?: string; mode?: LabMode } = {},
  ): AnswerStore {
    if (this.liveStores.has(id) || this.messageById(id) !== undefined) {
      throw new Error(`Duplicate message id "${id}"`);
    }
    const mode: LabMode = options.mode ?? "gateway";
    const store = this.createStore(id, mode);
    const unsubscribe = store.subscribeDiagnostic(() => {
      this.diagSignal.update((version) => version + 1);
    });
    store.registerCleanup(() => {
      unsubscribe();
    });
    this.liveStores.set(id, store);
    this.order.push(id);
    const message: ChatMessage = {
      id,
      role: "assistant",
      text: "",
      createdAt: (this.options.now ?? Date.now)(),
      status: "streaming",
      compacted: false,
      mode,
      ...(options.scenarioId !== undefined ? { scenarioId: options.scenarioId } : {}),
    };
    this.messagesSignal.update((list) => [...list, message]);
    this.diagSignal.update((version) => version + 1);
    this.enforceRetention();
    return store;
  }

  private createStore(id: string, mode: LabMode): AnswerStore {
    const schedulers: SourceScheduler[] = [];
    const factory = this.options.sourceSchedulerFactory;
    if (typeof factory === "function") {
      const scheduler = factory(id, mode);
      if (scheduler !== undefined && scheduler !== null) schedulers.push(scheduler);
    }
    const base: AnswerStoreOptions = { ...(this.options.storeOptions ?? {}) };
    const tools =
      this.options.toolsByMode !== undefined
        ? this.options.toolsByMode[mode]
        : mode === "direct"
          ? this.options.tools
          : undefined;
    if (tools !== undefined) base.tools = tools;
    if (schedulers.length > 0) base.sources = schedulers;
    return createAnswerStore(base);
  }

  private patchMessage(id: string, patch: Partial<ChatMessage>): void {
    let changed = false;
    const next = this.messagesSignal().map((message) => {
      if (message.id !== id) return message;
      changed = true;
      return { ...message, ...patch };
    });
    if (changed) this.messagesSignal.set(next);
  }

  // -------------------------------------------------------------------------
  // Streaming lifecycle
  // -------------------------------------------------------------------------

  /** Register and return the AbortController for one in-flight stream. */
  beginStream(id: string): AbortController {
    const existing = this.controllers.get(id);
    if (existing !== undefined) {
      try {
        existing.abort();
      } catch {
        // Ignore abort failures.
      }
    }
    const controller = new AbortController();
    this.controllers.set(id, controller);
    return controller;
  }

  ingestFrame(id: string, frame: Frame | unknown): boolean {
    const store = this.liveStores.get(id);
    if (store === undefined) return false;
    const ok = store.ingest(frame);
    if (!store.streaming()) {
      this.controllers.delete(id);
      this.finalize(id, store.finishReason());
    }
    return ok;
  }

  appendDelta(id: string, text: string): boolean {
    const store = this.liveStores.get(id);
    if (store === undefined) return false;
    return store.pushDelta(text);
  }

  pushReasoning(id: string, text: string): boolean {
    const store = this.liveStores.get(id);
    if (store === undefined) return false;
    return store.pushReasoning(text);
  }

  finishMessage(id: string, reason: FinishReason = "stop"): void {
    const store = this.liveStores.get(id);
    if (store === undefined) return;
    if (store.streaming()) store.finish(reason);
    this.controllers.delete(id);
    this.finalize(id, reason);
  }

  failMessage(id: string, code: string, message: string): void {
    const store = this.liveStores.get(id);
    if (store === undefined) return;
    if (store.streaming()) store.fail(code, message);
    this.controllers.delete(id);
    this.finalize(id, "error");
  }

  stopStream(id: string): void {
    const controller = this.controllers.get(id);
    if (controller !== undefined) {
      this.controllers.delete(id);
      try {
        controller.abort();
      } catch {
        // Abort listeners must not break stopping.
      }
    }
    const store = this.liveStores.get(id);
    if (store !== undefined) {
      if (store.streaming()) store.finish("abort");
      this.finalize(id, "abort");
    }
  }

  private finalize(id: string, explicitReason?: FinishReason): void {
    const store = this.liveStores.get(id);
    if (store === undefined) return;
    this.controllers.delete(id);
    const finishReason = store.finishReason() ?? explicitReason;
    const error = store.error();
    const status: MessageStatus =
      error !== undefined || finishReason === "error"
        ? "error"
        : finishReason === "abort" || explicitReason === "abort"
          ? "aborted"
          : "done";
    const meta = store.meta();
    const traceId = meta !== undefined && typeof meta.id === "string" ? meta.id : undefined;
    const text = store.getText();
    this.patchMessage(id, {
      status,
      compacted: false,
      text,
      ...(finishReason !== undefined ? { finishReason } : {}),
      ...(error !== undefined ? { error } : { error: undefined }),
      ...(traceId !== undefined ? { traceId } : {}),
    });
    this.enforceRetention();
  }

  /** Last user prompt before `id` (or the latest assistant) for Retry. */
  retry(id?: string): RetryTarget | undefined {
    const list = this.messagesSignal();
    let targetIndex = -1;
    if (typeof id === "string") {
      for (let index = 0; index < list.length; index += 1) {
        if (list[index].id === id) {
          targetIndex = index;
          break;
        }
      }
    }
    if (targetIndex < 0) {
      for (let index = list.length - 1; index >= 0; index -= 1) {
        if (list[index].role === "assistant") {
          targetIndex = index;
          break;
        }
      }
    }
    if (targetIndex < 0) return undefined;
    for (let index = targetIndex; index >= 0; index -= 1) {
      const message = list[index];
      if (message.role === "user") {
        return {
          prompt: message.text,
          userMessageId: message.id,
          ...(message.scenarioId !== undefined ? { scenarioId: message.scenarioId } : {}),
        };
      }
    }
    return undefined;
  }

  /** Plain conversation context (user prompts + final assistant markdown). */
  contextMessages(
    excludeAssistantId?: string,
  ): Array<{ role: "user" | "assistant"; content: string }> {
    const out: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const message of this.messagesSignal()) {
      if (message.role === "user") {
        if (message.text.length > 0) out.push({ role: "user", content: message.text });
        continue;
      }
      if (excludeAssistantId !== undefined && message.id === excludeAssistantId) continue;
      const store = this.liveStores.get(message.id);
      if (store !== undefined) {
        if (store.streaming()) continue;
        const text = store.getText();
        if (text.length > 0) out.push({ role: "assistant", content: text });
        continue;
      }
      const compacted = this.compactedMap.get(message.id);
      const text = compacted !== undefined ? compacted.text : message.text;
      if (text.length > 0) out.push({ role: "assistant", content: text });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Retention / disposal
  // -------------------------------------------------------------------------

  private enforceRetention(): void {
    while (this.liveStores.size > this.maxLiveStores) {
      let victim: string | undefined;
      for (const id of this.order) {
        const store = this.liveStores.get(id);
        if (store === undefined) continue;
        if (store.streaming()) continue;
        victim = id;
        break;
      }
      if (victim === undefined) break;
      this.compact(victim, false);
    }
  }

  private compact(id: string, force: boolean): void {
    const store = this.liveStores.get(id);
    if (store === undefined) return;
    if (!force && store.streaming()) return;
    const text = store.getText();
    const reasoning = store.getReasoning();
    const diagnostics: Diagnostic[] = store.diagnostics().slice();
    const meta = store.meta();
    const traceId = meta !== undefined && typeof meta.id === "string" ? meta.id : undefined;
    const finishReason = store.finishReason();
    const compacted: CompactedAnswer = {
      text,
      reasoning,
      diagnostics,
      ...(traceId !== undefined ? { traceId } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
    };
    this.compactedMap.set(id, compacted);
    const existing = this.messageById(id);
    const error = store.error();
    this.liveStores.delete(id);
    this.controllers.delete(id);
    try {
      store.dispose();
    } catch {
      // Disposal must never throw into retention.
    }
    this.disposedIds.add(id);
    this.disposedOrder.push(id);
    const status: MessageStatus =
      existing?.status === "streaming"
        ? "aborted"
        : existing?.status ?? (error !== undefined ? "error" : finishReason === "abort" ? "aborted" : "done");
    this.patchMessage(id, {
      compacted: true,
      text,
      status: isAssistantStatus(status) ? status : "done",
      ...(traceId !== undefined ? { traceId } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
    });
    this.diagSignal.update((version) => version + 1);
  }

  /** Abort in-flight streams and dispose every live store (app cleanup). */
  disposeAll(): void {
    for (const controller of Array.from(this.controllers.values())) {
      try {
        controller.abort();
      } catch {
        // Ignore abort failures.
      }
    }
    this.controllers.clear();
    for (const id of Array.from(this.liveStores.keys())) {
      this.compact(id, true);
    }
  }

  /** Drop messages and maps after disposing stores (new session). */
  reset(): void {
    this.disposeAll();
    this.messagesSignal.set([]);
    this.compactedMap.clear();
    this.traceMap.clear();
    this.order.length = 0;
    this.disposedIds.clear();
    this.disposedOrder.length = 0;
    this.idCounter = 0;
    this.diagSignal.update((version) => version + 1);
    this.traceSignal.update((version) => version + 1);
  }
}
