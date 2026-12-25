/**
 * Shared L2 harness for scenario corpus fixtures (IU-032).
 *
 * Renders one fixture under `<IntelligentAnswer>` with every built-in
 * component registered (plus a throwing `Thrower` stub when requested) and a
 * per-fixture diagnostic strip so tests can assert runtime diagnostics.
 */

import { signal, Text, View, type JSX } from "nsh";
import {
  IntelligentAnswer,
  type ComponentsInput,
  type Diagnostic,
} from "nsh-intelligent-ui";
import { THROWER_SPEC, type ScenarioFixture } from "../tests/fixtures";
import { boxTextComponents } from "../src/ui/specs-primitives";
import { layoutComponents } from "../src/ui/specs-layout";
import { inputComponents } from "../src/ui/specs-inputs";
import { displayComponents } from "../src/ui/specs-display";
import { canvasComponent } from "../src/ui/specs-canvas";

export const fixtureComponents = {
  ...boxTextComponents,
  ...layoutComponents,
  ...inputComponents,
  ...displayComponents,
  ...canvasComponent,
} as ComponentsInput;

function ThrowerImpl(): JSX.Element {
  throw new Error("fixture thrower exploded");
}

const throwerRegistration = {
  spec: THROWER_SPEC as never,
  impl: ThrowerImpl,
};

export function FixtureHarness(props: { fixture: ScenarioFixture }) {
  const fixture = props.fixture;
  const codes = signal<string[]>([]);
  const record = (diagnostic: Diagnostic) => {
    codes.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };
  const components: ComponentsInput =
    fixture.hostComponents === true
      ? { ...fixtureComponents, Thrower: throwerRegistration }
      : fixtureComponents;
  return (
    <View testID={`fixture-${fixture.id}`} class="gap-1">
      <IntelligentAnswer
        source={fixture.markdown}
        components={components}
        allowLogic={fixture.options?.allowLogic !== false}
        allowInlineExpressions={
          fixture.options?.allowInlineExpressions !== false
        }
        onDiagnostic={record}
      />
      <View accessibilityLabel={`diags:${fixture.id}`}>
        <Text class="text-xs text-muted-foreground">
          {`DIAG ${fixture.id}: ${codes().join(" ")}`}
        </Text>
      </View>
    </View>
  );
}
