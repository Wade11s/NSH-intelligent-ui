/**
 * Host client tools for the ecosystem example (offline, deterministic).
 *
 * Registered on <IntelligentAnswer tools={...}> and invoked by IU-Action
 * `call('quote.lookup', { symbol }, 'quote')`. Real hosts keep API keys and
 * network calls in their own server/gateway (see server/tools/weather.ts and
 * server/tools/image-search.ts); this example stays local.
 */

export interface QuoteResult {
  symbol: string;
  price: number;
  changePercent: number;
  currency: "USD";
  asOf: string;
}

const FIXED_QUOTES: Record<string, { price: number; changePercent: number }> = {
  ACME: { price: 128.4, changePercent: 1.8 },
  BETA: { price: 74.25, changePercent: -0.65 },
  GAMMA: { price: 312.1, changePercent: 0.4 },
};

function hashSymbol(symbol: string): number {
  let hash = 0;
  for (let i = 0; i < symbol.length; i += 1) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/**
 * Local deterministic quote lookup. Unknown tickers derive a stable price from
 * the symbol so demos and tests never depend on randomness or the network.
 */
export async function lookupQuote(
  args: Record<string, unknown>,
  _options?: { signal?: AbortSignal },
): Promise<QuoteResult> {
  const raw = args.symbol;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("quote.lookup needs a non-empty symbol");
  }
  const symbol = raw.trim().toUpperCase().slice(0, 12);
  const fixed = FIXED_QUOTES[symbol];
  if (fixed !== undefined) {
    return {
      symbol,
      price: fixed.price,
      changePercent: fixed.changePercent,
      currency: "USD",
      asOf: "2025-01-15T15:00:00Z",
    };
  }
  const hash = hashSymbol(symbol);
  const price = Math.round((20 + (hash % 48000) / 100) * 100) / 100;
  const changePercent = Math.round(((hash % 601) - 300) / 100 * 100) / 100;
  return {
    symbol,
    price,
    changePercent,
    currency: "USD",
    asOf: "2025-01-15T15:00:00Z",
  };
}

export const quoteTools = {
  "quote.lookup": lookupQuote,
};
