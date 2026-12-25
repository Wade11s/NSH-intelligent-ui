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

/**
 * Switch geometry (points): track 44x24 with a 1pt border, 20pt thumb, 2pt
 * inset on every side (border + 1pt margin) and 20pt thumb travel. Checked:
 * 2 + 20 + 20 + 2 = 44, so left/right insets are symmetric and the thumb sits
 * 2pt from the top and bottom without overlapping the border.
 */
export const SWITCH_GEOMETRY = Object.freeze({
  trackWidth: 44,
  trackHeight: 24,
  inset: 2,
  thumbSize: 20,
  travel: 20,
});

export interface SwitchGeometry {
  trackWidth: number;
  trackHeight: number;
  inset: number;
  thumbSize: number;
  travel: number;
  uncheckedLeftInset: number;
  checkedLeftInset: number;
  checkedRightInset: number;
  topInset: number;
  bottomInset: number;
  horizontalSymmetric: boolean;
  verticalSymmetric: boolean;
}

export function switchGeometry(): SwitchGeometry {
  const { trackWidth, trackHeight, inset, thumbSize, travel } =
    SWITCH_GEOMETRY;
  return {
    trackWidth,
    trackHeight,
    inset,
    thumbSize,
    travel,
    uncheckedLeftInset: inset,
    checkedLeftInset: inset + travel,
    checkedRightInset: trackWidth - inset - travel - thumbSize,
    topInset: inset,
    bottomInset: trackHeight - inset - thumbSize,
    horizontalSymmetric:
      inset === trackWidth - inset - travel - thumbSize,
    verticalSymmetric: inset === trackHeight - inset - thumbSize,
  };
}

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
      class="min-h-11 flex-row items-center gap-3 rounded-(--radius) transition-opacity duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring hover:opacity-95 active:opacity-85 disabled:opacity-50 motion-reduce:transition-none"
      accessibilityLabel={label()}
      checked={checked()}
      disabled={isDisabled(props)}
      onChange={handleChange}
      trackClass="h-6 w-11 shrink-0 rounded-full border border-border bg-muted transition-colors duration-150 ease-out checked:border-primary checked:bg-primary hover:opacity-90 active:opacity-80 disabled:opacity-40 motion-reduce:transition-none"
      thumbClass="size-5 ml-px mt-px rounded-full bg-background shadow-sm transition-transform duration-150 ease-out checked:translate-x-5 active:scale-95 hover:shadow-md motion-reduce:transition-none motion-reduce:active:scale-100"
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
