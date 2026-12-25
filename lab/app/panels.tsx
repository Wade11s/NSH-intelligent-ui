/**
 * Lab panels: collapsible Reasoning section and the real-data Debug drawer
 * (raw / normalized / plans / diagnostics / state / logic budgets / trace).
 */

import { computed, Scroll, Text, View, type Accessor, type JSX } from "nsh";
import { lexStream } from "nsh-intelligent-ui";
import type { SessionManager } from "./session-manager";
import type { LabMode, PlanSummaryEntry, TraceInfo } from "./types";
import { labComponentSpecs } from "./specs";
import { LabButton } from "./ui";
import {
  budgetDiagnosticCounts,
  collectLogicSummary,
  configuredBudgetText,
  diagnosticSummary,
  stateSnapshot,
} from "./debug";
import {
  summarizeTraceValidation,
  validationCountsLine,
  validationStatsLine,
} from "./image-trace";

const LAB_SPECS = labComponentSpecs();

export function ReasoningPanel(props: {
  expanded: () => boolean;
  reasoning: () => string;
  onToggle: () => void;
}): JSX.Element {
  return (
    <If when={props.reasoning().length > 0}>
      <View class="w-full gap-1">
        <View class="w-full flex-row items-center gap-2">
          <LabButton
            label="Reasoning"
            accessibilityLabel="Reasoning"
            tone="ghost"
            expanded={props.expanded()}
            onPress={props.onToggle}
          />
          <Text class="text-xs text-muted-foreground">
            {`${props.reasoning().length} chars (not part of the answer)`}
          </Text>
        </View>
        <If when={props.expanded()}>
          <View class="w-full rounded-(--radius) border border-border bg-muted p-2">
            <Text class="text-xs text-muted-foreground">{props.reasoning()}</Text>
          </View>
        </If>
      </View>
    </If>
  );
}

function DebugSection(props: { title: string; children?: JSX.Element }): JSX.Element {
  return (
    <View class="w-full gap-1 border-b border-border pb-3">
      <Text class="text-xs font-semibold text-foreground">{props.title}</Text>
      {props.children}
    </View>
  );
}

export function DebugDrawer(props: {
  manager: SessionManager;
  selectedId: Accessor<string | null>;
  gatewayMode: Accessor<boolean>;
}): JSX.Element {
  const target = computed(() => {
    const list = props.manager.messages();
    const selected = props.selectedId();
    if (selected !== null) {
      for (const message of list) {
        if (message.id === selected && message.role === "assistant") return message;
      }
    }
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (list[index].role === "assistant") return list[index];
    }
    return undefined;
  });

  const targetId = computed(() => {
    const message = target();
    return message !== undefined ? message.id : "none";
  });

  const liveStore = () => {
    const message = target();
    if (message === undefined) return undefined;
    return props.manager.getStore(message.id);
  };

  const raw = computed(() => {
    const message = target();
    if (message === undefined) return "";
    const store = props.manager.getStore(message.id);
    if (store !== undefined) return store.text();
    const compacted = props.manager.getCompacted(message.id);
    return compacted !== undefined ? compacted.text : message.text;
  });

  const streaming = computed(() => {
    const store = liveStore();
    return store !== undefined ? store.streaming() : false;
  });

  const lexed = computed(() =>
    lexStream(raw(), { specs: LAB_SPECS, streaming: streaming() }),
  );

  const plans = computed<PlanSummaryEntry[]>(() => {
    const list: PlanSummaryEntry[] = [];
    lexed().plans.forEach((plan, key) => {
      list.push({ key, name: plan.name, kind: plan.kind });
    });
    return list;
  });

  const diagnostics = computed(() => {
    props.manager.diagnosticVersion();
    const message = target();
    if (message === undefined) return [];
    const store = props.manager.getStore(message.id);
    if (store !== undefined) return store.diagnostics();
    const compacted = props.manager.getCompacted(message.id);
    return compacted !== undefined ? compacted.diagnostics : [];
  });

  const diagnosticLines = computed(() => diagnosticSummary(diagnostics()));

  const hasLiveStore = computed(() => {
    const message = target();
    return message !== undefined && props.manager.getStore(message.id) !== undefined;
  });

  const stateEntries = computed(() => {
    const store = liveStore();
    if (store === undefined) return [];
    return stateSnapshot(store);
  });

  const stateLines = computed(() =>
    stateEntries().map((entry) => `${entry.key} = ${entry.value}`),
  );

  const logic = computed(() => {
    const summary = collectLogicSummary(raw());
    const counts = budgetDiagnosticCounts(diagnostics());
    return { summary, counts };
  });

  const logicLines = computed(() =>
    logic().summary.functions.map(
      (fn) => `${fn.name}(${fn.params} params, ${fn.nodes} nodes)`,
    ),
  );

  const traceState = computed<{ id: string; info: TraceInfo | undefined } | undefined>(() => {
    props.manager.traceVersion();
    const message = target();
    if (message === undefined) return undefined;
    const store = props.manager.getStore(message.id);
    const compacted = props.manager.getCompacted(message.id);
    const metaId = store !== undefined && store.meta() !== undefined ? store.meta()?.id : undefined;
    const id =
      message.traceId ??
      (typeof metaId === "string" && metaId.length > 0 ? metaId : undefined) ??
      compacted?.traceId;
    if (id === undefined) return undefined;
    return { id, info: props.manager.getTraceInfo(message.id) };
  });

  const traceMode = computed<LabMode>(() => {
    const message = target();
    if (message !== undefined && message.mode !== undefined) return message.mode;
    return props.gatewayMode() ? "gateway" : "direct";
  });

  const traceServerDiagnostics = computed(() => {
    const state = traceState();
    if (state === undefined || state.info === undefined || state.info.trace === undefined) {
      return [];
    }
    return state.info.trace.diagnostics.map(
      (diagnostic) =>
        `${diagnostic.severity} ${diagnostic.code} — ${diagnostic.message}`,
    );
  });

  const traceValidation = computed(() => {
    const state = traceState();
    if (state === undefined || state.info === undefined) return undefined;
    if (state.info.status !== "ready") return undefined;
    const trace = state.info.trace;
    if (trace === undefined) return undefined;
    return summarizeTraceValidation(trace.stats, trace.diagnostics);
  });

  const traceSummary = computed(() => {
    const state = traceState();
    if (state === undefined) return "";
    const info = state.info;
    if (info === undefined) return "No trace fetched yet.";
    if (info.status === "loading") return "Loading trace…";
    if (info.status === "error") return `Trace error: ${info.message ?? "unknown error"}`;
    const trace = info.trace;
    if (trace === undefined) return "Trace unavailable.";
    return validationStatsLine(traceValidation());
  });

  const traceCounts = computed(() => validationCountsLine(traceValidation()));

  const traceCodes = computed(() => {
    const validation = traceValidation();
    if (validation === undefined || validation.codes.length === 0) return "";
    return `Server diagnostic codes: ${validation.codes.join(", ")}`;
  });

  return (
    <View class="h-full w-full">
      <View class="w-full flex-row items-center justify-between gap-2 border-b border-border px-3 py-2">
        <Text class="text-sm font-semibold text-foreground">Debug</Text>
        <Text class="text-xs text-muted-foreground">{`Message: ${targetId()}`}</Text>
      </View>
      <Scroll class="flex-1">
        <View class="w-full gap-3 p-3">
          <If
            when={target()}
            else={
              <Text class="text-sm text-muted-foreground">
                Send a message to inspect its raw text, normalized markdown,
                plans, diagnostics, state, logic budgets and gateway trace.
              </Text>
            }
          >
            <DebugSection title="Raw text">
              <Text class="font-mono text-xs text-card-foreground">
                {raw().length > 0 ? raw() : "(empty)"}
              </Text>
            </DebugSection>

            <DebugSection title="Normalized markdown">
              <Text class="font-mono text-xs text-card-foreground">
                {lexed().normalized.length > 0 ? lexed().normalized : "(empty)"}
              </Text>
            </DebugSection>

            <DebugSection title="Plans">
              <Text class="text-xs text-muted-foreground">
                {`Plans: ${plans().length}`}
              </Text>
              <If
                when={plans().length > 0}
                else={<Text class="text-xs text-muted-foreground">(none)</Text>}
              >
                <Each of={plans()} key="index">
                  {(plan) => (
                    <Text class="text-xs text-card-foreground">
                      {`${plan().name} (${plan().key}) · ${plan().kind}`}
                    </Text>
                  )}
                </Each>
              </If>
            </DebugSection>

            <DebugSection title="Diagnostics">
              <Text class="text-xs text-muted-foreground">
                {`Diagnostics: ${diagnostics().length}`}
              </Text>
              <If
                when={diagnosticLines().length > 0}
                else={<Text class="text-xs text-muted-foreground">No diagnostics.</Text>}
              >
                <Each of={diagnosticLines()} key="index">
                  {(line) => (
                    <Text class="text-xs text-card-foreground">{line()}</Text>
                  )}
                </Each>
              </If>
            </DebugSection>

            <DebugSection title="State">
              <Text class="text-xs text-muted-foreground">
                {`State keys: ${stateLines().length}`}
              </Text>
              <If
                when={stateLines().length > 0}
                else={
                  <Text class="text-xs text-muted-foreground">
                    {hasLiveStore()
                      ? "No state keys."
                      : "State not available (compacted answer)."}
                  </Text>
                }
              >
                <Each of={stateLines()} key="index">
                  {(line) => (
                    <Text class="font-mono text-xs text-card-foreground">{line()}</Text>
                  )}
                </Each>
              </If>
            </DebugSection>

            <DebugSection title="Logic and budgets">
              <Text class="text-xs text-muted-foreground">
                {`Logic blocks: ${logic().summary.blocks} · functions: ${logic().summary.functions.length}`}
              </Text>
              <If
                when={logicLines().length > 0}
                else={<Text class="text-xs text-muted-foreground">No logic functions.</Text>}
              >
                <Each of={logicLines()} key="index">
                  {(line) => (
                    <Text class="font-mono text-xs text-card-foreground">{line()}</Text>
                  )}
                </Each>
              </If>
              <If when={logic().summary.compileErrors.length > 0}>
                <Each of={logic().summary.compileErrors} key="index">
                  {(line) => (
                    <Text class="text-xs text-destructive">{line()}</Text>
                  )}
                </Each>
              </If>
              <Text class="text-xs text-muted-foreground">
                {`Configured budgets (limits): ${configuredBudgetText()}`}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {`Observed runtime budget diagnostics: E_LOGIC_BUDGET=${logic().counts.logic} E_CANVAS_BUDGET=${logic().counts.canvas}`}
              </Text>
            </DebugSection>

            <DebugSection title="Gateway trace">
              <If
                when={traceMode() === "gateway"}
                else={
                  <Text class="text-xs text-muted-foreground">
                    Direct mode — no gateway trace.
                  </Text>
                }
              >
                <Text class="text-xs text-muted-foreground">
                  {traceState() !== undefined
                    ? `Trace id: ${traceState()!.id}`
                    : "No trace id yet."}
                </Text>
                <If when={traceState() !== undefined}>
                  <Text class="text-xs text-card-foreground">{traceSummary()}</Text>
                  <Text class="text-xs text-card-foreground">{traceCounts()}</Text>
                  <If when={traceCodes().length > 0}>
                    <Text class="text-xs text-card-foreground">{traceCodes()}</Text>
                  </If>
                  <If
                    when={traceServerDiagnostics().length > 0}
                    else={
                      <Text class="text-xs text-muted-foreground">
                        Server diagnostics: none.
                      </Text>
                    }
                  >
                    <Each of={traceServerDiagnostics()} key="index">
                      {(line) => (
                        <Text class="text-xs text-card-foreground">{line()}</Text>
                      )}
                    </Each>
                  </If>
                </If>
              </If>
            </DebugSection>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
