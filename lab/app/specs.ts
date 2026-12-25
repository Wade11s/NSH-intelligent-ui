/** Component specs registered by the lab host (built-ins + WeatherCard). */

import { builtinSpecs, type ComponentSpec } from "nsh-intelligent-ui";
import { weatherCardSpec } from "./domain-spec";

export function labComponentSpecs(): ComponentSpec[] {
  return [...builtinSpecs(), weatherCardSpec];
}
