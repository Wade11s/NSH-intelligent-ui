/** Built-in `Checkbox` control wrapping `nsh/base` Checkbox (SPEC §5.2, §6). */

import { Text, View, type JSX } from "nsh";
import { Checkbox as BaseCheckbox } from "nsh/base";
import {
  asBoolean,
  createControlValue,
  emitChange,
  isDisabled,
  labelOf,
  type ControlProps,
} from "./controls-shared";

export function CheckboxImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Checkbox");
  const initial = typeof props.initial === "boolean" ? props.initial : false;
  const control = createControlValue(props, initial);
  const checked = () => control.read(asBoolean, false);

  const handleChange = (event: { checked: boolean }): void => {
    const next = event?.checked === true;
    control.write(next);
    emitChange(props, { checked: next, value: next });
  };

  return (
    <BaseCheckbox
      class="min-h-11 flex-row items-center gap-2.5 rounded-(--radius) transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring hover:bg-muted/40 active:bg-muted/60 disabled:opacity-50 motion-reduce:transition-none"
      accessibilityLabel={label()}
      checked={checked()}
      disabled={isDisabled(props)}
      onChange={handleChange}
      indicatorClass="size-5 shrink-0 items-center justify-center rounded-sm border border-input bg-background transition-colors duration-150 ease-out checked:border-primary checked:bg-primary hover:border-ring active:opacity-80 disabled:opacity-40 motion-reduce:transition-none"
      indicator={
        <View
          class={
            checked()
              ? "h-1.5 w-2.5 -rotate-45 border-b-2 border-l-2 border-primary-foreground opacity-100 transition-opacity duration-150 ease-out motion-reduce:transition-none"
              : "h-1.5 w-2.5 -rotate-45 border-b-2 border-l-2 border-primary-foreground opacity-0 transition-opacity duration-150 ease-out motion-reduce:transition-none"
          }
        />
      }
    >
      <Text class="text-sm font-medium text-foreground">{label()}</Text>
    </BaseCheckbox>
  );
}
