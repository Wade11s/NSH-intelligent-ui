/**
 * Client-side tools for Direct (no-gateway) mode.
 *
 * - `weather.sample` / `image.sample`: deterministic offline fixtures used by
 *   Direct-mode demos and tests.
 * - `weather.forecast`: real Open-Meteo fetch (free, no key) allowed by the
 *   permissive lab manifest hosts; returns the same shape as the server tool.
 * - `image.search`: deterministic local loopback sample in Direct mode; the
 *   real TinyFish image search runs server-side in gateway mode (keys never
 *   reach the client).
 */

import type { ActionTool } from "nsh-intelligent-ui";
import { parseGatewayUrl, defaultFetch, type FetchLike } from "./transport";
import { errorMessage, isPlainRecord } from "./util";

export type LabToolMap = Record<string, ActionTool>;

export interface LabClientToolOptions {
  fetchImpl?: FetchLike;
  /** Current gateway URL (used to build the loopback sample-image URL). */
  gatewayUrl?: () => string;
}

interface SampleWeather {
  temperatureC: number;
  humidity: number;
  windKmh: number;
  weatherCode: number;
  highC: number;
  lowC: number;
}

const SAMPLE_WEATHER: Record<string, SampleWeather> = {
  seattle: {
    temperatureC: 18,
    humidity: 62,
    windKmh: 9,
    weatherCode: 2,
    highC: 20,
    lowC: 12,
  },
  portland: {
    temperatureC: 21,
    humidity: 55,
    windKmh: 7,
    weatherCode: 0,
    highC: 24,
    lowC: 13,
  },
};

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function celsiusToFahrenheit(celsius: number): number {
  return roundTenth((celsius * 9) / 5 + 32);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function firstNumber(value: unknown): number | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return finiteNumber(value[0]);
}

function sampleWeatherFor(city: string): Record<string, unknown> {
  const displayCity = city.trim().length > 0 ? city.trim() : "Seattle";
  const normalized = displayCity.toLowerCase();
  const base =
    normalized in SAMPLE_WEATHER ? SAMPLE_WEATHER[normalized] : SAMPLE_WEATHER.seattle;
  return {
    city: displayCity,
    name: displayCity,
    country: "",
    temperatureC: base.temperatureC,
    temperatureF: celsiusToFahrenheit(base.temperatureC),
    value: base.temperatureC,
    windKmh: base.windKmh,
    humidity: base.humidity,
    weatherCode: base.weatherCode,
    highC: base.highC,
    lowC: base.lowC,
    unit: "C",
  };
}

async function fetchOpenMeteo(
  city: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike,
): Promise<Record<string, unknown>> {
  if (city.length === 0) throw new Error("weather.forecast requires args.city");
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const geoResponse = await fetchImpl(geoUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!geoResponse.ok) {
    throw new Error(`Open-Meteo geocoding HTTP ${geoResponse.status}`);
  }
  const geoPayload: unknown = await geoResponse.json();
  if (
    !isPlainRecord(geoPayload) ||
    !Array.isArray(geoPayload.results) ||
    geoPayload.results.length === 0
  ) {
    throw new Error(`No geocoding result for "${city}"`);
  }
  const first = geoPayload.results[0];
  if (!isPlainRecord(first)) throw new Error("Invalid geocoding result");
  const latitude = first.latitude;
  const longitude = first.longitude;
  if (typeof latitude !== "number" || typeof longitude !== "number") {
    throw new Error("Geocoding result is missing coordinates");
  }
  const name = typeof first.name === "string" ? first.name : city;
  const country = typeof first.country === "string" ? first.country : "";
  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
    "&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code" +
    "&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto";
  const response = await fetchImpl(forecastUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(`Open-Meteo forecast HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  if (!isPlainRecord(payload) || !isPlainRecord(payload.current)) {
    throw new Error("Invalid Open-Meteo forecast response");
  }
  const current = payload.current;
  const temperatureC = finiteNumber(current.temperature_2m);
  if (temperatureC === undefined) {
    throw new Error("Open-Meteo forecast is missing temperature_2m");
  }
  const windKmh = finiteNumber(current.wind_speed_10m) ?? 0;
  const humidity = finiteNumber(current.relative_humidity_2m) ?? 0;
  const weatherCode = finiteNumber(current.weather_code);
  const daily = isPlainRecord(payload.daily) ? payload.daily : undefined;
  const highC = daily !== undefined ? firstNumber(daily.temperature_2m_max) : undefined;
  const lowC = daily !== undefined ? firstNumber(daily.temperature_2m_min) : undefined;
  return {
    city: name,
    name,
    country,
    temperatureC,
    temperatureF: celsiusToFahrenheit(temperatureC),
    value: temperatureC,
    windKmh,
    humidity,
    ...(weatherCode !== undefined ? { weatherCode } : {}),
    ...(highC !== undefined ? { highC } : {}),
    ...(lowC !== undefined ? { lowC } : {}),
    unit: "C",
    latitude,
    longitude,
    source: "open-meteo",
  };
}

function sampleImageBase(options: LabClientToolOptions): string {
  if (typeof options.gatewayUrl === "function") {
    const parsed = parseGatewayUrl(options.gatewayUrl());
    if (parsed.ok) return parsed.baseUrl;
  }
  return "http://127.0.0.1:8788";
}

function sampleImage(
  args: Record<string, unknown>,
  options: LabClientToolOptions,
): Record<string, unknown> {
  const query = argString(args, "query");
  const alt = query.length > 0 ? query : "Sample image";
  // Loopback http is allowed for local development by the Image allowlist.
  return {
    src: `${sampleImageBase(options)}/lab/sample-image.png`,
    url: `${sampleImageBase(options)}/lab/sample-image.png`,
    alt,
    query,
    mode: "client-sample",
  };
}

export function createLabClientTools(
  options: LabClientToolOptions = {},
): LabToolMap {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const weatherForecast: ActionTool = async (args, callOptions) => {
    const city = argString(args, "city");
    try {
      return await fetchOpenMeteo(city, callOptions?.signal, fetchImpl);
    } catch (error) {
      throw new Error(errorMessage(error));
    }
  };
  const weatherSample: ActionTool = (args) => {
    const city = argString(args, "city");
    return sampleWeatherFor(city);
  };
  const imageSample: ActionTool = (args) => sampleImage(args, options);
  const imageSearch: ActionTool = (args) => sampleImage(args, options);
  return {
    "weather.forecast": weatherForecast,
    "weather.sample": weatherSample,
    "image.search": imageSearch,
    "image.sample": imageSample,
  };
}
