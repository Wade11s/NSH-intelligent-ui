/**
 * Component specs and registrations for the built-in input controls
 * (SPEC §5.2). Keep aligned with `src/prompt/builtin-specs.ts`.
 */

import {
  type ComponentSpec,
  defineComponentSpec,
} from "../protocol/component-spec";
import type { HostComponentImpl } from "../answer/types";
import { ButtonImpl } from "./button";
import { CheckboxImpl } from "./checkbox";
import { InputImpl } from "./input";
import { SelectImpl } from "./select";
import { SliderImpl } from "./slider";
import { SwitchImpl } from "./switch";

const BUTTON_TONE_ENUM = ["primary", "secondary", "ghost", "destructive"];

export const sliderSpec = defineComponentSpec({
  name: "Slider",
  summary: "Numeric slider with label and live state binding.",
  props: {
    bind: {
      type: "string",
      description:
        'State key shorthand: value={state.path} + onChange set (e.g. bind="bagels").',
    },
    value: { type: "number", description: "Controlled value (prefer bind)." },
    initial: {
      type: "number",
      description:
        "Initial value for the bound state cell (never overrides an existing cell).",
    },
    defaultValue: { type: "number", description: "Uncontrolled initial value." },
    min: { type: "number", required: true, description: "Minimum value." },
    max: { type: "number", required: true, description: "Maximum value." },
    step: {
      type: "number",
      default: 1,
      description: "Step increment (default 1).",
    },
    label: {
      type: "string",
      required: true,
      description: "Visible and accessibility label.",
    },
    format: {
      type: "enum",
      enum: ["number", "percent"],
      default: "number",
      description: "Value display format.",
    },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: { args: { value: { type: "number" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Slider bind="bagels" initial={3} min={1} max={12} step={1} label="Bagels" />',
  ],
});

export const switchSpec = defineComponentSpec({
  name: "Switch",
  summary: "Boolean toggle with label and optional hint.",
  props: {
    bind: {
      type: "string",
      description: "State key shorthand for a boolean cell.",
    },
    value: { type: "boolean", description: "Controlled boolean value." },
    initial: {
      type: "boolean",
      description: "Initial value for the bound cell.",
    },
    label: {
      type: "string",
      required: true,
      description: "Visible and accessibility label.",
    },
    hint: { type: "string", description: "Optional helper text." },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: {
      args: {
        checked: { type: "boolean" },
        value: { type: "boolean" },
      },
    },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Switch bind="notifications" initial={false} label="Enable notifications" hint="Only important updates." />',
  ],
});

export const checkboxSpec = defineComponentSpec({
  name: "Checkbox",
  summary: "Boolean checkbox with label and state binding.",
  props: {
    bind: {
      type: "string",
      description: "State key shorthand for a boolean cell.",
    },
    value: { type: "boolean", description: "Controlled boolean value." },
    initial: {
      type: "boolean",
      description: "Initial value for the bound cell.",
    },
    label: {
      type: "string",
      required: true,
      description: "Visible and accessibility label.",
    },
    disabled: { type: "boolean", description: "Disable interaction." },
  },
  events: {
    onChange: {
      args: {
        checked: { type: "boolean" },
        value: { type: "boolean" },
      },
    },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Checkbox bind="agree" initial={false} label="I agree to the terms" />',
  ],
});

export const inputSpec = defineComponentSpec({
  name: "Input",
  summary: "Text input with label, keyboard type and state binding.",
  props: {
    bind: {
      type: "string",
      description: "State key shorthand for a string cell.",
    },
    value: { type: "string", description: "Controlled string value." },
    initial: {
      type: "string",
      description: "Initial value for the bound cell.",
    },
    label: {
      type: "string",
      required: true,
      description: "Visible and accessibility label.",
    },
    placeholder: { type: "string", description: "Placeholder text." },
    multiline: {
      type: "boolean",
      default: false,
      description: "Allow multiple lines.",
    },
    keyboardType: {
      type: "enum",
      enum: ["default", "decimal-pad", "email-address", "url"],
      default: "default",
      description: "Software keyboard type.",
    },
    submit: {
      type: "action",
      description: "Action run when the input is submitted (Enter/Return).",
    },
  },
  events: {
    onChange: { args: { value: { type: "string" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Input bind="name" initial="" label="Name" placeholder="Ada" />',
  ],
});

export const selectSpec = defineComponentSpec({
  name: "Select",
  summary: "Single-choice select with label and options list.",
  props: {
    bind: {
      type: "string",
      description: "State key shorthand for the selected value.",
    },
    value: { type: "string", description: "Controlled selected value." },
    initial: {
      type: "string",
      description: "Initial value for the bound cell.",
    },
    label: {
      type: "string",
      required: true,
      description: "Visible and accessibility label.",
    },
    options: {
      type: "json",
      required: true,
      description: "Array of { value: string, label: string } options.",
    },
    placeholder: {
      type: "string",
      description: "Placeholder when nothing is selected.",
    },
  },
  events: {
    onChange: { args: { value: { type: "string" } } },
  },
  children: "none",
  position: "block",
  binding: true,
  examples: [
    '<Select bind="city" initial="seattle" label="City" options={[{ value: "seattle", label: "Seattle" }, { value: "portland", label: "Portland" }]} />',
  ],
});

export const buttonSpec = defineComponentSpec({
  name: "Button",
  summary: "Action button with tone, disabled and busy states.",
  props: {
    label: {
      type: "string",
      required: true,
      description: "Required button text.",
    },
    tone: {
      type: "enum",
      enum: BUTTON_TONE_ENUM,
      default: "primary",
      description: "Semantic button tone.",
    },
    onPress: {
      type: "action",
      required: true,
      description: "Required action run on press/Enter/Space.",
    },
    disabled: {
      type: "boolean",
      description: "Disable the button (expr allowed).",
    },
    busy: {
      type: "boolean",
      description: "Show busy state and disable (expr allowed).",
    },
  },
  events: { onPress: {} },
  children: "none",
  position: "block",
  examples: [
    '<Button label="Save" tone="primary" onPress={() => set(\'saved\', true)} />',
  ],
});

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
