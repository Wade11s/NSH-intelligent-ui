/**
 * Component specs and registrations for the low-level `Box` and `Text`
 * primitives (SPEC §5.0, §3.7).
 *
 * Specs come from the canonical built-in table (`src/prompt/builtin-specs.ts`)
 * so the prompt, `checkAnswer` and the registry cannot drift.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import type { ComponentsInput } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { BoxImpl } from "./box";
import { TextImpl } from "./text";

const builtin = builtinSpecMap();

/** `Box` spec: token/enum flexbox container (`children: "blocks"`). */
export const boxSpec: ComponentSpec = builtin.Box;

/** `Text` spec: tokenized typography wrapper (`children: "inline"`). */
export const textSpec: ComponentSpec = builtin.Text;

/** Registrations keyed by component name, ready for `IntelligentAnswer`. */
export const boxTextComponents: ComponentsInput = {
  Box: { spec: boxSpec, impl: BoxImpl },
  Text: { spec: textSpec, impl: TextImpl },
};

/** Alias with an explicit registration-oriented name. */
export const boxTextRegistrations: ComponentsInput = boxTextComponents;
