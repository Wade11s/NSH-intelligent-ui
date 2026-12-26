/**
 * Gateway-mode prompt assembly for the lab host.
 *
 * The system prompt is built from the exact `ComponentSpec`s registered by the
 * host (built-in answer-ui + host WeatherCard) and the tool metadata the
 * gateway exposes. It is pure and deterministic.
 */

import { buildSystemPrompt } from "nsh-intelligent-ui/prompt";
import type { PromptToolsInput } from "nsh-intelligent-ui/prompt";
import { labComponentSpecs } from "./specs";

export const LAB_PROMPT_TOOLS: PromptToolsInput = {
  "weather.forecast": {
    description:
      "Fetch current weather for one or more cities (gateway server-side tool). Returns city, temperatureC, value (alias of temperatureC), temperatureF, windKmh, humidity, weatherCode, highC, lowC and unit. Use as the source for a WeatherCard (single city) or source-bound Stat/Card (comparisons and individual fields) when the user asks about current weather.",
    args: {
      city: "string (city name, e.g. Seattle)",
      cities: "string[] (optional multi-city)",
    },
  },
  "image.search": {
    description:
      "Search the web for an https image (gateway server-side tool). Returns { src, url, alt, results } where src/url is an allowlisted https image URL. Use as the source of an Image component when the user asks to find or see an image.",
    args: {
      query: "string (image search query, e.g. Eiffel Tower)",
      alt: "string (optional alt text; defaults to query)",
      count: "number (optional 1..10 results; default 3)",
    },
  },
  "pace.history": {
    description:
      "Return the host 5K training log (gateway server-side tool). Returns { data, count, distanceKm, unit, averagePace, averagePaceSec, averagePaceText, fastestPace, fastestPaceText } where data is an array of 8 Chart-ready rows { label, pace (min/km number), paceSec, paceText, distanceKm }. Use as the source of a Chart when the user asks about running pace history.",
    args: {
      limit: "number (optional 1..8 most recent runs; default 8)",
    },
  },
};

/** One general host-level guidance block (applies to every scenario). */
const LAB_HOST_GUIDANCE = [
  "Host rendering guidance:",
  "- When a registered tool can answer the user's need with live data, prefer rendering the matching component sourced from that tool instead of prose alone (for example WeatherCard for a single city's current weather, source-bound Stat/Card for multi-city comparisons, a Chart for pace history, and an Image for image searches).",
  "- When the user wants an adjustable value, calculation, form, comparison or custom diagram/simulation, prefer an interactive component or Box/Text/Canvas with a bounded logic block over static prose.",
  "- For live data or image requests, place the source-backed component early and continue with useful explanation or context while the answer streams so tool results can arrive before the answer ends.",
  "- Keep plain Markdown for chit-chat, greetings and simple explanations that do not benefit from UI.",
].join("\n");

let basePromptCache: string | undefined;

export function labSystemPrompt(): string {
  if (basePromptCache === undefined) {
    basePromptCache = `${buildSystemPrompt({
      specs: labComponentSpecs(),
      tools: LAB_PROMPT_TOOLS,
      locale: "en",
    })}\n\n${LAB_HOST_GUIDANCE}`;
  }
  return basePromptCache;
}

export interface ContextMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GatewayRequestMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Prepend the shared host system prompt to the conversation. */
export function buildGatewayMessages(options: {
  history: readonly ContextMessage[];
}): GatewayRequestMessage[] {
  const messages: GatewayRequestMessage[] = [
    { role: "system", content: labSystemPrompt() },
  ];
  for (const item of options.history) {
    if (item.content.length === 0) continue;
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}
