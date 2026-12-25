/**
 * Host domain component implementation (SPEC §3.7, §8.2): `WeatherCard`.
 *
 * Wraps tokenized `View`/`Text` only, reads literal props with `data` fallback
 * from the node slot, and degrades to loading/error placeholders.
 */

import { Text, View, type JSX } from "nsh";
import { weatherCardSpec } from "./domain-spec";
import { wmoLabel } from "./weather";

interface WeatherCardProps {
  city?: unknown;
  temperature?: unknown;
  unit?: unknown;
  humidity?: unknown;
  wind?: unknown;
  condition?: unknown;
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

function readData(props: WeatherCardProps): unknown {
  if (typeof props.data !== "function") return undefined;
  try {
    return (props.data as () => unknown)();
  } catch {
    return undefined;
  }
}

function dataRecord(props: WeatherCardProps): Record<string, unknown> | undefined {
  const data = readData(props);
  if (
    data === null ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    isErrorSlot(data)
  ) {
    return undefined;
  }
  return data as Record<string, unknown>;
}

function numberText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.round(value * 10) / 10);
  }
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  return "";
}

export function WeatherCardImpl(props: WeatherCardProps): JSX.Element {
  const city = (): string => {
    const direct = props.city;
    if (typeof direct === "string" && direct.trim().length > 0) {
      return direct;
    }
    const record = dataRecord(props);
    if (record !== undefined && typeof record.city === "string") {
      return record.city;
    }
    return "Weather";
  };

  const unit = (): string => {
    const direct = props.unit;
    return typeof direct === "string" ? direct : "°C";
  };

  const temperature = (): number | undefined => {
    if (typeof props.temperature === "number" && Number.isFinite(props.temperature)) {
      return props.temperature;
    }
    const record = dataRecord(props);
    if (record !== undefined) {
      for (const field of ["temperatureC", "value", "temperature"]) {
        const raw = record[field];
        if (typeof raw === "number" && Number.isFinite(raw)) return raw;
      }
    }
    return undefined;
  };

  const humidity = (): number | undefined => {
    if (typeof props.humidity === "number" && Number.isFinite(props.humidity)) {
      return props.humidity;
    }
    const record = dataRecord(props);
    const raw = record !== undefined ? record.humidity : undefined;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  };

  const wind = (): number | undefined => {
    if (typeof props.wind === "number" && Number.isFinite(props.wind)) {
      return props.wind;
    }
    const record = dataRecord(props);
    if (record !== undefined) {
      for (const field of ["windKmh", "wind"]) {
        const raw = record[field];
        if (typeof raw === "number" && Number.isFinite(raw)) return raw;
      }
    }
    return undefined;
  };

  const condition = (): string => {
    if (typeof props.condition === "string" && props.condition.trim().length > 0) {
      return props.condition;
    }
    const record = dataRecord(props);
    if (record !== undefined) {
      if (typeof record.condition === "string" && record.condition.trim().length > 0) {
        return record.condition;
      }
      const label = wmoLabel(record.weatherCode);
      if (label.length > 0) return label;
    }
    return "";
  };

  const errorText = (): string | undefined => {
    const data = readData(props);
    return isErrorSlot(data) ? data.error : undefined;
  };

  const stateKind = (): "error" | "loading" | "ready" => {
    if (errorText() !== undefined) return "error";
    if (temperature() !== undefined) return "ready";
    if (readData(props) === undefined) return "loading";
    return "ready";
  };

  const tempText = (): string => {
    const value = temperature();
    if (value === undefined) return "—";
    return `${numberText(value)}${unit()}`;
  };

  const details = (): string => {
    const parts: string[] = [];
    const humid = humidity();
    if (humid !== undefined) parts.push(`Humidity ${numberText(humid)}%`);
    const windValue = wind();
    if (windValue !== undefined) parts.push(`Wind ${numberText(windValue)} km/h`);
    const cond = condition();
    if (cond.length > 0) parts.push(cond);
    return parts.join(" · ");
  };

  const testID = (): string | undefined => {
    const id = props.id;
    return typeof id === "string" && id.length > 0 ? `weather-${id}` : undefined;
  };

  const body = (): JSX.Element => {
    const kind = stateKind();
    if (kind === "error") {
      return (
        <View
          testID={testID()}
          class="w-full gap-1 rounded-(--radius) border border-border bg-muted p-3"
        >
          <Text class="text-sm font-semibold text-foreground">{city()}</Text>
          <Text class="text-xs text-muted-foreground">
            {`Weather unavailable: ${errorText() ?? "unknown error"}`}
          </Text>
        </View>
      );
    }
    if (kind === "loading") {
      return (
        <View
          testID={testID()}
          class="w-full gap-2 rounded-(--radius) border border-border bg-card p-3"
        >
          <Text class="text-sm font-semibold text-card-foreground">{city()}</Text>
          <View class="h-4 w-1/3 rounded-sm bg-muted animate-pulse motion-reduce:animate-none" />
          <Text class="text-xs text-muted-foreground">Loading weather…</Text>
        </View>
      );
    }
    const detail = details();
    return (
      <View
        testID={testID()}
        class="w-full gap-1 rounded-(--radius) border border-border bg-card p-3"
      >
        <View class="w-full flex-row items-center justify-between gap-2">
          <Text class="text-sm font-semibold text-card-foreground">{city()}</Text>
          <Text class="text-xl font-semibold text-card-foreground">{tempText()}</Text>
        </View>
        {detail.length > 0 ? (
          <Text class="text-xs text-muted-foreground">{detail}</Text>
        ) : (
          <Text class="text-xs text-muted-foreground">Current conditions</Text>
        )}
      </View>
    );
  };

  return body();
}

/** Registration map passed to `<IntelligentAnswer components={...} />`. */
export const LAB_COMPONENTS = {
  WeatherCard: { spec: weatherCardSpec, impl: WeatherCardImpl },
};
