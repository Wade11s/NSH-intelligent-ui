/**
 * Built-in real server source tools (IU-033; SPEC §3.6, §7.3, §8.3).
 *
 * Use with `startGateway({ sourceTools: serverTools })` or a custom map of
 * `ToolEntry` values. `buildPromptTools(serverTools)` (from
 * `server/scheduler.ts`) returns prompt specs for `buildSystemPrompt`.
 */

import type { ToolEntry } from "./types.ts";
import {
  createWeatherTool,
  weatherTool,
  WEATHER_TOOL_NAME,
  type SingleCityWeather,
  type MultiCityWeather,
} from "./weather.ts";
import {
  buildImageSearchArgv,
  createImageSearchTool,
  extractImageUrls,
  imageSearchTool,
  IMAGE_SEARCH_TOOL_NAME,
  type ImageResult,
  type ImageSearchResult,
} from "./image-search.ts";
import {
  createPaceTool,
  DEFAULT_PACE_RUNS,
  paceTool,
  PACE_DEFAULT_LIMIT,
  PACE_DISTANCE_KM,
  PACE_MAX_LIMIT,
  PACE_TOOL_NAME,
  PACE_TOOL_TIMEOUT_MS,
  type PaceHistoryResult,
  type PaceRun,
  type PaceToolOptions,
} from "./pace.ts";

export const serverTools: Record<string, ToolEntry> = {
  [WEATHER_TOOL_NAME]: weatherTool,
  [IMAGE_SEARCH_TOOL_NAME]: imageSearchTool,
  [PACE_TOOL_NAME]: paceTool,
};

export {
  buildImageSearchArgv,
  createImageSearchTool,
  createPaceTool,
  createWeatherTool,
  DEFAULT_PACE_RUNS,
  extractImageUrls,
  imageSearchTool,
  IMAGE_SEARCH_TOOL_NAME,
  paceTool,
  PACE_DEFAULT_LIMIT,
  PACE_DISTANCE_KM,
  PACE_MAX_LIMIT,
  PACE_TOOL_NAME,
  PACE_TOOL_TIMEOUT_MS,
  weatherTool,
  WEATHER_TOOL_NAME,
};
export { warmWeatherService } from "./weather.ts";
export type {
  ImageResult,
  ImageSearchResult,
  MultiCityWeather,
  PaceHistoryResult,
  PaceRun,
  PaceToolOptions,
  SingleCityWeather,
  ToolEntry,
};
