/**
 * Built-in `Chart` data display component (SPEC §5.3).
 *
 * Wraps `nsh/base/plot` (Plot + Line/Bar/Area/Pie/Dot + Grid/PlotAxis) with
 * tolerant data normalization, chart-* theme token colors, loading/empty/error
 * states and responsive width. No raw colors or model classes reach NSH views.
 */

import { computed, Text, token, View, type JSX } from "nsh";
import {
  Area,
  Bar,
  Dot,
  Grid,
  Line,
  Pie,
  Plot,
  PlotAxis,
} from "nsh/base/plot";

type ChartType = "line" | "bar" | "area" | "pie" | "scatter";

const CHART_TYPES: readonly ChartType[] = [
  "line",
  "bar",
  "area",
  "pie",
  "scatter",
];

const CHART_TOKENS = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
] as const;

interface ChartProps {
  type?: unknown;
  data?: unknown;
  title?: unknown;
  xLabel?: unknown;
  yLabel?: unknown;
  height?: unknown;
  emptyText?: unknown;
  id?: unknown;
  state?: unknown;
  key?: unknown;
}

interface ChartRow {
  label: string;
  x: number;
  y: number;
}

interface ChartSeries {
  name: string;
  rows: ChartRow[];
}

type ChartState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "empty"; type: ChartType }
  | {
      kind: "ready";
      type: ChartType;
      series: ChartSeries[];
      rows: ChartRow[];
      pointCount: number;
    };

function parseChartType(value: unknown): ChartType | undefined {
  return typeof value === "string" &&
    (CHART_TYPES as readonly string[]).indexOf(value) >= 0
    ? (value as ChartType)
    : undefined;
}

function isErrorSlot(value: unknown): value is { error: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).error === "string"
  );
}

function readData(props: ChartProps): unknown {
  if (typeof props.data === "function") {
    try {
      return (props.data as () => unknown)();
    } catch {
      return undefined;
    }
  }
  return props.data;
}

function coerceFinite(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function trimNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

const VALUE_FIELDS = [
  "y",
  "value",
  "count",
  "amount",
  "total",
  "score",
  "points",
  "price",
  "temp",
  "temperature",
  "pace",
  "minutes",
  "revenue",
  "sales",
];

const LABEL_FIELDS = [
  "label",
  "name",
  "category",
  "month",
  "date",
  "day",
  "quarter",
  "period",
  "week",
  "year",
  "title",
  "key",
];

function normalizeRow(item: unknown, index: number): ChartRow | undefined {
  if (typeof item === "number") {
    if (!Number.isFinite(item)) return undefined;
    return { label: String(index), x: index, y: item };
  }
  if (typeof item === "string") {
    const parsed = coerceFinite(item);
    if (parsed === undefined) return undefined;
    return { label: String(index), x: index, y: parsed };
  }
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return undefined;
  }
  const record = item as Record<string, unknown>;
  if (typeof record.error === "string") return undefined;
  let y: number | undefined;
  for (const field of VALUE_FIELDS) {
    const candidate = coerceFinite(record[field]);
    if (candidate !== undefined) {
      y = candidate;
      break;
    }
  }
  if (y === undefined) {
    for (const key of Object.keys(record)) {
      if (key === "x" || key === "index" || key === "id") continue;
      const candidate = coerceFinite(record[key]);
      if (candidate !== undefined) {
        y = candidate;
        break;
      }
    }
  }
  if (y === undefined) return undefined;
  const rawX = coerceFinite(record.x);
  let label = "";
  for (const field of LABEL_FIELDS) {
    const candidate = record[field];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      label = candidate;
      break;
    }
  }
  if (label.length === 0 && typeof record.x === "string" && record.x.length > 0) {
    label = record.x;
  }
  if (label.length === 0) {
    label = rawX !== undefined ? trimNumber(rawX) : String(index);
  }
  return { label, x: rawX !== undefined ? rawX : index, y };
}

function normalizeRows(input: unknown): ChartRow[] {
  if (Array.isArray(input)) {
    const rows: ChartRow[] = [];
    for (let i = 0; i < input.length; i += 1) {
      const row = normalizeRow(input[i], i);
      if (row !== undefined) rows.push(row);
    }
    return rows;
  }
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    if (Array.isArray(record.values)) return normalizeRows(record.values);
    if (Array.isArray(record.data)) return normalizeRows(record.data);
    if (Array.isArray(record.series)) {
      const series = normalizeChartSeries(record.series);
      if (series.length > 0) return series[0].rows;
    }
    const entries = Object.entries(record);
    if (entries.length > 0) {
      const numeric: [string, number][] = [];
      let allNumeric = true;
      for (const [key, value] of entries) {
        if (typeof value === "number" && Number.isFinite(value)) {
          numeric.push([key, value]);
        } else {
          allNumeric = false;
          break;
        }
      }
      if (allNumeric && numeric.length > 0) {
        return numeric.map(([key, value], index) => ({
          label: key,
          x: index,
          y: value,
        }));
      }
    }
  }
  return [];
}

function isSeriesDescriptor(entry: unknown): boolean {
  if (
    entry === null ||
    typeof entry !== "object" ||
    Array.isArray(entry)
  ) {
    return false;
  }
  const record = entry as Record<string, unknown>;
  return Array.isArray(record.data) || Array.isArray(record.values);
}

function normalizeChartSeries(input: unknown): ChartSeries[] {
  if (Array.isArray(input)) {
    if (input.length > 0 && input.every(isSeriesDescriptor)) {
      const result: ChartSeries[] = [];
      for (let i = 0; i < input.length; i += 1) {
        const record = input[i] as Record<string, unknown>;
        const name =
          typeof record.name === "string" && record.name.length > 0
            ? record.name
            : typeof record.label === "string" && record.label.length > 0
              ? record.label
              : `Series ${i + 1}`;
        const rows = normalizeRows(
          Array.isArray(record.data) ? record.data : record.values,
        );
        if (rows.length > 0) result.push({ name, rows });
      }
      return result;
    }
    const rows = normalizeRows(input);
    return rows.length > 0 ? [{ name: "", rows }] : [];
  }
  if (input !== null && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (Array.isArray(record.series)) {
      return normalizeChartSeries(record.series);
    }
    if (
      record.data !== undefined &&
      record.data !== null &&
      typeof record.data === "object"
    ) {
      return normalizeChartSeries(record.data);
    }
    if (Array.isArray(record.values)) {
      return normalizeChartSeries(record.values);
    }
    const rows = normalizeRows(input);
    return rows.length > 0 ? [{ name: "", rows }] : [];
  }
  return [];
}

function chartColor(index: number): string {
  const name = CHART_TOKENS[index % CHART_TOKENS.length];
  return token(name);
}

function chartColors(): string[] {
  return CHART_TOKENS.map((name) => token(name));
}

export function ChartImpl(props: ChartProps): JSX.Element {
  const title = (): string => {
    const raw = props.title;
    return typeof raw === "string" && raw.trim().length > 0 ? raw : "";
  };
  const xLabel = (): string => {
    const raw = props.xLabel;
    return typeof raw === "string" && raw.trim().length > 0 ? raw : "";
  };
  const yLabel = (): string => {
    const raw = props.yLabel;
    return typeof raw === "string" && raw.trim().length > 0 ? raw : "";
  };
  const emptyText = (): string => {
    const raw = props.emptyText;
    return typeof raw === "string" && raw.trim().length > 0
      ? raw
      : "No data";
  };
  const heightValue = (): number => {
    const raw = props.height;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.min(800, Math.max(100, Math.round(raw)));
    }
    return 220;
  };
  const testID = (): string | undefined =>
    typeof props.id === "string" && props.id.length > 0 ? props.id : undefined;

  const chartState = computed<ChartState>(() => {
    const raw = readData(props);
    if (raw === undefined) return { kind: "loading" };
    if (isErrorSlot(raw)) return { kind: "error" };
    const inferredType =
      parseChartType(props.type) ??
      (raw !== null && typeof raw === "object"
        ? parseChartType((raw as Record<string, unknown>).type)
        : undefined) ??
      "line";
    const normalized = normalizeChartSeries(raw);
    // Line and area charts render every normalized series; bar, pie and
    // scatter charts render the primary (first) series.
    const series =
      inferredType === "bar" ||
      inferredType === "scatter" ||
      inferredType === "pie"
        ? normalized.slice(0, 1)
        : normalized;
    const pointCount = series.reduce((sum, entry) => {
      if (inferredType === "pie") {
        return sum + entry.rows.filter((row) => row.y > 0).length;
      }
      return sum + entry.rows.length;
    }, 0);
    if (series.length === 0 || pointCount === 0) {
      return { kind: "empty", type: inferredType };
    }
    return {
      kind: "ready",
      type: inferredType,
      series,
      rows: series[0].rows,
      pointCount,
    };
  });

  const plotLabel = (type: ChartType): string => {
    const heading = title();
    return heading.length > 0
      ? `${heading} (${type} chart)`
      : `${type} chart`;
  };

  const renderMark = (
    type: ChartType,
    serie: ChartSeries,
    index: number,
  ): JSX.Element => {
    const color = chartColor(index);
    if (type === "bar") {
      return (
        <Bar value="y" cornerRadii={4} style={{ fill: color }} />
      );
    }
    if (type === "area") {
      return (
        <>
          <Area
            data={serie.rows}
            y1="y"
            curve="linear"
            style={{ fill: color, opacity: 0.25 }}
          />
          <Line
            data={serie.rows}
            y="y"
            curve="linear"
            style={{ stroke: color, strokeWidth: 2 }}
          />
        </>
      );
    }
    if (type === "scatter") {
      return <Dot value="y" r={4} style={{ fill: color }} />;
    }
    return (
      <Line
        data={serie.rows}
        y="y"
        curve="linear"
        dot={serie.rows.length <= 12}
        dotClass="size-2 rounded-full"
        dotStyle={{ backgroundColor: color }}
        style={{ stroke: color, strokeWidth: 2 }}
      />
    );
  };

  const renderLegend = (state: Extract<ChartState, { kind: "ready" }>): JSX.Element | null => {
    if (state.type === "pie") {
      const visible = state.rows.slice(0, 8);
      const remaining = state.rows.length - visible.length;
      return (
        <View class="flex-row flex-wrap gap-2">
          {visible.map((row, index) => (
            <View class="flex-row items-center gap-1.5">
              <View
                class="size-2.5 rounded-full"
                style={{ backgroundColor: chartColor(index) }}
              />
              <Text class="text-xs text-muted-foreground">
                {`${row.label}: ${trimNumber(row.y)}`}
              </Text>
            </View>
          ))}
          {remaining > 0 ? (
            <Text class="text-xs text-muted-foreground">
              {`+${remaining} more`}
            </Text>
          ) : null}
        </View>
      );
    }
    if (state.series.length <= 1) return null;
    return (
      <View class="flex-row flex-wrap gap-2">
        {state.series.map((serie, index) => (
          <View class="flex-row items-center gap-1.5">
            <View
              class="size-2.5 rounded-full"
              style={{ backgroundColor: chartColor(index) }}
            />
            <Text class="text-xs text-muted-foreground">
              {serie.name.length > 0 ? serie.name : `Series ${index + 1}`}
            </Text>
          </View>
        ))}
      </View>
    );
  };

  const renderPlot = (
    state: Extract<ChartState, { kind: "ready" }>,
  ): JSX.Element => {
    const type = state.type;
    const rows = state.rows;
    const plotTestID = testID();
    const accessibleLabel = plotLabel(type);
    const pointLabel = `${state.pointCount} ${
      state.pointCount === 1 ? "point" : "points"
    }`;
    if (type === "pie") {
      return (
        <View class="w-full" style={{ height: heightValue() }}>
          <Plot
            testID={plotTestID !== undefined ? `${plotTestID}-plot` : undefined}
            data={rows}
            class="h-full w-full"
            accessibilityLabel={accessibleLabel}
            accessibilityValue={{ text: pointLabel }}
            colorScale={{ type: "ordinal", range: chartColors() }}
          >
            <Pie value="y" color={(d: ChartRow) => d.label} />
          </Plot>
        </View>
      );
    }
    const xScale =
      type === "scatter"
        ? ({ type: "linear" } as const)
        : type === "bar"
          ? ({ type: "band", paddingInner: 0.25, paddingOuter: 0.1 } as const)
          : ({ type: "point" } as const);
    const formatBottomTick = (value: number): string | null => {
      if (type === "scatter") return trimNumber(value);
      const index = Math.round(value);
      return rows[index]?.label ?? null;
    };
    return (
      <View class="w-full pb-6" style={{ height: heightValue() + 24 }}>
        <Plot
          testID={plotTestID !== undefined ? `${plotTestID}-plot` : undefined}
          data={rows}
          y="y"
          x={type === "scatter" ? "x" : null}
          xScale={xScale}
          class="h-full w-full"
          accessibilityLabel={accessibleLabel}
          accessibilityValue={{ text: pointLabel }}
        >
          <Grid class="stroke-border" />
          {state.series.map((serie, index) =>
            renderMark(type, serie, index),
          )}
          <PlotAxis
            placement="bottom"
            labelClass="text-xs text-muted-foreground"
            tickClass="w-px h-1.5 bg-border"
            lineClass="h-px bg-border"
            format={(value) => formatBottomTick(value)}
          />
          <PlotAxis
            placement="left"
            labelClass="text-xs text-muted-foreground"
            tickClass="h-px w-1.5 bg-border"
            lineClass="w-px bg-border"
          />
        </Plot>
      </View>
    );
  };

  const body = (): JSX.Element => {
    const state = chartState();
    if (state.kind === "loading") {
      return (
        <View class="gap-2">
          {title().length > 0 ? (
            <Text class="text-sm font-semibold text-card-foreground">
              {title()}
            </Text>
          ) : null}
          <View
            class="w-full animate-pulse rounded-(--radius) bg-muted motion-reduce:animate-none"
            style={{ height: heightValue() }}
          />
          <Text class="text-xs text-muted-foreground">Loading chart…</Text>
        </View>
      );
    }
    if (state.kind === "error") {
      return (
        <View class="gap-2">
          {title().length > 0 ? (
            <Text class="text-sm font-semibold text-card-foreground">
              {title()}
            </Text>
          ) : null}
          <View class="w-full items-center justify-center rounded-(--radius) border border-border bg-muted/40 p-4">
            <Text class="text-sm text-muted-foreground">
              Chart unavailable
            </Text>
          </View>
        </View>
      );
    }
    if (state.kind === "empty") {
      return (
        <View class="gap-2">
          {title().length > 0 ? (
            <Text class="text-sm font-semibold text-card-foreground">
              {title()}
            </Text>
          ) : null}
          <View class="w-full items-center justify-center rounded-(--radius) border border-border bg-muted/40 p-4">
            <Text class="text-sm text-muted-foreground">{emptyText()}</Text>
          </View>
        </View>
      );
    }
    return (
      <View class="gap-2">
        {title().length > 0 ? (
          <Text class="text-sm font-semibold text-card-foreground">
            {title()}
          </Text>
        ) : null}
        {yLabel().length > 0 ? (
          <View class="w-full">
            <Text class="text-left text-xs text-muted-foreground">
              {yLabel()}
            </Text>
          </View>
        ) : null}
        {renderPlot(state)}
        {xLabel().length > 0 ? (
          <View class="w-full items-center">
            <Text class="text-xs text-muted-foreground">{xLabel()}</Text>
          </View>
        ) : null}
        {renderLegend(state)}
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
