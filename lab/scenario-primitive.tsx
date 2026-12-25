import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="custom-primitive" canvasProbe={true} />;
}

mount(App);
