/**
 * Component specs and registrations for the layout containers `Card` and
 * `Row` (SPEC §5.1, §3.7).
 *
 * Specs come from the canonical built-in table (`src/prompt/builtin-specs.ts`)
 * so the prompt, `checkAnswer` and the registry cannot drift.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import type { ComponentsInput } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { CardImpl } from "./card";
import { RowImpl } from "./row";

const builtin = builtinSpecMap();

/** `Card` spec: tokenized surface with title/subtitle and block children. */
export const cardSpec: ComponentSpec = builtin.Card;

/** `Row` spec: side-by-side/grid layout for child blocks. */
export const rowSpec: ComponentSpec = builtin.Row;

/** Registrations keyed by component name, ready for `IntelligentAnswer`. */
export const layoutComponents: ComponentsInput = {
  Card: { spec: cardSpec, impl: CardImpl },
  Row: { spec: rowSpec, impl: RowImpl },
};
