/**
 * Component specs and registrations for the built-in input controls
 * (SPEC §5.2). Specs come from the canonical built-in table
 * (`src/prompt/builtin-specs.ts`) so the prompt, `checkAnswer` and the
 * registry cannot drift.
 */

import type { ComponentSpec } from "../protocol/component-spec";
import type { HostComponentImpl } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { ButtonImpl } from "./button";
import { CheckboxImpl } from "./checkbox";
import { InputImpl } from "./input";
import { SelectImpl } from "./select";
import { SliderImpl } from "./slider";
import { SwitchImpl } from "./switch";

const builtin = builtinSpecMap();

/** `Slider` spec: numeric slider with label and live state binding. */
export const sliderSpec: ComponentSpec = builtin.Slider;

/** `Switch` spec: boolean toggle with label and optional hint. */
export const switchSpec: ComponentSpec = builtin.Switch;

/** `Checkbox` spec: boolean checkbox with label and state binding. */
export const checkboxSpec: ComponentSpec = builtin.Checkbox;

/** `Input` spec: text input with label, keyboard type and state binding. */
export const inputSpec: ComponentSpec = builtin.Input;

/** `Select` spec: single-choice select with label and options list. */
export const selectSpec: ComponentSpec = builtin.Select;

/** `Button` spec: action button with tone, disabled and busy states. */
export const buttonSpec: ComponentSpec = builtin.Button;

export interface InputComponents {
  Slider: { spec: ComponentSpec; impl: typeof SliderImpl };
  Switch: { spec: ComponentSpec; impl: typeof SwitchImpl };
  Checkbox: { spec: ComponentSpec; impl: typeof CheckboxImpl };
  Input: { spec: ComponentSpec; impl: typeof InputImpl };
  Select: { spec: ComponentSpec; impl: typeof SelectImpl };
  Button: { spec: ComponentSpec; impl: typeof ButtonImpl };
  [name: string]: { spec: ComponentSpec; impl: HostComponentImpl };
}

/** Registration map for `<IntelligentAnswer components={inputComponents} />`. */
export const inputComponents: InputComponents = {
  Slider: { spec: sliderSpec, impl: SliderImpl },
  Switch: { spec: switchSpec, impl: SwitchImpl },
  Checkbox: { spec: checkboxSpec, impl: CheckboxImpl },
  Input: { spec: inputSpec, impl: InputImpl },
  Select: { spec: selectSpec, impl: SelectImpl },
  Button: { spec: buttonSpec, impl: ButtonImpl },
};
