/**
 * Host domain component spec (SPEC §3.7, §5, §8.2): `WeatherCard`.
 *
 * Kept in a pure TS module so the prompt builder, `checkAnswer` and the lab
 * tests can share the exact spec without importing NSH views.
 */

import {
  defineComponentSpec,
  type ComponentSpec,
} from "nsh-intelligent-ui";

export const weatherCardSpec: ComponentSpec = defineComponentSpec({
  name: "WeatherCard",
  summary:
    "Host domain card showing a city's temperature, humidity, wind and condition.",
  props: {
    city: {
      type: "string",
      required: true,
      description: "City name shown as the card heading.",
    },
    temperature: {
      type: "number",
      description: "Temperature value (falls back to data.temperature).",
    },
    unit: {
      type: "string",
      default: "°C",
      description: "Temperature unit suffix (default °C).",
    },
    humidity: {
      type: "number",
      description: "Relative humidity percent (falls back to data.humidity).",
    },
    wind: {
      type: "number",
      description: "Wind speed (falls back to data.wind).",
    },
    condition: {
      type: "string",
      description: "Short condition label (falls back to data.condition).",
    },
  },
  children: "none",
  position: "block",
  source: true,
  examples: [
    '<WeatherCard id="seattle" city="Seattle" unit="°C" source="weather.forecast" args={{ city: "Seattle" }} />',
  ],
});
