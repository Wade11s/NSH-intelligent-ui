/** Built-in `Switch` control wrapping `nsh/base` Switch (SPEC §5.2, §6). */

import { Text, View, type JSX } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import {
  asBoolean,
  createControlValue,
  emitChange,
  isDisabled,
  labelOf,
  asString,
  type ControlProps,
} from "./controls-shared";

export function SwitchImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Switch");
  const hint = () => asString(props.hint, "");
  const initial = typeof props.initial === "boolean" ? props.initial : false;
  const control = createControlValue(props, initial);
  const checked = () => control.read(asBoolean, false);

  const handleChange = (event: { checked: boolean }): void => {
    const next = event?.checked === true;
    control.write(next);
    emitChange(props, { checked: next, value: next });
  };

  return (
    <BaseSwitch
      class="min-h-11 flex-row items-center gap-3 rounded-(--radius) focus-visible:ring-2 focus-visible:ring-ring hover:opacity-95 active:opacity-85 disabled:opacity-50"
      accessibilityLabel={label()}
      checked={checked()}
      disabled={isDisabled(props)}
      onChange={handleChange}
      trackClass="h-6 w-11 shrink-0 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary hover:opacity-90 active:opacity-80 disabled:opacity-40"
      thumbClass="size-5 rounded-full bg-background shadow-sm transition-transform checked:translate-x-5 active:scale-95 hover:shadow-md"
    >
      <View class="gap-0.5">
        <Text class="text-sm font-medium text-foreground">{label()}</Text>
        {hint().length > 0 ? (
          <Text class="text-xs text-muted-foreground">{hint()}</Text>
        ) : null}
      </View>
    </BaseSwitch>
  );
}
