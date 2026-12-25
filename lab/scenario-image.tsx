import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="image-search" canvasProbe={false} />;
}

mount(App);
