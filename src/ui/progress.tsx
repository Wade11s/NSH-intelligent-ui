/**
 * Built-in `Progress` data display component (SPEC §5.3).
 *
 * Wraps `nsh/base` `Progress` (which owns the progressbar role, 0-100 range
 * and value for assistive technologies) and adds a label row, percent/raw
 * readout, clamping and semantic tone colors.
 */

import { Text, View, type JSX } from "nsh";
import { Progress as BaseProgress } from "nsh/base";

type Tone = "default" | "muted" | "primary" | "destructive";

const TONES: readonly Tone[] = ["default", "muted", "primary", "destructive"];

interface ProgressProps {
  label?: unknown;
  value?: unknown;
  max?: unknown;
  showValue?: unknown;
  tone?: unknown;
  data?: unknown;
  id?: unknown;
  state?: unknown;
  key?: unknown;
}

function isErrorSlot(value: unknown): value is { error: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).error === "string"
  );
}

function readData(props: ProgressProps): unknown {
  if (typeof props.data !== "function") return undefined;
  try {
    return (props.data as () => unknown)();
  } catch {
    return undefined;
  }
}

function normalizeTone(value: unknown): Tone {
  return typeof value === "string" &&
    (TONES as readonly string[]).indexOf(value) >= 0
    ? (value as Tone)
    : "primary";
}

function indicatorToneClass(tone: Tone): string {
  switch (tone) {
    case "default":
      return "bg-foreground";
    case "muted":
      return "bg-muted-foreground";
    case "destructive":
      return "bg-destructive";
    case "primary":
    default:
      return "bg-primary";
  }
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function ProgressImpl(props: ProgressProps): JSX.Element {
  const label = (): string => {
    const raw = props.label;
    return typeof raw === "string" ? raw : "";
  };
  const testID = (): string | undefined =>
    typeof props.id === "string" && props.id.length > 0 ? props.id : undefined;
  const showValue = (): boolean => props.showValue !== false;
  const tone = (): Tone => normalizeTone(props.tone);
  const maxValue = (): number => {
    const raw = props.max;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
    return 1;
  };

  const pickValueField = (value: unknown): unknown => {
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const record = value as Record<string, unknown>;
      for (const field of ["value", "y", "count", "amount", "total"]) {
        if (record[field] !== undefined) return record[field];
      }
    }
    return undefined;
  };

  const rawValue = (): unknown => {
    const direct = props.value;
    if (direct !== undefined && direct !== null) {
      if (typeof direct === "number" || typeof direct === "string") {
        return direct;
      }
      if (typeof direct === "object") {
        const field = pickValueField(direct);
        return field !== undefined ? field : direct;
      }
      return direct;
    }
    const data = readData(props);
    if (data === undefined) return undefined;
    if (isErrorSlot(data)) return undefined;
    if (typeof data === "number" || typeof data === "string") return data;
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const field = pickValueField(data);
      return field !== undefined ? field : data;
    }
    return data;
  };

  const stateKind = (): "loading" | "error" | "ready" | "unavailable" => {
    const data = readData(props);
    if (isErrorSlot(data)) return "error";
    const raw = rawValue();
    if (raw === undefined || raw === null) {
      if (data === undefined) return "loading";
      return "unavailable";
    }
    if (typeof raw === "number") return "ready";
    if (typeof raw === "string") {
      if (raw.trim().length === 0) return "unavailable";
      return coerceNumber(raw) !== undefined ? "ready" : "unavailable";
    }
    return "unavailable";
  };

  const valueNumber = (): number => {
    const raw = rawValue();
    const parsed = coerceNumber(raw);
    const max = maxValue();
    return clamp(parsed === undefined ? 0 : parsed, 0, max);
  };

  const percent = (): number => {
    const max = maxValue();
    return clamp((valueNumber() / max) * 100, 0, 100);
  };

  const formatted = (): string => {
    const max = maxValue();
    if (max === 1 || max === 100) return `${trimNumber(percent())}%`;
    return `${trimNumber(valueNumber())} / ${trimNumber(max)}`;
  };

  const accessibilityName = (): string =>
    label().trim().length > 0 ? label() : "Progress";

  const body = (): JSX.Element => {
    const kind = stateKind();
    const trackClass = "h-2 w-full overflow-hidden rounded-full bg-muted";
    if (kind === "loading") {
      return (
        <View class="w-full gap-1.5">
          {label().length > 0 ? (
            <Text class="text-sm font-medium text-foreground">{label()}</Text>
          ) : null}
          <BaseProgress
            indeterminate
            class="w-full"
            accessibilityLabel={accessibilityName()}
            trackClass={trackClass}
            indicatorClass={`h-2 w-1/3 rounded-full ${indicatorToneClass(tone())} animate-pulse motion-reduce:animate-none`}
          />
          <Text class="text-xs text-muted-foreground">Loading…</Text>
        </View>
      );
    }
    if (kind === "error" || kind === "unavailable") {
      return (
        <View class="w-full gap-1.5">
          {label().length > 0 ? (
            <Text class="text-sm font-medium text-foreground">{label()}</Text>
          ) : null}
          <View class="w-full items-center justify-center rounded-(--radius) border border-border bg-muted/40 p-3">
            <Text
              class={
                kind === "error"
                  ? "text-sm text-destructive"
                  : "text-sm text-muted-foreground"
              }
            >
              Unavailable
            </Text>
          </View>
        </View>
      );
    }
    return (
      <View class="w-full gap-1.5">
        {label().length > 0 || showValue() ? (
          <View class="flex-row items-center justify-between gap-2">
            {label().length > 0 ? (
              <Text class="text-sm font-medium text-foreground">{label()}</Text>
            ) : null}
            {showValue() ? (
              <Text class="ml-auto text-sm tabular-nums text-muted-foreground">
                {formatted()}
              </Text>
            ) : null}
          </View>
        ) : null}
        <BaseProgress
          value={percent()}
          class="w-full"
          accessibilityLabel={accessibilityName()}
          accessibilityValue={{
            min: 0,
            max: 100,
            now: percent(),
            text: formatted(),
          }}
          trackClass={trackClass}
          indicatorClass={`h-2 rounded-full ${indicatorToneClass(tone())}`}
        />
      </View>
    );
  };

  return (
    <View testID={testID()} class="w-full">
      {body()}
    </View>
  );
}
