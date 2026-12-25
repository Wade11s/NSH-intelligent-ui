/** Built-in `Slider` control wrapping `nsh/base` Slider (SPEC §5.2, §6). */

import { Text, View, type JSX } from "nsh";
import { Slider as BaseSlider } from "nsh/base";
import {
  asNumber,
  asString,
  createControlValue,
  emitChange,
  formatSliderValue,
  isDisabled,
  labelOf,
  type ControlProps,
} from "./controls-shared";

export function SliderImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Slider");
  const min = () => asNumber(props.min, 0);
  const max = () => {
    const lower = min();
    const upper = asNumber(props.max, Math.max(lower, 100));
    return upper < lower ? lower : upper;
  };
  const step = () => {
    const value = asNumber(props.step, 1);
    return value < 0 ? 0 : value;
  };
  const format = () => asString(props.format, "number");
  const initial = asNumber(
    props.initial,
    asNumber(props.defaultValue, asNumber(props.min, 0)),
  );
  const control = createControlValue(props, initial);
  const value = () => control.read(asNumber, min());
  const display = () => formatSliderValue(value(), format(), min(), max());

  const handleChange = (event: { value: unknown }): void => {
    const raw = event?.value;
    const next = Array.isArray(raw) ? raw[0] : raw;
    if (typeof next !== "number" || !Number.isFinite(next)) return;
    control.write(next);
    emitChange(props, { value: next });
  };

  return (
    <View class="gap-1.5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-sm font-medium text-foreground">{label()}</Text>
        <Text class="text-sm text-muted-foreground">{display()}</Text>
      </View>
      <BaseSlider
        class="min-h-11 w-full disabled:opacity-50"
        accessibilityLabel={label()}
        value={value()}
        min={min()}
        max={max()}
        step={step()}
        disabled={isDisabled(props)}
        trackClass="h-11 justify-center rounded-(--radius) transition-opacity duration-150 ease-out hover:opacity-95 active:opacity-90 disabled:opacity-50 motion-reduce:transition-none"
        indicatorClass="h-1.5 rounded-full bg-muted disabled:opacity-50"
        rangeClass="rounded-full bg-primary disabled:opacity-40"
        thumbClass="size-5 rounded-full border-2 border-primary bg-background shadow-sm transition-transform duration-150 ease-out hover:scale-105 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:border-muted-foreground disabled:opacity-40 motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100"
        onChange={handleChange}
      />
    </View>
  );
}
