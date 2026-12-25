import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="chit-chat" canvasProbe={false} />;
}

mount(App);
