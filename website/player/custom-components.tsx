/**
 * Custom host domain component for the custom-components demo page.
 * Shows `defineComponentSpec` + `impl` registration and `source` slot binding.
 */

import { Text, View, type JSX } from "nsh";
import type { HostComponentImpl } from "nsh-intelligent-ui";
import { stockQuoteSpec } from "../shared/stock-spec";

export { stockQuoteSpec };

interface StockQuoteSlot {
  symbol?: unknown;
  price?: unknown;
  changePercent?: unknown;
  change?: unknown;
  currency?: unknown;
  error?: unknown;
}

export const StockQuoteImpl: HostComponentImpl = (props) => {
  const symbol = (): string =>
    typeof props.symbol === "string" ? (props.symbol as string) : "—";
  const currency = (): string =>
    typeof props.currency === "string" ? (props.currency as string) : "USD";
  const note = (): string => (typeof props.note === "string" ? (props.note as string) : "");
  const slot = (): StockQuoteSlot | undefined => {
    if (typeof props.data !== "function") return undefined;
    const value = (props.data as () => unknown)();
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as StockQuoteSlot)
      : undefined;
  };
  const price = (): number | undefined => {
    const raw = slot()?.price;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  };
  const change = (): number | undefined => {
    const s = slot();
    const raw = s?.changePercent ?? s?.change;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  };
  const errorText = (): string | undefined => {
    const err = slot()?.error;
    return typeof err === "string" ? err : undefined;
  };
  const changeLabel = (): string => {
    const c = change();
    if (c === undefined) return "";
    return `${c >= 0 ? "+" : ""}${c.toFixed(2)}% today`;
  };

  return (
    <View class="w-full gap-1.5 rounded-(--radius) border border-border bg-card p-3">
      <View class="w-full flex-row items-center justify-between">
        <Text class="text-xs font-medium text-muted-foreground">{`${symbol()} · HOST WIDGET`}</Text>
        <Text class="text-xs text-primary">{currency()}</Text>
      </View>
      {errorText() !== undefined ? (
        <Text class="text-sm text-destructive">{errorText() ?? ""}</Text>
      ) : price() === undefined ? (
        <Text class="text-sm text-muted-foreground">Loading quote from quote.lookup…</Text>
      ) : (
        <Text class="text-xl font-semibold text-card-foreground">
          {`${price()!.toFixed(2)} ${currency()}`}
        </Text>
      )}
      {change() !== undefined ? (
        <Text class={change()! >= 0 ? "text-sm text-primary" : "text-sm text-destructive"}>
          {changeLabel()}
        </Text>
      ) : null}
      {note().length > 0 ? <Text class="text-xs text-muted-foreground">{note()}</Text> : null}
    </View>
  ) as JSX.Element;
};

export const CUSTOM_HOST_COMPONENTS = {
  StockQuote: { spec: stockQuoteSpec, impl: StockQuoteImpl },
};
