/**
 * Built-in `Diff` data display component (SPEC §5.3, P0 required).
 *
 * Wraps `nsh/base` `DiffView` with semantic theme colors, soft wrapping for
 * narrow widths, loading/error placeholders and missing-value defaults.
 */

import { Text, View, type JSX } from "nsh";
import { DiffView } from "nsh/base";

type DiffMode = "unified" | "split";

interface DiffProps {
  before?: unknown;
  after?: unknown;
  mode?: unknown;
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

function readData(props: DiffProps): unknown {
  if (typeof props.data !== "function") return undefined;
  try {
    return (props.data as () => unknown)();
  } catch {
    return undefined;
  }
}

function resolveText(
  direct: unknown,
  field: "before" | "after",
  data: unknown,
): string {
  if (typeof direct === "string") return direct;
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    const value = record[field];
    if (typeof value === "string") return value;
  }
  return "";
}

export function DiffImpl(props: DiffProps): JSX.Element {
  const testID = (): string | undefined =>
    typeof props.id === "string" && props.id.length > 0 ? props.id : undefined;
  const mode = (): DiffMode => (props.mode === "split" ? "split" : "unified");

  const stateKind = (): "loading" | "error" | "ready" => {
    const before = props.before;
    const after = props.after;
    if (typeof before === "string" || typeof after === "string") return "ready";
    const data = readData(props);
    if (isErrorSlot(data)) return "error";
    if (data === undefined) return "loading";
    return "ready";
  };

  const body = (): JSX.Element => {
    const kind = stateKind();
    if (kind === "loading") {
      return (
        <View class="gap-2 p-3">
          <View class="h-4 w-2/3 rounded-sm bg-muted animate-pulse motion-reduce:animate-none" />
          <View class="h-4 w-1/2 rounded-sm bg-muted animate-pulse motion-reduce:animate-none" />
          <Text class="text-xs text-muted-foreground">Loading diff…</Text>
        </View>
      );
    }
    if (kind === "error") {
      return (
        <View class="items-center justify-center p-4">
          <Text class="text-sm text-muted-foreground">Diff unavailable</Text>
        </View>
      );
    }
    const data = readData(props);
    const before = resolveText(props.before, "before", data);
    const after = resolveText(props.after, "after", data);
    return (
      <DiffView
        oldValue={before}
        newValue={after}
        layout={mode()}
        softWrap
        expandAll
        class="w-full"
        classes={{
          lineNumber: "text-muted-foreground",
          lineNumberAdded: "text-primary",
          lineNumberDeleted: "text-destructive",
          lineAdded: "bg-primary/10",
          lineDeleted: "bg-destructive/10",
          wordAdded: "bg-primary/20",
          wordDeleted: "bg-destructive/20",
          filler: "bg-muted/30",
          separator: "bg-muted text-muted-foreground",
          indicatorAdded: "bg-primary",
          indicatorDeleted: "bg-destructive",
        }}
      />
    );
  };

  return (
    <View
      testID={testID()}
      class="w-full overflow-hidden rounded-(--radius) border border-border bg-card"
    >
      {body()}
    </View>
  );
}
