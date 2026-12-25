/**
 * Scenario corpus barrel (IU-032).
 *
 * Adding a fixture only requires adding one object to a category file (or a
 * new category module imported here); tests automatically load and verify
 * every fixture in `FIXTURES` uniformly.
 */

import { VALID_FIXTURES } from "./valid";
import { EDGE_FIXTURES } from "./edge";
import { INVALID_FIXTURES } from "./invalid";
import { ADVERSARIAL_FIXTURES } from "./adversarial";
import type { ScenarioFixture } from "./types";

export * from "./types";

/** All corpus fixtures in stable category order: valid, edge, invalid, adversarial. */
export const FIXTURES: readonly ScenarioFixture[] = Object.freeze([
  ...VALID_FIXTURES,
  ...EDGE_FIXTURES,
  ...INVALID_FIXTURES,
  ...ADVERSARIAL_FIXTURES,
]);

/** Minimum fixture counts per category enforced by the corpus tests. */
export const MIN_CATEGORY_COUNTS = Object.freeze({
  valid: 12,
  edge: 8,
  invalid: 12,
  adversarial: 12,
});

/** Look up one fixture by id (returns undefined when absent). */
export function fixtureById(id: string): ScenarioFixture | undefined {
  return FIXTURES.find((fixture) => fixture.id === id);
}

/** Fixtures that carry L2 runtime expectations. */
export function runtimeFixtures(category?: ScenarioFixture["category"]): ScenarioFixture[] {
  return FIXTURES.filter(
    (fixture) =>
      fixture.runtime !== undefined &&
      (category === undefined || fixture.category === category),
  );
}

/** Count fixtures per category (used by tests and eval tooling). */
export function fixtureCounts(): Record<ScenarioFixture["category"], number> {
  const counts = { valid: 0, edge: 0, invalid: 0, adversarial: 0 };
  for (const fixture of FIXTURES) counts[fixture.category] += 1;
  return counts;
}
