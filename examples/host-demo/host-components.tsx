/**
 * Host domain component registered alongside the 16 built-in components.
 *
 * StockQuote is declared with `defineComponentSpec` (prop allowlist flowed
 * into the prompt builder and checkAnswer) and implemented with semantic
 * theme tokens only. It reads explicit `price`/`change` props or a bound data
 * slot (`data` runtime prop, e.g. from a gateway `answer.patch`).
 */

import { Text, View, type JSX } from "nsh";
import { defineComponentSpec } from "nsh-intelligent-ui";

export const stockQuoteSpec = defineComponentSpec({
  name: "StockQuote",
  summary:
    "Host domain quote card showing a ticker, latest price and daily change.",
  props: {
    symbol: {
      type: "string",
      required: true,
      description: "Ticker symbol such as ACME.",
    },
    price: {
      type: "number",
      description: "Latest price in currency units (optional when data is bound).",
    },
    change: {
      type: "number",
      description: "Daily change percent (positive or negative).",
    },
    currency: {
      type: "enum",
      enum: ["USD", "EUR", "GBP"],
      default: "USD",
      description: "Display currency code.",
    },
    note: {
      type: "string",
      description: "Optional note shown under the change line.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<StockQuote symbol="ACME" price={state.quote ? state.quote.price : 0} change={state.quote ? state.quote.changePercent : 0} currency="USD" />',
  ],
});

interface StockQuoteProps {
  symbol?: unknown;
  price?: unknown;
  change?: unknown;
  currency?: unknown;
  note?: unknown;
  data?: () => unknown;
}

interface ResolvedQuote {
  symbol: string;
  price?: number;
  change: number;
  currency: string;
  note: string;
}

function readSlot(props: StockQuoteProps): Record<string, unknown> | undefined {
  if (typeof props.data !== "function") return undefined;
  try {
    const value = props.data();
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveQuote(props: StockQuoteProps): ResolvedQuote {
  const slot = readSlot(props);
  const symbol =
    typeof props.symbol === "string" && props.symbol.trim().length > 0
      ? props.symbol.trim()
      : typeof slot?.symbol === "string"
        ? slot.symbol
        : "—";
  const directPrice =
    typeof props.price === "number" && Number.isFinite(props.price) && props.price > 0
      ? props.price
      : undefined;
  const slotPrice =
    slot !== undefined &&
    typeof slot.price === "number" &&
    Number.isFinite(slot.price) &&
    slot.price > 0
      ? slot.price
      : undefined;
  const directChange =
    typeof props.change === "number" && Number.isFinite(props.change)
      ? props.change
      : undefined;
  const slotChange =
    slot !== undefined &&
    typeof slot.changePercent === "number" &&
    Number.isFinite(slot.changePercent)
      ? slot.changePercent
      : undefined;
  const currency =
    typeof props.currency === "string" && props.currency.length > 0
      ? props.currency
      : typeof slot?.currency === "string" && slot.currency.length > 0
        ? slot.currency
        : "USD";
  return {
    symbol,
    price: directPrice ?? slotPrice,
    change: directChange ?? slotChange ?? 0,
    currency,
    note: typeof props.note === "string" ? props.note : "",
  };
}

export function StockQuoteImpl(props: StockQuoteProps): JSX.Element {
  const quote = (): ResolvedQuote => resolveQuote(props);
  const symbol = (): string => quote().symbol;
  const priceText = (): string => {
    const current = quote();
    return current.price === undefined
      ? ""
      : `${current.currency === "USD" ? "$" : ""}${current.price.toFixed(2)} ${current.currency}`;
  };
  const changeText = (): string => {
    const change = quote().change;
    return `${change >= 0 ? "+" : ""}${change.toFixed(2)}% today`;
  };
  const changeClass = (): string =>
    quote().change >= 0
      ? "text-sm font-medium text-primary"
      : "text-sm font-medium text-destructive";

  return (
    <View
      accessibilityLabel={`Stock quote ${symbol()}`}
      class="gap-1 rounded-(--radius) border border-border bg-card p-3"
    >
      <Text class="text-xs font-medium text-muted-foreground">
        {`${symbol()} · Host component`}
      </Text>
      {quote().price === undefined ? (
        <Text class="text-sm text-muted-foreground">
          Awaiting quote — press Refresh quote
        </Text>
      ) : (
        <View class="gap-1">
          <Text class="text-xl font-semibold text-card-foreground">
            {priceText()}
          </Text>
          <Text class={changeClass()}>{changeText()}</Text>
          {quote().note.length > 0 ? (
            <Text class="text-xs text-muted-foreground">{quote().note}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
