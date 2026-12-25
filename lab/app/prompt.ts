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
import type { LabScenario } from "./types";

export const LAB_PROMPT_TOOLS: PromptToolsInput = {
  "weather.forecast": {
    description:
      "Fetch current weather for one or more cities (gateway server-side tool). Returns city, temperatureC, value (alias of temperatureC), temperatureF, windKmh, humidity, weatherCode, highC, lowC and unit. A source-bound Stat without a value prop falls back to data.value or data.temperatureC.",
    args: {
      city: "string (city name, e.g. Seattle)",
      cities: "string[] (optional multi-city)",
    },
  },
  "image.search": {
    description:
      'Search the web for an https image (gateway server-side tool). Use as source on <Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" /> right after a one-line heading. Returns { src, url, alt, results } where src/url is an allowlisted https image URL.',
    args: {
      query: 'string (image search query, e.g. "Eiffel Tower"; use query, not q or a nested object)',
      alt: "string (optional alt text; defaults to query)",
      count: "number (optional 1..10 results; default 3)",
    },
  },
  "pace.history": {
    description:
      'Return the host 5K training log (gateway server-side tool). Use as source on <Chart id="pace" type="line" source="pace.history" args={{}} title="Last eight 5K paces" xLabel="Run" yLabel="Pace (min/km)" emptyText="No run data yet." /> with no data prop. Returns { data, count, distanceKm, unit, averagePace, averagePaceSec, averagePaceText, fastestPace, fastestPaceText } where data is an array of 8 Chart-ready rows { label, pace (min/km number), paceSec, paceText, distanceKm }.',
    args: {
      limit: "number (optional 1..8 most recent runs; default 8)",
    },
  },
};

let basePromptCache: string | undefined;

export function labSystemPrompt(): string {
  if (basePromptCache === undefined) {
    basePromptCache = buildSystemPrompt({
      specs: labComponentSpecs(),
      tools: LAB_PROMPT_TOOLS,
      locale: "en",
    });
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

/** Prepend the system prompt (plus scenario guidance) to the conversation. */
export function buildGatewayMessages(options: {
  history: readonly ContextMessage[];
  scenario?: LabScenario;
}): GatewayRequestMessage[] {
  const base = labSystemPrompt();
  const hint =
    options.scenario !== undefined && options.scenario.systemHint !== undefined
      ? options.scenario.systemHint.trim()
      : "";
  const system = hint.length > 0 ? `${base}\n\nScenario guidance: ${hint}` : base;
  const messages: GatewayRequestMessage[] = [{ role: "system", content: system }];
  const history = options.history;
  for (const item of history) {
    if (item.content.length === 0) continue;
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}
