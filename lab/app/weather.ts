/** Pure WMO weather-code labels for the WeatherCard host component. */

export function wmoLabel(code: unknown): string {
  const value =
    typeof code === "number"
      ? code
      : typeof code === "string" && code.trim().length > 0
        ? Number(code)
        : NaN;
  if (!Number.isFinite(value)) return "";
  if (value === 0) return "Clear";
  if (value >= 1 && value <= 3) return "Partly cloudy";
  if (value === 45 || value === 48) return "Fog";
  if (value >= 51 && value <= 67) return "Drizzle/Rain";
  if (value >= 71 && value <= 77) return "Snow";
  if (value >= 80 && value <= 95) return "Showers/Storms";
  return `Conditions ${Math.round(value)}`;
}
