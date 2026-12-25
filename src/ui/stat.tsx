/**
 * Built-in `Stat` data display component (SPEC §5.3).
 *
 * Shows one large metric with label, unit, delta and hint. Values are read
 * reactively from the evaluated `value` prop or, when bound to a source slot,
 * from the data slot (`{ value }` / scalar). Loading, error and invalid values
 * degrade to stable placeholders and never throw.
 */

import { Text, View, type JSX } from "nsh";

type Tone = "default" | "muted" | "primary" | "destructive";

const TONES: readonly Tone[] = ["default", "muted", "primary", "destructive"];

interface StatProps {
  label?: unknown;
  value?: unknown;
  unit?: unknown;
  delta?: unknown;
  hint?: unknown;
  tone?: unknown;
  data?: unknown;
  id?: unknown;
  state?: unknown;
  key?: unknown;
}

interface ErrorSlot {
  readonly error: string;
}

function isErrorSlot(value: unknown): value is ErrorSlot {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).error === "string"
  );
}

function readData(props: StatProps): unknown {
  if (typeof props.data !== "function") return undefined;
  try {
    return (props.data as () => unknown)();
  } catch {
    return undefined;
  }
}

function isValidValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "boolean") return true;
  return false;
}

function normalizeTone(value: unknown): Tone {
  return typeof value === "string" &&
    (TONES as readonly string[]).indexOf(value) >= 0
    ? (value as Tone)
    : "default";
}

function toneValueClass(tone: Tone): string {
  switch (tone) {
    case "muted":
      return "text-muted-foreground";
    case "primary":
      return "text-primary";
    case "destructive":
      return "text-destructive";
    case "default":
    default:
      return "text-card-foreground";
  }
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function formatValue(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return trimNumber(value);
  }
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  return "—";
}

function formatDelta(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 0) return "0";
    return `${value > 0 ? "+" : "-"}${trimNumber(Math.abs(value))}`;
  }
  if (typeof value === "string" && value.trim().length > 0) return value;
  return "";
}

function deltaToneClass(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 0) return "text-primary";
    if (value < 0) return "text-destructive";
    return "text-muted-foreground";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("+")) return "text-primary";
    if (trimmed.startsWith("-") || trimmed.startsWith("−")) {
      return "text-destructive";
    }
  }
  return "text-muted-foreground";
}

export function StatImpl(props: StatProps): JSX.Element {
  const label = (): string => {
    const raw = props.label;
    return typeof raw === "string" && raw.trim().length > 0
      ? raw
      : "Stat";
  };
  const unit = (): string => {
    const raw = props.unit;
    return typeof raw === "string" ? raw : "";
  };
  const hint = (): string => {
    const raw = props.hint;
    return typeof raw === "string" ? raw : "";
  };
  const tone = (): Tone => normalizeTone(props.tone);
  const testID = (): string | undefined =>
    typeof props.id === "string" && props.id.length > 0 ? props.id : undefined;

  const resolvedValue = (): unknown => {
    const direct = props.value;
    if (isValidValue(direct)) return direct;
    const data = readData(props);
    if (isErrorSlot(data)) return undefined;
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      for (const field of ["value", "y", "count", "amount", "total", "score"]) {
        if (isValidValue(record[field])) return record[field];
      }
    } else if (isValidValue(data)) {
      return data;
    }
    return direct;
  };

  const resolvedDelta = (): unknown => {
    const direct = props.delta;
    if (
      direct !== undefined &&
      direct !== null &&
      !(typeof direct === "string" && direct.trim().length === 0)
    ) {
      return direct;
    }
    const data = readData(props);
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      if (record.delta !== undefined) return record.delta;
    }
    return undefined;
  };

  const stateKind = (): "loading" | "error" | "ready" | "unavailable" => {
    if (isValidValue(resolvedValue())) return "ready";
    const data = readData(props);
    if (isErrorSlot(data)) return "error";
    if (data === undefined) {
      const direct = props.value;
      if (direct === undefined || direct === null) return "loading";
    }
    return "unavailable";
  };

  const body = (): JSX.Element => {
    const kind = stateKind();
    if (kind === "loading") {
      return (
        <View class="gap-2">
          <Text class="text-sm font-medium text-muted-foreground">
            {label()}
          </Text>
          <View class="h-7 w-24 rounded-sm bg-muted animate-pulse motion-reduce:animate-none" />
          <Text class="text-xs text-muted-foreground">Loading…</Text>
        </View>
      );
    }
    if (kind === "error") {
      return (
        <View class="gap-1">
          <Text class="text-sm font-medium text-muted-foreground">
            {label()}
          </Text>
          <View class="flex-row items-baseline gap-1">
            <Text class="text-2xl font-semibold tabular-nums text-destructive">
              —
            </Text>
          </View>
          <Text class="text-xs text-destructive">Unavailable</Text>
          {hint().length > 0 ? (
            <Text class="text-xs text-muted-foreground">{hint()}</Text>
          ) : null}
        </View>
      );
    }
    if (kind === "unavailable") {
      return (
        <View class="gap-1">
          <Text class="text-sm font-medium text-muted-foreground">
            {label()}
          </Text>
          <Text class="text-2xl font-semibold tabular-nums text-muted-foreground">
            —
          </Text>
          {hint().length > 0 ? (
            <Text class="text-xs text-muted-foreground">{hint()}</Text>
          ) : null}
        </View>
      );
    }
    const valueText = formatValue(resolvedValue());
    const unitText = unit();
    const deltaText = formatDelta(resolvedDelta());
    const deltaValue = resolvedDelta();
    return (
      <View class="gap-1">
        <Text class="text-sm font-medium text-muted-foreground">
          {label()}
        </Text>
        <View class="flex-row items-baseline gap-1">
          <Text
            class={`text-2xl font-semibold tabular-nums ${toneValueClass(tone())}`}
          >
            {valueText}
          </Text>
          {unitText.length > 0 ? (
            <Text class="text-sm text-muted-foreground">{unitText}</Text>
          ) : null}
        </View>
        {deltaText.length > 0 ? (
          <Text
            class={`text-sm font-medium ${deltaToneClass(deltaValue)}`}
          >
            {deltaText}
          </Text>
        ) : null}
        {hint().length > 0 ? (
          <Text class="text-xs text-muted-foreground">{hint()}</Text>
        ) : null}
      </View>
    );
  };

  return (
    <View
      testID={testID()}
      class="w-full rounded-(--radius) border border-border bg-card p-3"
    >
      {body()}
    </View>
  );
}
