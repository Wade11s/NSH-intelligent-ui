/**
 * Real Open-Meteo weather source tool (SPEC §3.6, §7.3, §8.3 scenario 1; IU-033).
 *
 * Source registration name: `weather.forecast`.
 *
 * Arguments (plain JSON evaluated by the scheduler):
 * - `{ city: string }` or `{ location: string }` — single city (trimmed,
 *   non-empty, max 100 chars). `location` is an alias for `city`.
 * - `{ cities: string[] }` — 1..8 city names (each trimmed, non-empty, max
 *   100 chars).
 *
 * Single-city return JSON:
 * ```ts
 * {
 *   city: string,            // requested/trimmed city name
 *   name: string,            // geocoded place name
 *   country: string,         // country name or country code when available
 *   temperatureC: number,    // current temperature_2m (°C)
 *   temperatureF: number,    // rounded °F equivalent
 *   value: number,           // alias of temperatureC for generic Stat data
 *   windKmh: number,         // current wind_speed_10m (km/h)
 *   humidity?: number,       // current relative_humidity_2m (%)
 *   weatherCode?: number,    // current WMO weather_code
 *   unit: "C",
 *   latitude: number,
 *   longitude: number,
 *   highC?: number,          // daily temperature_2m_max[0]
 *   lowC?: number,           // daily temperature_2m_min[0]
 *   fetchedAt: string,       // ISO timestamp
 * }
 * ```
 *
 * Multi-city return JSON (`cities` argument):
 * ```ts
 * {
 *   cities: SingleCityResult[],
 *   city: string,            // first city's `city`
 *   name: string,
 *   country: string,
 *   temperatureC: number,    // first city's temperatureC
 *   temperatureF: number,
 *   value: number,           // first city's temperatureC
 *   unit: "C",
 *   fetchedAt: string,
 * }
 * ```
 *
 * Safe errors (allowlisted by `server/scheduler.ts`): `"Invalid weather
 * arguments"`, `"City not found"`, `"Weather service unavailable"`. Raw
 * upstream URLs/bodies are never surfaced in error messages.
 */

import type { ToolDef } from "./types.ts";

export const WEATHER_TOOL_NAME = "weather.forecast";
export const WEATHER_TOOL_TIMEOUT_MS = 8000;

const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const MAX_CITY_LENGTH = 100;
const MAX_CITIES = 8;

export interface WeatherToolOptions {
  /** Fetch implementation override (tests; defaults to global `fetch`). */
  fetchImpl?: typeof fetch;
  /** Tool timeout surfaced to the scheduler (ms). */
  timeoutMs?: number;
  /** Clock for `fetchedAt` (tests). */
  now?: () => number;
}

export interface SingleCityWeather {
  city: string;
  name: string;
  country: string;
  temperatureC: number;
  temperatureF: number;
  value: number;
  windKmh: number;
  humidity?: number;
  weatherCode?: number;
  unit: "C";
  latitude: number;
  longitude: number;
  highC?: number;
  lowC?: number;
  fetchedAt: string;
}

export interface MultiCityWeather {
  cities: SingleCityWeather[];
  city: string;
  name: string;
  country: string;
  temperatureC: number;
  temperatureF: number;
  value: number;
  unit: "C";
  fetchedAt: string;
}

type WeatherArgs =
  | { kind: "single"; city: string }
  | { kind: "multi"; cities: string[] };

function isValidCity(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_CITY_LENGTH;
}

function parseArgs(args: unknown): WeatherArgs {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid weather arguments");
  }
  const record = args as Record<string, unknown>;
  if (record.cities !== undefined) {
    if (!Array.isArray(record.cities)) {
      throw new Error("Invalid weather arguments");
    }
    if (record.cities.length < 1 || record.cities.length > MAX_CITIES) {
      throw new Error("Invalid weather arguments");
    }
    const cities: string[] = [];
    for (const candidate of record.cities) {
      if (!isValidCity(candidate)) {
        throw new Error("Invalid weather arguments");
      }
      cities.push(candidate.trim());
    }
    return { kind: "multi", cities };
  }
  const candidate =
    record.city !== undefined ? record.city : record.location;
  if (!isValidCity(candidate)) {
    throw new Error("Invalid weather arguments");
  }
  return { kind: "single", city: candidate.trim() };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function celsiusToFahrenheit(celsius: number): number {
  return roundTenth((celsius * 9) / 5 + 32);
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch {
    throw new Error("Weather service unavailable");
  }
  if (!response.ok) {
    // Drain/cancel body without surfacing raw upstream details.
    try {
      await response.body?.cancel();
    } catch {
      // Ignore cancel failures.
    }
    throw new Error("Weather service unavailable");
  }
  try {
    return await response.json();
  } catch {
    throw new Error("Weather service unavailable");
  }
}

interface GeoCoordinates {
  latitude: number;
  longitude: number;
  name: string;
  country: string;
}

const GEOCODE_TTL_MS = 30 * 60 * 1000;
const GEOCODE_CACHE_MAX = 256;

// Geocoding results are public city coordinates, so a small bounded TTL cache
// avoids repeating a network round trip on every early trigger. The cache is
// partitioned per fetch implementation so tests/hosts never share fake entries.
const geocodeCaches = new WeakMap<
  typeof fetch,
  Map<string, { value: GeoCoordinates; expiresAt: number }>
>();

function cacheFor(fetchImpl: typeof fetch) {
  let map = geocodeCaches.get(fetchImpl);
  if (map === undefined) {
    map = new Map();
    geocodeCaches.set(fetchImpl, map);
  }
  return map;
}

async function resolveCityGeo(
  city: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  now: () => number,
): Promise<GeoCoordinates> {
  const cache = cacheFor(fetchImpl);
  const key = city.trim().toLowerCase();
  const nowMs = now();
  const cached = cache.get(key);
  if (cached !== undefined && cached.expiresAt > nowMs) {
    return cached.value;
  }
  const geoUrl = `${GEOCODING_URL}?name=${encodeURIComponent(city)}&count=5&language=en&format=json`;
  const geoPayload = await fetchJson(fetchImpl, geoUrl, signal);
  const geoRecord = asRecord(geoPayload);
  const results = geoRecord?.results;
  if (!Array.isArray(results) || results.length === 0) {
    throw new Error("City not found");
  }
  const first = asRecord(results[0]);
  if (first === undefined) {
    throw new Error("Weather service unavailable");
  }
  const latitude = finiteNumber(first.latitude);
  const longitude = finiteNumber(first.longitude);
  const placeName =
    typeof first.name === "string" && first.name.trim().length > 0
      ? first.name.trim()
      : city;
  if (latitude === undefined || longitude === undefined) {
    throw new Error("Weather service unavailable");
  }
  const country =
    typeof first.country === "string" && first.country.trim().length > 0
      ? first.country.trim()
      : typeof first.country_code === "string"
        ? first.country_code.trim()
        : "";
  const value: GeoCoordinates = { latitude, longitude, name: placeName, country };
  if (cache.size >= GEOCODE_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: nowMs + GEOCODE_TTL_MS });
  return value;
}

async function fetchCityWeather(
  city: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  fetchedAt: string,
  now: () => number,
): Promise<SingleCityWeather> {
  const geo = await resolveCityGeo(city, fetchImpl, signal, now);
  const { latitude, longitude, name: placeName, country: countryRaw } = geo;

  const forecastUrl =
    `${FORECAST_URL}?latitude=${encodeURIComponent(String(latitude))}` +
    `&longitude=${encodeURIComponent(String(longitude))}` +
    "&current=temperature_2m,wind_speed_10m,relative_humidity_2m,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto";
  const forecastPayload = await fetchJson(fetchImpl, forecastUrl, signal);
  const forecastRecord = asRecord(forecastPayload);
  const current = asRecord(forecastRecord?.current);
  if (current === undefined) {
    throw new Error("Weather service unavailable");
  }
  const temperatureC = finiteNumber(current.temperature_2m);
  if (temperatureC === undefined) {
    throw new Error("Weather service unavailable");
  }
  const windKmh = finiteNumber(current.wind_speed_10m);
  if (windKmh === undefined) {
    throw new Error("Weather service unavailable");
  }
  const humidity = finiteNumber(current.relative_humidity_2m);
  const weatherCode = finiteNumber(current.weather_code);

  const daily = asRecord(forecastRecord?.daily);
  const highC = Array.isArray(daily?.temperature_2m_max)
    ? finiteNumber(daily.temperature_2m_max[0])
    : undefined;
  const lowC = Array.isArray(daily?.temperature_2m_min)
    ? finiteNumber(daily.temperature_2m_min[0])
    : undefined;

  const result: SingleCityWeather = {
    city,
    name: placeName,
    country: countryRaw,
    temperatureC,
    temperatureF: celsiusToFahrenheit(temperatureC),
    value: temperatureC,
    windKmh,
    unit: "C",
    latitude,
    longitude,
    fetchedAt,
  };
  if (humidity !== undefined) result.humidity = humidity;
  if (weatherCode !== undefined) result.weatherCode = weatherCode;
  if (highC !== undefined) result.highC = highC;
  if (lowC !== undefined) result.lowC = lowC;
  return result;
}

export function createWeatherTool(options: WeatherToolOptions = {}): ToolDef {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : WEATHER_TOOL_TIMEOUT_MS;
  return {
    description:
      "Fetch current weather and daily high/low for one or more cities (Open-Meteo).",
    args: {
      city: "string (one city, max 100 chars)",
      location: "string (alias for city)",
      cities: "string[] (1..8 cities)",
    },
    timeoutMs,
    run: async (args, ctx): Promise<SingleCityWeather | MultiCityWeather> => {
      const parsed = parseArgs(args);
      const fetchedAt = new Date(now()).toISOString();
      if (parsed.kind === "single") {
        return await fetchCityWeather(
          parsed.city,
          fetchImpl,
          ctx.signal,
          fetchedAt,
          now,
        );
      }
      const cities = await Promise.all(
        parsed.cities.map((city) =>
          fetchCityWeather(city, fetchImpl, ctx.signal, fetchedAt, now),
        ),
      );
      const first = cities[0];
      return {
        cities,
        city: first.city,
        name: first.name,
        country: first.country,
        temperatureC: first.temperatureC,
        temperatureF: first.temperatureF,
        value: first.value,
        unit: "C",
        fetchedAt,
      };
    },
  };
}

export const weatherTool: ToolDef = createWeatherTool();

/**
 * Warm DNS/TLS keep-alive connections for Open-Meteo endpoints and pre-cache
 * common scenario city coordinates. Best-effort, never throws, offline tests
 * never call it automatically (called only by the standalone gateway CLI).
 */
export async function warmWeatherService(
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    await Promise.all([
      resolveCityGeo("Seattle", fetchImpl, controller.signal, Date.now),
      resolveCityGeo("Portland", fetchImpl, controller.signal, Date.now),
    ]).catch(() => undefined);
    try {
      const warmRes = await fetchImpl(
        "https://api.open-meteo.com/v1/forecast?latitude=47.6062&longitude=-122.3321&current=temperature_2m",
        { signal: controller.signal },
      );
      // Consume small warm-up body so keep-alive socket returns to pool.
      await warmRes.text().catch(() => "");
    } catch {
      // Best-effort warm-up only.
    }
  } finally {
    clearTimeout(timer);
  }
}
