/**
 * Dedicated Image Search Early-Trigger scenario panel (SPEC §8.3 scenario 6;
 * IU-035).
 *
 * Rendered in the center pane when the `image-search` scenario is selected.
 * All streaming still flows through ChatScreen -> SessionManager stores; this
 * panel only owns scenario controls (query presets, Run/Stop) and displays
 * live early-trigger timeline metrics plus gateway validation diagnostics.
 */

import {
  computed,
  effect,
  signal,
  Text,
  View,
  type Accessor,
  type JSX,
} from "nsh";
import type { Diagnostic } from "nsh-intelligent-ui";
import {
  computeImageMetrics,
  extractImageSrc,
  findFirstImageSourceTag,
  formatTimelineLine,
  imageStateLabel,
  isAllowedLabImageUrl,
  summarizeLocalDiagnostics,
  summarizeTraceValidation,
  validationCountsLine,
  validationStatsLine,
  type ImageMetrics,
  type ImageTimelineEntry,
  type ValidationSummary,
} from "./image-trace";
import type { SessionManager } from "./session-manager";
import type { ChatMessage, LabMode, TraceInfo } from "./types";
import { LabButton, LabTextField } from "./ui";
import { truncateText } from "./util";

export const IMAGE_PRESET_QUERIES: readonly string[] = Object.freeze([
  "Eiffel Tower",
  "Seattle skyline",
]);

export function imageIdForQuery(query: string): string {
  const normalized = query.trim().toLowerCase();
  if (normalized === "eiffel tower") return "eiffel";
  const slug = normalized
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (slug.length === 0) return "image";
  return /^[a-z_]/.test(slug) ? slug : `img-${slug}`;
}

function escapeJsxString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "");
}

/**
 * Scenario-6 prompt: one-line heading, then the Image source tag immediately
 * (no paragraph before it), then ~12–14 detailed sentences (~200+ words) of
 * trailing analysis so real image-search latency has time to land its patch
 * before `answer.done`.
 */
export function buildImageScenarioPrompt(query: string): string {
  const trimmed = query.trim().length > 0 ? query.trim() : "Eiffel Tower";
  const id = imageIdForQuery(trimmed);
  const jsQuery = escapeJsxString(trimmed);
  const alt = escapeAttr(trimmed);
  return [
    `Find an image of ${trimmed} for me.`,
    `Start with a one-line heading, then IMMEDIATELY emit <Image id="${id}" source="image.search" args={{ query: "${jsQuery}" }} alt="${alt}" aspect={16 / 9} fit="cover" /> on its own line with NO paragraph before it.`,
    "The args must be the simple query string (query, not q or a complex object) and the id must be explicit.",
    `After the tag, write 12–14 detailed sentences (roughly 200+ words) about ${trimmed}, covering its history, construction, engineering, visitors, and cultural significance, so the image search tool has time to return its patch before the answer finishes.`,
  ].join(" ");
}

export interface ImageScenarioPanelProps {
  manager: SessionManager;
  messageId: Accessor<string | null>;
  entries: Accessor<ImageTimelineEntry[]>;
  allowedHosts: readonly string[];
  mode: Accessor<LabMode>;
  query: Accessor<string>;
  onQueryChange: (value: string) => void;
  onRun: () => void;
  onStop: () => void;
  streaming: Accessor<boolean>;
  onOpenDebug: () => void;
  startedAt?: (messageId: string | null) => number | undefined;
}

interface ClientPatchInfo {
  messageId: string;
  key: string;
  t: number;
  kind: "data" | "error";
  src?: string;
  error?: string;
}

function targetImageMessage(
  manager: SessionManager,
  preferredId: string | null,
): ChatMessage | undefined {
  const list = manager.messages();
  if (preferredId !== null) {
    for (const message of list) {
      if (
        message.id === preferredId &&
        message.role === "assistant" &&
        message.scenarioId === "image-search"
      ) {
        return message;
      }
    }
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (message.role === "assistant" && message.scenarioId === "image-search") {
      return message;
    }
  }
  return undefined;
}

/**
 * Pure mapping from trace state + validation summary to panel server lines.
 * Covers ready/loading/error states so a failed trace fetch never leaves the
 * panel stuck on "pending (no trace yet)".
 */
export function serverStatusLines(
  validation: ValidationSummary | undefined,
  info: TraceInfo | undefined,
): string[] {
  if (info !== undefined && info.status === "error") {
    const raw =
      typeof info.message === "string" && info.message.trim().length > 0
        ? info.message
        : "trace request failed";
    const reason = truncateText(raw.replace(/\s+/g, " ").trim(), 120);
    return [
      `Server validation: unavailable (${reason})`,
      "Server diagnostics: unavailable (local diagnostics still shown)",
      "Server diagnostic codes: unavailable",
    ];
  }
  if (validation !== undefined) {
    const lines: string[] = [
      validationStatsLine(validation),
      validationCountsLine(validation),
      validation.codes.length > 0
        ? `Server diagnostic codes: ${validation.codes.join(", ")}`
        : "Server diagnostic codes: none",
    ];
    for (const diagnostic of validation.diagnostics) {
      lines.push(
        `${diagnostic.severity} ${diagnostic.code} — ${diagnostic.message}`,
      );
    }
    return lines;
  }
  if (info !== undefined && info.status === "loading") {
    return [
      "Server validation: pending (trace loading…)",
      "Server diagnostics: pending",
      "Server diagnostic codes: pending",
    ];
  }
  if (info !== undefined && info.status === "ready") {
    return [
      "Server validation: unavailable (no stats recorded)",
      "Server diagnostics: unavailable (local diagnostics still shown)",
      "Server diagnostic codes: unavailable",
    ];
  }
  return [
    "Server validation: pending (no trace yet)",
    "Server diagnostics: pending",
    "Server diagnostic codes: pending",
  ];
}

function localDiagnosticsFor(
  manager: SessionManager,
  message: ChatMessage | undefined,
): Diagnostic[] {
  if (message === undefined) return [];
  const store = manager.getStore(message.id);
  if (store !== undefined) return store.diagnostics();
  const compacted = manager.getCompacted(message.id);
  return compacted !== undefined ? compacted.diagnostics : [];
}

export function ImageScenarioPanel(props: ImageScenarioPanelProps): JSX.Element {
  const detailsOpen = signal(false);
  const clientPatch = signal<ClientPatchInfo | undefined>(undefined);

  const message = computed(() =>
    targetImageMessage(props.manager, props.messageId()),
  );

  const traceInfo = computed<TraceInfo | undefined>(() => {
    props.manager.traceVersion();
    const target = message();
    if (target === undefined) return undefined;
    return props.manager.getTraceInfo(target.id);
  });

  const localValidation = computed<ValidationSummary>(() => {
    props.manager.diagnosticVersion();
    props.manager.messages();
    return summarizeLocalDiagnostics(localDiagnosticsFor(props.manager, message()));
  });

  const serverValidation = computed<ValidationSummary | undefined>(() => {
    const info = traceInfo();
    if (info === undefined || info.status !== "ready") return undefined;
    const trace = info.trace;
    if (trace === undefined) return undefined;
    if (trace.stats === undefined && trace.diagnostics.length === 0) {
      return undefined;
    }
    return summarizeTraceValidation(trace.stats, trace.diagnostics);
  });

  const rawText = computed<string>(() => {
    const target = message();
    if (target === undefined) return "";
    const store = props.manager.getStore(target.id);
    if (store !== undefined) return store.text();
    const compacted = props.manager.getCompacted(target.id);
    return compacted !== undefined ? compacted.text : target.text;
  });

  const tagKey = computed<string | undefined>(() => {
    const match = findFirstImageSourceTag(rawText());
    return match?.id;
  });

  // Direct-mode client source patches are store writes (not answer.patch
  // frames). Observe the target data slot reactively and record its arrival
  // time so the timeline/state stay honest in both modes.
  effect(() => {
    const target = message();
    if (target === undefined) return;
    const store = props.manager.getStore(target.id);
    if (store === undefined) return;
    const key = tagKey();
    if (key === undefined) return;
    const error = store.getDataError(key);
    const data = store.getData(key);
    if (error === undefined && data === undefined) return;
    const existing = clientPatch();
    if (existing !== undefined && existing.messageId === target.id && existing.key === key) {
      return;
    }
    const started = props.startedAt !== undefined ? props.startedAt(target.id) : undefined;
    const t =
      started !== undefined
        ? Math.max(0, Math.round(Date.now() - started))
        : 0;
    if (error !== undefined) {
      clientPatch.set({ messageId: target.id, key, t, kind: "error", error });
      return;
    }
    const src = extractImageSrc(data);
    clientPatch.set({
      messageId: target.id,
      key,
      t,
      kind: "data",
      ...(src !== undefined ? { src } : {}),
    });
  });

  const metrics = computed<ImageMetrics>(() => {
    const info = traceInfo();
    const live = props.entries();
    const traceEntries =
      info !== undefined &&
      info.status === "ready" &&
      info.trace !== undefined &&
      Array.isArray(info.trace.entries) &&
      info.trace.entries.length > 0
        ? info.trace.entries
        : undefined;
    const validation = serverValidation() ?? localValidation();
    const base = computeImageMetrics(traceEntries ?? live, {
      allowedHosts: props.allowedHosts,
      validation,
    });
    const patch = clientPatch();
    const target = message();
    if (
      base.tPatchMs === undefined &&
      patch !== undefined &&
      target !== undefined &&
      patch.messageId === target.id &&
      (base.tagId === undefined || patch.key === base.tagId)
    ) {
      const allowed =
        patch.src !== undefined
          ? isAllowedLabImageUrl(patch.src, props.allowedHosts)
          : undefined;
      let host: string | undefined;
      if (patch.src !== undefined) {
        try {
          host = new URL(patch.src).hostname.toLowerCase();
        } catch {
          host = undefined;
        }
      }
      const imageState: ImageMetrics["imageState"] =
        patch.kind === "error"
          ? "error"
          : patch.src === undefined
            ? "error"
            : allowed === true
              ? "image"
              : "blocked";
      const leadMs =
        base.tDoneMs !== undefined ? base.tDoneMs - patch.t : undefined;
      return {
        ...base,
        tPatchMs: patch.t,
        ...(leadMs !== undefined ? { leadMs } : {}),
        patchBeforeDone:
          base.tDoneMs !== undefined ? patch.t <= base.tDoneMs : false,
        patchKey: patch.key,
        patchKind: patch.kind,
        ...(patch.error !== undefined ? { patchError: patch.error } : {}),
        ...(patch.src !== undefined ? { imageSrc: patch.src } : {}),
        ...(host !== undefined ? { imageHost: host } : {}),
        ...(allowed !== undefined ? { srcAllowed: allowed } : {}),
        imageState,
      };
    }
    return base;
  });

  const timelineLines = computed<string[]>(() => {
    const value = metrics();
    const lines: string[] = [
      formatTimelineLine("Tag closed", value.tTagMs),
      value.tPatchMs !== undefined
        ? `Patch arrived: t=${value.tPatchMs} ms${
            value.patchKey !== undefined ? ` (key=${value.patchKey})` : ""
          }`
        : "Patch arrived: waiting",
      formatTimelineLine("Answer done", value.tDoneMs),
      value.leadMs !== undefined
        ? `Lead time: ${value.leadMs} ms (patch before done: ${
            value.patchBeforeDone ? "yes" : "no"
          })`
        : `Lead time: pending (patch before done: ${
            value.patchBeforeDone ? "yes" : "no"
          })`,
    ];
    return lines;
  });

  const serverLines = computed<string[]>(() =>
    serverStatusLines(serverValidation(), traceInfo()),
  );

  const localLines = computed<string[]>(() => {
    const validation = localValidation();
    const lines: string[] = [
      `Local diagnostics: E=${validation.errorCount} W=${validation.warningCount} I=${validation.infoCount}`,
    ];
    if (validation.codes.length > 0) {
      lines.push(`Local diagnostic codes: ${validation.codes.join(", ")}`);
      for (const diagnostic of validation.diagnostics) {
        lines.push(
          `${diagnostic.severity} ${diagnostic.code} — ${diagnostic.message}`,
        );
      }
    } else {
      lines.push("Local diagnostic codes: none");
    }
    return lines;
  });

  const stateLabel = computed(() => imageStateLabel(metrics().imageState));

  const imageStateTestID = computed(() => {
    const state = metrics().imageState;
    return `image-state-${state}`;
  });

  return (
    <View
      testID="image-lab-panel"
      class="w-full gap-2 border-b border-border bg-card p-3"
    >
      <View class="w-full flex-row flex-wrap items-center justify-between gap-2">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">
            Image search early trigger
          </Text>
          <Text class="text-xs text-muted-foreground">
            {`Mode: ${props.mode()} · Tag closes early, patch arrives before answer.done`}
          </Text>
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <LabButton
            label="Open debug"
            accessibilityLabel="Open debug"
            tone="ghost"
            onPress={props.onOpenDebug}
          />
          <LabButton
            label="Details"
            accessibilityLabel="Image details"
            tone="ghost"
            expanded={detailsOpen()}
            onPress={() => detailsOpen.update((value) => !value)}
          />
        </View>
      </View>

      <View class="w-full flex-row flex-wrap items-end gap-2">
        <View style={{ width: 240 }}>
          <LabTextField
            label="Image query"
            accessibilityLabel="Image query"
            value={props.query()}
            placeholder="Eiffel Tower"
            onChange={props.onQueryChange}
          />
        </View>
        <LabButton
          label="Eiffel Tower"
          accessibilityLabel="Preset: Eiffel Tower"
          tone="secondary"
          onPress={() => props.onQueryChange("Eiffel Tower")}
        />
        <LabButton
          label="Seattle skyline"
          accessibilityLabel="Preset: Seattle skyline"
          tone="secondary"
          onPress={() => props.onQueryChange("Seattle skyline")}
        />
        <LabButton
          label="Run Image Search"
          accessibilityLabel="Run Image Search"
          tone="primary"
          disabled={props.streaming() || props.query().trim().length === 0}
          onPress={props.onRun}
        />
        <LabButton
          label="Stop search"
          accessibilityLabel="Stop image search"
          tone="secondary"
          disabled={!props.streaming()}
          onPress={props.onStop}
        />
      </View>

      <If when={message() === undefined}>
        <Text testID="image-empty-state" class="text-xs text-muted-foreground">
          No image run yet — press Run Image Search to start.
        </Text>
      </If>

      <View
        testID="image-timeline"
        class="w-full flex-row flex-wrap items-center gap-2 rounded-(--radius) border border-border bg-muted px-3 py-2"
      >
        <Each of={timelineLines()} key="index">
          {(line) => (
            <Text class="text-xs text-card-foreground">{line()}</Text>
          )}
        </Each>
        <Text testID="image-state-line" class="text-xs font-medium text-foreground">
          {`Image state: ${stateLabel()}`}
        </Text>
        <Text testID={imageStateTestID()} class="text-xs text-muted-foreground">
          {`state=${metrics().imageState}`}
        </Text>
      </View>

      <View
        testID="image-validation"
        class="w-full gap-0.5 rounded-(--radius) border border-border bg-background px-3 py-2"
      >
        <Each of={serverLines()} key="index">
          {(line) => (
            <Text class="text-xs text-card-foreground">{line()}</Text>
          )}
        </Each>
        <Each of={localLines()} key="index">
          {(line) => (
            <Text class="text-xs text-muted-foreground">{line()}</Text>
          )}
        </Each>
      </View>

      <If when={detailsOpen()}>
        <View class="w-full gap-1 rounded-(--radius) border border-border bg-muted p-2">
          <Text class="text-xs font-medium text-foreground">Raw answer</Text>
          <Text class="font-mono text-xs text-muted-foreground">
            {rawText().length > 0 ? rawText() : "(empty)"}
          </Text>
          <Text class="text-xs font-medium text-foreground">
            {`Target: ${message() !== undefined ? message()!.id : "none"} · ${
              metrics().tagId ?? "no tag"
            } · ${metrics().patchKind} · ${metrics().imageSrc ?? "no src"}`}
          </Text>
        </View>
      </If>
    </View>
  );
}
