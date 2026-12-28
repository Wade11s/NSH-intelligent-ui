/**
 * Lab chat screen (SPEC §8.2): scenario sidebar, conversation List,
 * composer with Stop/Retry, gateway/Direct switch, theme toggle, reasoning
 * panels and the debug drawer.
 */

import {
  cleanup,
  colorScheme,
  computed,
  effect,
  List,
  Scroll,
  setColorScheme,
  signal,
  Text,
  View,
  windowSize,
  type JSX,
} from "nsh";
import {
  PROTOCOL_VERSION,
  type ActionTool,
} from "nsh-intelligent-ui";
import { ClientSourceScheduler } from "./client-sources";
import { createLabClientTools } from "./client-tools";
import { streamDirectScenario } from "./direct";
import { LAB_ALLOWED_IMAGE_HOSTS } from "./image-hosts";
import {
  buildImageScenarioPrompt,
  ImageScenarioPanel,
} from "./image-scenario";
import type { ImageTimelineEntry } from "./image-trace";
import { ConversationRow } from "./message-row";
import { DebugDrawer } from "./panels";
import { buildGatewayMessages } from "./prompt";
import {
  DEFAULT_GATEWAY_URL,
  DEFAULT_MODEL_ID,
  DEFAULT_MODELS,
  LAB_SCENARIOS,
  scenarioById,
} from "./scenarios";
import { SessionManager } from "./session-manager";
import { ShowcaseScreen } from "./showcase";
import { labComponentSpecs } from "./specs";
import {
  defaultFetch,
  fetchModels,
  fetchTrace,
  parseGatewayUrl,
  streamAnswerFromGateway,
  type FetchLike,
} from "./transport";
import type { LabMode, LabScenario, LabView, ScenarioCategory } from "./types";
import { errorMessage } from "./util";
import {
  LabBadge,
  LabButton,
  LabNavItem,
  LabSearchField,
  LabSelectField,
  LabTextField,
} from "./ui";

export interface ChatScreenProps {
  /** Injected fetch for deterministic L2 tests (defaults to global fetch). */
  fetchImpl?: FetchLike;
  /** Optional pre-built SessionManager (harness needs to inspect it). */
  manager?: SessionManager;
  initialMode?: LabMode;
  initialGatewayUrl?: string;
  initialModel?: string;
  initialScenarioId?: string;
  /** Overrides merged over the built-in direct-mode client tools. */
  directTools?: Record<string, ActionTool>;
  /** Disable the automatic /models request at startup (tests). */
  autoLoadModels?: boolean;
  /** Initial workspace view (defaults to the chat host for test harnesses). */
  initialView?: LabView;
}

/** Create a SessionManager wired with the lab client tools + Direct scheduler. */
export function createLabSessionManager(options: {
  getMode: () => LabMode;
  fetchImpl?: FetchLike;
  gatewayUrl?: () => string;
  directTools?: Record<string, ActionTool>;
  maxLiveStores?: number;
}): SessionManager {
  const baseTools = createLabClientTools({
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.gatewayUrl !== undefined ? { gatewayUrl: options.gatewayUrl } : {}),
  });
  const tools =
    options.directTools !== undefined
      ? { ...baseTools, ...options.directTools }
      : baseTools;
  return new SessionManager({
    ...(options.maxLiveStores !== undefined
      ? { maxLiveStores: options.maxLiveStores }
      : {}),
    toolsByMode: { direct: tools },
    sourceSchedulerFactory: (_id, mode) =>
      new ClientSourceScheduler({
        tools,
        specs: labComponentSpecs(),
        serverManaged: mode === "gateway",
      }),
  });
}

const TRACE_TIMEOUT_MS = 4000;
const MODEL_DEBOUNCE_MS = 350;

export function ChatScreen(props: ChatScreenProps): JSX.Element {
  const fetchImpl = props.fetchImpl ?? defaultFetch;

  const mode = signal<LabMode>(props.initialMode ?? "gateway");
  const gatewayUrl = signal(props.initialGatewayUrl ?? DEFAULT_GATEWAY_URL);
  const models = signal<string[]>([...DEFAULT_MODELS]);
  const modelsLoading = signal(false);
  const modelsStatus = signal("Fallback models");
  const selectedModel = signal(props.initialModel ?? DEFAULT_MODEL_ID);
  const selectedScenarioId = signal<string | null>(
    props.initialScenarioId ?? null,
  );
  const view = signal<LabView>(props.initialView ?? "chat");
  const scenarioQuery = signal("");
  const draft = signal("");
  const sidebarDesktop = signal(true);
  const sidebarNarrow = signal(false);
  const debugOpen = signal(false);
  const selectedMessageId = signal<string | null>(null);
  const reasoningExpanded = signal<Record<string, boolean>>({});
  const activeAssistantId = signal<string | null>(null);
  const lastError = signal<string | null>(null);
  const imageQuery = signal("Eiffel Tower");
  const liveTimelines = new Map<string, ImageTimelineEntry[]>();
  const messageStartedAt = new Map<string, number>();
  const timelineVersion = signal(0);

  const recordTimeline = (
    messageId: string,
    frame: unknown,
    startedAt: number,
  ): void => {
    if (frame === null || typeof frame !== "object") return;
    const record = frame as Record<string, unknown>;
    const t = Math.max(0, Math.round(Date.now() - startedAt));
    const entry: ImageTimelineEntry = { ...record, t };
    const list = liveTimelines.get(messageId);
    if (list === undefined) liveTimelines.set(messageId, [entry]);
    else list.push(entry);
    timelineVersion.update((value) => value + 1);
  };

  const baseTools = createLabClientTools({
    fetchImpl,
    gatewayUrl: () => gatewayUrl(),
  });
  const clientTools =
    props.directTools !== undefined
      ? { ...baseTools, ...props.directTools }
      : baseTools;

  const alive = { value: true };
  const manager =
    props.manager ??
    new SessionManager({
      toolsByMode: { direct: clientTools },
      sourceSchedulerFactory: (_id, messageMode) =>
        new ClientSourceScheduler({
          tools: clientTools,
          specs: labComponentSpecs(),
          serverManaged: messageMode === "gateway",
        }),
    });

  let modelLoadSeq = 0;
  let modelLoadController: AbortController | undefined;
  let modelLoadTimer: ReturnType<typeof setTimeout> | undefined;
  let modelLoadInitialized = false;
  const traceControllers = new Set<AbortController>();
  const traceTimers = new Set<ReturnType<typeof setTimeout>>();

  cleanup(() => {
    alive.value = false;
    if (modelLoadTimer !== undefined) {
      clearTimeout(modelLoadTimer);
      modelLoadTimer = undefined;
    }
    if (modelLoadController !== undefined) {
      try {
        modelLoadController.abort();
      } catch {
        // Ignore abort failures.
      }
      modelLoadController = undefined;
    }
    for (const timer of traceTimers) clearTimeout(timer);
    traceTimers.clear();
    for (const controller of traceControllers) {
      try {
        controller.abort();
      } catch {
        // Ignore abort failures.
      }
    }
    traceControllers.clear();
    manager.disposeAll();
  });

  const isNarrow = computed(() => windowSize().width < 820);
  const sidebarShown = (): boolean =>
    isNarrow() ? sidebarNarrow() : sidebarDesktop();
  const toggleSidebar = (): void => {
    if (isNarrow()) sidebarNarrow.update((value) => !value);
    else sidebarDesktop.update((value) => !value);
  };

  const selectedScenario = computed(() => scenarioById(selectedScenarioId()));
  const scenarioGroups = computed(() => {
    const query = scenarioQuery().trim().toLowerCase();
    const filtered = LAB_SCENARIOS.filter((scenario) => {
      if (query.length === 0) return true;
      return (
        scenario.title.toLowerCase().includes(query) ||
        scenario.description.toLowerCase().includes(query) ||
        scenario.category.toLowerCase().includes(query)
      );
    });
    const order: Array<{ category: ScenarioCategory; label: string }> = [
      { category: "core", label: "Core" },
      { category: "form", label: "Form" },
      { category: "conversation", label: "Conversation" },
      { category: "domain", label: "Domain" },
      { category: "failure", label: "Failure presets" },
    ];
    return order
      .map((entry) => ({
        category: entry.category,
        label: entry.label,
        items: filtered.filter((scenario) => scenario.category === entry.category),
      }))
      .filter((group) => group.items.length > 0);
  });
  const modelsItems = computed(() =>
    models().map((id) => ({ value: id, title: id })),
  );
  const imageMessageId = computed<string | null>(() => {
    const list = manager.messages();
    const selected = selectedMessageId();
    if (selected !== null) {
      for (const message of list) {
        if (
          message.id === selected &&
          message.role === "assistant" &&
          message.scenarioId === "image-search"
        ) {
          return message.id;
        }
      }
    }
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const message = list[index];
      if (message.role === "assistant" && message.scenarioId === "image-search") {
        return message.id;
      }
    }
    return null;
  });
  const imageTimelineEntries = (): ImageTimelineEntry[] => {
    timelineVersion();
    const id = imageMessageId();
    if (id === null) return [];
    return liveTimelines.get(id) ?? [];
  };

  const loadModelsFor = async (urlOverride?: string): Promise<void> => {
    const resolvedUrl = urlOverride !== undefined ? urlOverride : gatewayUrl();
    const parsed = parseGatewayUrl(resolvedUrl);
    if (modelLoadTimer !== undefined) {
      clearTimeout(modelLoadTimer);
      modelLoadTimer = undefined;
    }
    modelLoadSeq += 1;
    const seq = modelLoadSeq;
    if (modelLoadController !== undefined) {
      try {
        modelLoadController.abort();
      } catch {
        // Ignore abort failures.
      }
      modelLoadController = undefined;
    }
    if (!parsed.ok) {
      if (alive.value) {
        modelsLoading.set(false);
        modelsStatus.set(`Invalid gateway URL: ${parsed.error}`);
      }
      return;
    }
    const controller = new AbortController();
    modelLoadController = controller;
    if (alive.value) {
      modelsLoading.set(true);
      modelsStatus.set("Loading models…");
    }
    try {
      const ids = await fetchModels(parsed.baseUrl, fetchImpl, controller.signal);
      if (!alive.value || seq !== modelLoadSeq || controller.signal.aborted) return;
      if (ids.length === 0) {
        models.set([...DEFAULT_MODELS]);
        modelsStatus.set("Fallback models");
        modelsLoading.set(false);
        return;
      }
      models.set(ids);
      modelsStatus.set("Gateway models");
      modelsLoading.set(false);
      if (ids.indexOf(selectedModel()) < 0) selectedModel.set(ids[0]);
    } catch {
      if (!alive.value || seq !== modelLoadSeq || controller.signal.aborted) return;
      models.set([...DEFAULT_MODELS]);
      modelsStatus.set("Fallback models");
      modelsLoading.set(false);
    } finally {
      if (modelLoadController === controller) modelLoadController = undefined;
    }
  };

  if (props.autoLoadModels !== false) {
    effect(() => {
      const currentMode = mode();
      const url = gatewayUrl();
      if (currentMode !== "gateway") {
        if (modelLoadController !== undefined) {
          try {
            modelLoadController.abort();
          } catch {
            // Ignore abort failures.
          }
          modelLoadController = undefined;
        }
        return;
      }
      if (!modelLoadInitialized) {
        modelLoadInitialized = true;
        void loadModelsFor(url);
        return;
      }
      const timer = setTimeout(() => {
        if (modelLoadTimer === timer) modelLoadTimer = undefined;
        if (alive.value) void loadModelsFor(url);
      }, MODEL_DEBOUNCE_MS);
      modelLoadTimer = timer;
      return () => {
        if (modelLoadTimer === timer) {
          clearTimeout(modelLoadTimer);
          modelLoadTimer = undefined;
        }
      };
    });
  }

  const selectScenario = (scenario: LabScenario): void => {
    selectedScenarioId.set(scenario.id);
    draft.set(scenario.prompt);
    if (scenario.id === "image-search") imageQuery.set("Eiffel Tower");
    lastError.set(null);
    view.set("chat");
  };

  const streaming = computed(() => {
    const id = activeAssistantId();
    if (id === null) return false;
    const store = manager.getStore(id);
    return store !== undefined ? store.streaming() : false;
  });

  const canSend = computed(() => {
    return activeAssistantId() === null && draft().trim().length > 0;
  });

  const canRetry = computed(() => {
    if (activeAssistantId() !== null) return false;
    return manager.retry(selectedMessageId() ?? undefined) !== undefined;
  });

  const startTraceFetch = (
    messageId: string,
    baseUrl: string,
    traceId: string,
  ): void => {
    manager.setTraceInfo(messageId, { status: "loading" });
    const controller = new AbortController();
    traceControllers.add(controller);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (apply: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        traceTimers.delete(timer);
        timer = undefined;
      }
      traceControllers.delete(controller);
      if (alive.value) apply();
    };
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // Ignore abort failures.
      }
      finish(() => {
        manager.setTraceInfo(messageId, {
          status: "error",
          message: "Trace request timed out",
        });
      });
    }, TRACE_TIMEOUT_MS);
    traceTimers.add(timer);
    void fetchTrace(baseUrl, traceId, fetchImpl, controller.signal).then(
      (trace) => {
        finish(() => manager.setTraceInfo(messageId, { status: "ready", trace }));
      },
      (error: unknown) => {
        finish(() => {
          manager.setTraceInfo(messageId, {
            status: "error",
            message: controller.signal.aborted
              ? "Trace request timed out"
              : errorMessage(error),
          });
        });
      },
    );
  };

  const sendPrompt = async (promptOverride?: string): Promise<void> => {
    const rawText = promptOverride !== undefined ? promptOverride : draft();
    const text = rawText.trim();
    if (text.length === 0) return;
    if (activeAssistantId() !== null) return;
    const runMode = mode();
    let requestUrl = "";
    if (runMode === "gateway") {
      const parsed = parseGatewayUrl(gatewayUrl());
      if (!parsed.ok) {
        lastError.set(`Invalid gateway URL: ${parsed.error}`);
        return;
      }
      requestUrl = parsed.baseUrl;
    }
    lastError.set(null);
    const scenario = selectedScenario();
    const scenarioId = scenario !== undefined ? scenario.id : undefined;
    manager.addUserMessage(manager.allocateId("u"), text, scenarioId);
    const assistantId = manager.allocateId("a");
    manager.createAssistantMessage(assistantId, {
      ...(scenarioId !== undefined ? { scenarioId } : {}),
      mode: runMode,
    });
    activeAssistantId.set(assistantId);
    selectedMessageId.set(assistantId);
    const controller = manager.beginStream(assistantId);
    const runStartedAt = Date.now();
    messageStartedAt.set(assistantId, runStartedAt);
    const isImageScenario = scenarioId === "image-search";
    const onStreamFrame = (frame: unknown): void => {
      if (isImageScenario) recordTimeline(assistantId, frame, runStartedAt);
      manager.ingestFrame(assistantId, frame);
    };
    if (promptOverride === undefined) draft.set("");
    const clearActive = (): void => {
      if (activeAssistantId() === assistantId) activeAssistantId.set(null);
    };
    try {
      if (runMode === "gateway") {
        const history = manager.contextMessages(assistantId);
        const messages = buildGatewayMessages({ history });
        const result = await streamAnswerFromGateway({
          gatewayUrl: requestUrl,
          model: selectedModel(),
          messages,
          ...(scenario?.fault !== undefined
            ? { fault: scenario.fault as Record<string, unknown> }
            : {}),
          signal: controller.signal,
          fetchImpl,
          onFrame: onStreamFrame,
          onDiagnostic: (diagnostic) => {
            manager.getStore(assistantId)?.reportDiagnostic(diagnostic);
          },
        });
        if (controller.signal.aborted) {
          manager.finishMessage(assistantId, "abort");
        } else if (manager.getStore(assistantId)?.streaming() !== false) {
          // Skip a redundant finish if a terminal frame already finalized the store.
          manager.finishMessage(
            assistantId,
            result.finishReason ?? (result.hadError ? "error" : "stop"),
          );
        }
        // Clear the in-flight id before the background trace fetch so Send
        // and Retry become available immediately.
        clearActive();
        const message = manager.messageById(assistantId);
        const traceId =
          result.metaId !== undefined && result.metaId.length > 0
            ? result.metaId
            : message?.traceId;
        if (
          traceId !== undefined &&
          traceId.length > 0 &&
          !controller.signal.aborted
        ) {
          startTraceFetch(assistantId, requestUrl, traceId);
        }
      } else {
        const demoScenario =
          scenario ?? scenarioById("chit-chat") ?? LAB_SCENARIOS[0];
        const result = await streamDirectScenario({
          text: demoScenario.demoResponse,
          ...(demoScenario.demoReasoning !== undefined
            ? { reasoning: demoScenario.demoReasoning }
            : {}),
          ...(demoScenario.fault?.abortAt !== undefined
            ? { abortAt: demoScenario.fault.abortAt }
            : {}),
          signal: controller.signal,
          onFrame: onStreamFrame,
        });
        if (result.aborted || controller.signal.aborted) {
          manager.finishMessage(assistantId, "abort");
        } else {
          manager.finishMessage(assistantId, result.finishReason);
        }
        clearActive();
      }
    } catch (error) {
      if (controller.signal.aborted) {
        manager.finishMessage(assistantId, "abort");
      } else {
        const message = errorMessage(error);
        lastError.set(message);
        manager.failMessage(assistantId, "E_LAB_STREAM", message);
      }
      clearActive();
    } finally {
      clearActive();
    }
  };

  const stopActive = (): void => {
    const id = activeAssistantId();
    if (id !== null) manager.stopStream(id);
  };

  const retryLast = (): void => {
    if (activeAssistantId() !== null) return;
    const target = manager.retry(selectedMessageId() ?? undefined);
    if (target === undefined) return;
    if (target.scenarioId !== undefined) {
      selectedScenarioId.set(target.scenarioId);
    }
    void sendPrompt(target.prompt);
  };

  const toggleReasoning = (id: string): void => {
    reasoningExpanded.update((map) => ({
      ...map,
      [id]: map[id] !== true,
    }));
  };

  const inspectMessage = (id: string): void => {
    selectedMessageId.set(id);
    debugOpen.set(true);
  };

  const themeLabel = (): string => {
    return colorScheme() === "dark" ? "Theme: Dark" : "Theme: Light";
  };

  const toggleTheme = (): void => {
    setColorScheme(colorScheme() === "dark" ? "light" : "dark");
  };

  return (
    <View testID="lab-root" class="flex-1 bg-background">
      <View
        testID="lab-header"
        class="w-full gap-2 border-b border-border bg-card px-3 py-2"
      >
        <View class="w-full flex-row flex-wrap items-center gap-2">
          <LabButton
            label="Scenarios"
            accessibilityLabel="Toggle scenarios"
            tone="secondary"
            size="sm"
            expanded={sidebarShown()}
            onPress={toggleSidebar}
          />
          <View class="flex-row items-center gap-1.5">
            <If when={!sidebarShown()}>
              <Text class="text-sm font-semibold text-foreground">
                Intelligent UI Lab
              </Text>
              <Text class="text-xs text-muted-foreground">/</Text>
            </If>
            <If when={sidebarShown()}>
              <Text class="text-xs text-muted-foreground">Lab</Text>
              <Text class="text-xs text-muted-foreground">/</Text>
            </If>
            <Text class="text-sm font-semibold text-foreground">
              {view() === "showcase"
                ? "Showcase"
                : selectedScenario()?.title ?? "Chat host"}
            </Text>
            <If when={!sidebarShown()}>
              <LabBadge label={`Protocol ${PROTOCOL_VERSION}`} />
            </If>
          </View>
          <View class="flex-1" />
          <If when={view() === "showcase"}>
            <LabBadge label="Live showcase" tone="primary" />
          </If>
          <If when={view() === "chat"}>
            <View class="flex-row items-center gap-1.5">
              <LabButton
                label="Gateway"
                accessibilityLabel="Gateway mode"
                tone={mode() === "gateway" ? "primary" : "secondary"}
                size="sm"
                selected={mode() === "gateway"}
                onPress={() => mode.set("gateway")}
              />
              <LabButton
                label="Direct"
                accessibilityLabel="Direct mode"
                tone={mode() === "direct" ? "primary" : "secondary"}
                size="sm"
                selected={mode() === "direct"}
                onPress={() => mode.set("direct")}
              />
              <LabButton
                label="Debug"
                accessibilityLabel="Debug drawer"
                tone={debugOpen() ? "primary" : "secondary"}
                size="sm"
                selected={debugOpen()}
                expanded={debugOpen()}
                onPress={() => debugOpen.update((value) => !value)}
              />
            </View>
          </If>
          <LabButton
            label={themeLabel()}
            accessibilityLabel="Toggle theme"
            tone="secondary"
            size="sm"
            onPress={toggleTheme}
          />
        </View>
        <If when={view() === "chat"}>
          <View class="w-full flex-row flex-wrap items-end gap-2">
            <View style={{ width: 240 }}>
              <LabTextField
                label="Gateway URL"
                accessibilityLabel="Gateway URL"
                value={gatewayUrl()}
                placeholder={DEFAULT_GATEWAY_URL}
                onChange={(value) => gatewayUrl.set(value)}
              />
            </View>
            <View style={{ width: 260 }}>
              <LabSelectField
                label="Model"
                accessibilityLabel="Model"
                value={selectedModel()}
                items={modelsItems()}
                onChange={(value) => selectedModel.set(value)}
              />
            </View>
            <LabButton
              label="Refresh"
              accessibilityLabel="Refresh models"
              tone="secondary"
              size="sm"
              disabled={mode() !== "gateway" || modelsLoading()}
              onPress={() => {
                void loadModelsFor();
              }}
            />
            <View class="gap-0.5 pb-1">
              <Text class="text-xs font-medium text-foreground">
                {`Models: ${models().length}`}
              </Text>
              <Text class="text-xs text-muted-foreground">{modelsStatus()}</Text>
            </View>
          </View>
        </If>
      </View>

      <View testID="lab-main" class="flex-1 w-full flex-row">
        <If when={sidebarShown()}>
          <View
            testID="lab-sidebar"
            class="w-60 shrink-0 border-r border-sidebar-border bg-sidebar"
          >
            <View class="w-full border-b border-sidebar-border px-3 py-3">
              <View class="w-full flex-row items-center gap-2">
                <View class="size-7 items-center justify-center rounded-(--radius) bg-primary">
                  <Text class="text-xs font-bold text-primary-foreground">IU</Text>
                </View>
                <View class="flex-1 gap-0.5">
                  <Text class="text-sm font-semibold text-sidebar-foreground">
                    Intelligent UI Lab
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {`Protocol ${PROTOCOL_VERSION}`}
                  </Text>
                </View>
              </View>
            </View>
            <Scroll class="flex-1">
              <View class="w-full gap-2 p-2">
                <View class="w-full gap-0.5">
                  <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">
                    Workspace
                  </Text>
                  <LabNavItem
                    label="Showcase"
                    accessibilityLabel="Showcase view"
                    selected={view() === "showcase"}
                    onPress={() => view.set("showcase")}
                  />
                  <LabNavItem
                    label="Chat host"
                    accessibilityLabel="Chat host view"
                    selected={view() === "chat"}
                    onPress={() => view.set("chat")}
                  />
                </View>
                <View class="w-full gap-0.5 border-t border-sidebar-border pt-2">
                  <Text class="px-2 py-1 text-xs font-medium text-muted-foreground">
                    Scenarios
                  </Text>
                  <View class="px-1 pb-1">
                    <LabSearchField
                      value={scenarioQuery()}
                      onChange={(value) => scenarioQuery.set(value)}
                      placeholder="Search scenarios…"
                      accessibilityLabel="Search scenarios"
                    />
                  </View>
                  <If when={scenarioGroups().length === 0}>
                    <Text class="px-2 py-1 text-xs text-muted-foreground">
                      No scenarios match.
                    </Text>
                  </If>
                  <Each of={scenarioGroups()} key={(group) => group.category}>
                    {(group) => (
                      <View class="w-full gap-0.5">
                        <Text class="px-2 pt-1 text-xs font-medium text-muted-foreground">
                          {group().label}
                        </Text>
                        <Each of={group().items} key={(scenario) => scenario.id}>
                          {(scenario) => (
                            <LabNavItem
                              label={scenario().title}
                              accessibilityLabel={`Scenario: ${scenario().title}`}
                              selected={
                                view() === "chat" &&
                                selectedScenarioId() === scenario().id
                              }
                              onPress={() => selectScenario(scenario())}
                            />
                          )}
                        </Each>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </Scroll>
            <View class="w-full gap-0.5 border-t border-sidebar-border px-3 py-2">
              <Text class="text-xs font-medium text-sidebar-foreground">
                iui/1 · 16 built-ins
              </Text>
              <Text class="text-xs text-muted-foreground">
                No eval · AST-interpreted · token-only
              </Text>
            </View>
          </View>
        </If>

        <View testID="lab-center" class="flex-1 bg-background">
          <If when={view() === "showcase"}>
            <ShowcaseScreen onOpenChat={() => view.set("chat")} />
          </If>
          <If when={view() === "chat"}>
            <If when={selectedScenarioId() === "image-search"}>
              <ImageScenarioPanel
                manager={manager}
                messageId={imageMessageId}
                entries={imageTimelineEntries}
                allowedHosts={LAB_ALLOWED_IMAGE_HOSTS}
                mode={mode}
                query={imageQuery}
                onQueryChange={(value) => imageQuery.set(value)}
                onRun={() => {
                  void sendPrompt(buildImageScenarioPrompt(imageQuery()));
                }}
                onStop={stopActive}
                streaming={streaming}
                onOpenDebug={() => debugOpen.set(true)}
                startedAt={(id) =>
                  id !== null ? messageStartedAt.get(id) : undefined
                }
              />
            </If>
            <List
              each={manager.messages()}
              keyExtractor={(message) => message.id}
              estimatedItemSize={160}
              initialScrollAtEnd
              maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80 }}
              testID="conversation"
              class="flex-1"
              contentClass="gap-3 p-4"
              empty={
                <View class="w-full items-center justify-center gap-3 p-8">
                  <View class="size-10 items-center justify-center rounded-full bg-muted">
                    <Text class="text-sm font-semibold text-muted-foreground">IU</Text>
                  </View>
                  <View class="items-center gap-1">
                    <Text class="text-base font-semibold text-foreground">
                      Start a conversation
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      Choose a scenario on the left or type a prompt below, then press Send.
                    </Text>
                  </View>
                  <View class="flex-row flex-wrap items-center justify-center gap-2">
                    <LabButton
                      label="Weather comparison"
                      accessibilityLabel="Quick scenario: Two-city weather comparison"
                      tone="secondary"
                      size="sm"
                      onPress={() => {
                        const scenario = scenarioById("weather-compare");
                        if (scenario !== undefined) selectScenario(scenario);
                      }}
                    />
                    <LabButton
                      label="Bagel scaling"
                      accessibilityLabel="Quick scenario: Bagel recipe scaling"
                      tone="secondary"
                      size="sm"
                      onPress={() => {
                        const scenario = scenarioById("bagel-scaling");
                        if (scenario !== undefined) selectScenario(scenario);
                      }}
                    />
                    <LabButton
                      label="Sunset simulator"
                      accessibilityLabel="Quick scenario: Sunset simulator primitives"
                      tone="secondary"
                      size="sm"
                      onPress={() => {
                        const scenario = scenarioById("custom-primitive");
                        if (scenario !== undefined) selectScenario(scenario);
                      }}
                    />
                  </View>
                </View>
              }
            >
              {(message) => (
                <ConversationRow
                  message={message}
                  manager={manager}
                  mode={mode}
                  tools={clientTools}
                  expandedReasoning={reasoningExpanded}
                  onToggleReasoning={toggleReasoning}
                  onInspect={inspectMessage}
                />
              )}
            </List>

            <View class="w-full gap-2 border-t border-border bg-card p-3">
              <LabTextField
                label="Prompt"
                accessibilityLabel="Prompt"
                value={draft()}
                placeholder="Type a prompt or choose a scenario…"
                multiline
                onChange={(value) => draft.set(value)}
              />
              <View class="w-full flex-row flex-wrap items-center gap-2">
                <LabButton
                  label="Send"
                  accessibilityLabel="Send"
                  tone="primary"
                  disabled={!canSend()}
                  onPress={() => {
                    void sendPrompt();
                  }}
                />
                <LabButton
                  label="Stop"
                  accessibilityLabel="Stop"
                  tone="secondary"
                  disabled={!streaming()}
                  onPress={stopActive}
                />
                <LabButton
                  label="Retry"
                  accessibilityLabel="Retry"
                  tone="secondary"
                  disabled={!canRetry()}
                  onPress={retryLast}
                />
                <View class="flex-row items-center gap-1.5 rounded-full bg-muted px-2 py-0.5">
                  <View
                    class={`size-2 rounded-full ${
                      streaming()
                        ? "bg-primary animate-pulse motion-reduce:animate-none"
                        : "bg-muted-foreground"
                    }`}
                  />
                  <Text class="text-xs text-muted-foreground">
                    {streaming()
                      ? "Streaming…"
                      : mode() === "direct"
                        ? "Direct demo mode"
                        : "Gateway mode"}
                  </Text>
                </View>
              </View>
              <If when={lastError() !== null}>
                <Text class="text-xs text-destructive">{lastError() ?? ""}</Text>
              </If>
            </View>
          </If>
        </View>

        <If when={view() === "chat" && debugOpen()}>
          <View testID="lab-debug" class="w-80 shrink-0 border-l border-border bg-card">
            <DebugDrawer
              manager={manager}
              selectedId={() => selectedMessageId()}
              gatewayMode={() => mode() === "gateway"}
            />
          </View>
        </If>
      </View>
    </View>
  );
}
