import { mount } from "nsh";
import { ScenarioReplay } from "./scenario-harness";

export function App() {
  return <ScenarioReplay traceId="quiz-form" canvasProbe={false} />;
}

mount(App);
