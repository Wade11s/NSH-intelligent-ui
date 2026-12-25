/**
 * Component specs and registrations for the built-in data display components
 * (SPEC §5.3). Specs come from the canonical built-in table
 * (`src/prompt/builtin-specs.ts`) so the prompt, `checkAnswer` and the
 * registry cannot drift.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import type { ComponentsInput, HostComponentImpl } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { ChartImpl } from "./chart";
import { DiffImpl } from "./diff";
import { ImageImpl } from "./image";
import { ProgressImpl } from "./progress";
import { StatImpl } from "./stat";

const builtin = builtinSpecMap();

/** `Stat` spec: large metric with label, unit, delta and hint. */
export const statSpec: ComponentSpec = builtin.Stat;

/** `Progress` spec: value against a maximum with optional label/tone. */
export const progressSpec: ComponentSpec = builtin.Progress;

/** `Chart` spec: line/bar/area/pie/scatter chart from data or source. */
export const chartSpec: ComponentSpec = builtin.Chart;

/** `Diff` spec: unified or split diff between two strings. */
export const diffSpec: ComponentSpec = builtin.Diff;

/** `Image` spec: allowlisted remote image with alt text, aspect and fit. */
export const imageSpec: ComponentSpec = builtin.Image;

export interface DisplayComponents {
  Stat: { spec: ComponentSpec; impl: typeof StatImpl };
  Progress: { spec: ComponentSpec; impl: typeof ProgressImpl };
  Chart: { spec: ComponentSpec; impl: typeof ChartImpl };
  Diff: { spec: ComponentSpec; impl: typeof DiffImpl };
  Image: { spec: ComponentSpec; impl: typeof ImageImpl };
  [name: string]: { spec: ComponentSpec; impl: HostComponentImpl };
}

/** Registration map for `<IntelligentAnswer components={displayComponents} />`. */
export const displayComponents: DisplayComponents = {
  Stat: { spec: statSpec, impl: StatImpl },
  Progress: { spec: progressSpec, impl: ProgressImpl },
  Chart: { spec: chartSpec, impl: ChartImpl },
  Diff: { spec: diffSpec, impl: DiffImpl },
  Image: { spec: imageSpec, impl: ImageImpl },
};
