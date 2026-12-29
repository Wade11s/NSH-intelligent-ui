/**
 * Pure ComponentSpec for the showcase's custom host StockQuote widget.
 * Kept free of `nsh` imports so Bun tests can run `checkAnswer` against it.
 */

import { defineComponentSpec } from "../../src/protocol/component-spec";

export const stockQuoteSpec = defineComponentSpec({
  name: "StockQuote",
  summary: "Host domain quote card showing ticker, price and daily change.",
  props: {
    symbol: {
      type: "string",
      required: true,
      description: "Ticker symbol such as ACME.",
    },
    currency: {
      type: "enum",
      enum: ["USD", "EUR", "GBP"],
      default: "USD",
      description: "Display currency code.",
    },
    note: {
      type: "string",
      description: "Optional note under the change line.",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<StockQuote id="quote-acme" symbol="ACME" source="quote.lookup" args={{ symbol: "ACME" }} />',
  ],
});
