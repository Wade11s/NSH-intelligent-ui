/**
 * Default registration for every P0 built-in component (SPEC §3.7, §5).
 *
 * `builtinComponents()` returns a fresh `components` map with the canonical
 * specs from `src/prompt/builtin-specs.ts` paired with the built-in
 * implementations in this directory. `<IntelligentAnswer>` registers these
 * by default; hosts override an implementation by passing a plain function
 * under the same name (keeping the built-in spec) or replace both spec and
 * implementation with a full `{ spec, impl }` registration.
 */

import type { ComponentsInput } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { BoxImpl } from "./box";
import { ButtonImpl } from "./button";
import { CanvasImpl } from "./canvas";
import { CardImpl } from "./card";
import { ChartImpl } from "./chart";
import { CheckboxImpl } from "./checkbox";
import { DiffImpl } from "./diff";
import { ImageImpl } from "./image";
import { InputImpl } from "./input";
import { ProgressImpl } from "./progress";
import { RowImpl } from "./row";
import { SelectImpl } from "./select";
import { SliderImpl } from "./slider";
import { StatImpl } from "./stat";
import { SwitchImpl } from "./switch";
import { TextImpl } from "./text";

/** Return a fresh name -> `{ spec, impl }` map of all 16 P0 built-ins. */
export function builtinComponents(): ComponentsInput {
  const builtin = builtinSpecMap();
  return {
    Box: { spec: builtin.Box, impl: BoxImpl },
    Text: { spec: builtin.Text, impl: TextImpl },
    Canvas: { spec: builtin.Canvas, impl: CanvasImpl },
    Card: { spec: builtin.Card, impl: CardImpl },
    Row: { spec: builtin.Row, impl: RowImpl },
    Slider: { spec: builtin.Slider, impl: SliderImpl },
    Switch: { spec: builtin.Switch, impl: SwitchImpl },
    Checkbox: { spec: builtin.Checkbox, impl: CheckboxImpl },
    Input: { spec: builtin.Input, impl: InputImpl },
    Select: { spec: builtin.Select, impl: SelectImpl },
    Button: { spec: builtin.Button, impl: ButtonImpl },
    Stat: { spec: builtin.Stat, impl: StatImpl },
    Progress: { spec: builtin.Progress, impl: ProgressImpl },
    Chart: { spec: builtin.Chart, impl: ChartImpl },
    Diff: { spec: builtin.Diff, impl: DiffImpl },
    Image: { spec: builtin.Image, impl: ImageImpl },
  };
}

export default builtinComponents;
