import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="bagel-scaling" canvasProbe={false} />;
}

mount(App);
