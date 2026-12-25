import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="weather-compare" canvasProbe={false} />;
}

mount(App);
