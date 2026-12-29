/**
 * Offline deterministic client tools for the showcase player.
 *
 * Shapes are taken directly from the recorded `answer.patch` payloads in
 * `website/shared/replay-traces.ts`, so `Stat`, `Chart`, `Image` and custom host
 * components render the exact data slots they expect without API keys or
 * external network calls. Image bytes load from Wikimedia Commons (allowlisted).
 */

import type { ActionTool } from "nsh-intelligent-ui";
import { REPLAY_TRACES } from "../shared/replay-traces";

function patchDataFor(traceKey: string, key: string): Record<string, unknown> {
  const trace = REPLAY_TRACES[traceKey];
  for (const frame of trace?.frames ?? []) {
    if (frame.type === "answer.patch" && frame.key === key && frame.data) {
      return { ...(frame.data as Record<string, unknown>) };
    }
  }
  return {};
}

function patchListFor(traceKey: string): Record<string, unknown>[] {
  const trace = REPLAY_TRACES[traceKey];
  const list: Record<string, unknown>[] = [];
  for (const frame of trace?.frames ?? []) {
    if (frame.type === "answer.patch" && frame.data) {
      list.push({ ...(frame.data as Record<string, unknown>) });
    }
  }
  return list;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(() => resolve(), ms));
}

const weatherPatches = patchListFor("weather-compare");

function weatherFallback(city: string): Record<string, unknown> {
  const isSea = city.toLowerCase().includes("sea");
  const temperatureC = isSea ? 6.8 : 7.2;
  return {
    city,
    temperatureC,
    value: temperatureC,
    humidity: isSea ? 78 : 64,
    windKmh: isSea ? 12 : 8,
    highC: temperatureC + 3,
    lowC: temperatureC - 5,
  };
}

async function weatherForecast(args: Record<string, unknown>): Promise<unknown> {
  await delay(420);
  const city = typeof args.city === "string" ? args.city : "Seattle";
  const found = weatherPatches.find(
    (entry) => typeof entry.city === "string" && entry.city.toLowerCase() === city.toLowerCase(),
  );
  return { ...(found ?? weatherFallback(city)) };
}

async function paceHistory(): Promise<unknown> {
  await delay(520);
  return patchDataFor("pace-5k", "pace");
}

async function imageSearch(args: Record<string, unknown>): Promise<unknown> {
  await delay(600);
  const base = patchDataFor("image-search", "eiffel");
  const query = typeof args.query === "string" ? args.query : "Eiffel Tower";
  return { ...base, query };
}

const QUOTES: Record<string, { price: number; changePercent: number }> = {
  ACME: { price: 128.4, changePercent: 1.8 },
  BETA: { price: 74.25, changePercent: -0.65 },
  GAMMA: { price: 312.1, changePercent: 0.4 },
};

async function lookupQuote(args: Record<string, unknown>): Promise<unknown> {
  await delay(380);
  const raw = typeof args.symbol === "string" ? args.symbol.toUpperCase() : "ACME";
  const symbol = raw in QUOTES ? raw : "ACME";
  const q = QUOTES[symbol];
  return {
    symbol,
    price: q.price,
    changePercent: q.changePercent,
    currency: "USD",
    asOf: "local demo feed",
  };
}

export const LOCAL_TOOLS: Record<string, ActionTool> = {
  "weather.forecast": weatherForecast,
  "pace.history": paceHistory,
  "image.search": imageSearch,
  "quote.lookup": lookupQuote,
};

export const SHOWCASE_IMAGE_HOSTS: readonly string[] = [
  "commons.wikimedia.org",
  "upload.wikimedia.org",
];
