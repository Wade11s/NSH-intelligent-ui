import { mount, View } from "nsh";
import { FIXTURES } from "../tests/fixtures";
import { FixtureHarness } from "./fixture-harness";

const list = FIXTURES.filter(
  (fixture) =>
    fixture.category === "adversarial" && fixture.runtime !== undefined,
);

export function App() {
  return (
    <View class="gap-4 p-2">
      <Each of={list} key={(fixture) => fixture.id}>
        {(fixture) => <FixtureHarness fixture={fixture()} />}
      </Each>
    </View>
  );
}

mount(App);
