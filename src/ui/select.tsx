/** Built-in `Select` control wrapping `nsh/base` Select (SPEC §5.2, §6). */

import { computed, reduceMotion, Text, View, type JSX } from "nsh";
import { Select as BaseSelect } from "nsh/base";
import {
  createControlValue,
  emitChange,
  isDisabled,
  labelOf,
  normalizeOptions,
  asString,
  type ControlProps,
} from "./controls-shared";

export interface SelectPopupClasses {
  popupClass: string;
  popupStartingClass: string | null;
}

/** Pure popup motion classes for a given reduced-motion preference. */
export function selectPopupClasses(reducedMotion: boolean): SelectPopupClasses {
  const base = "rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
  if (reducedMotion) {
    return { popupClass: base, popupStartingClass: null };
  }
  return {
    popupClass: `${base} transition-all duration-150 ease-out motion-reduce:transition-none`,
    popupStartingClass: "opacity-0 scale-95",
  };
}

export function SelectImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Select");
  const popup = () => selectPopupClasses(reduceMotion());
  const placeholder = () => asString(props.placeholder, "Select an option");
  const items = computed(() => normalizeOptions(props.options));
  const initial =
    typeof props.initial === "string"
      ? props.initial
      : typeof props.defaultValue === "string"
        ? props.defaultValue
        : null;
  const control = createControlValue<string | null>(props, initial);
  const value = () =>
    control.read((raw, fallback) => {
      if (raw === null) return null;
      if (typeof raw === "string") return raw;
      if (typeof raw === "number") return String(raw);
      return fallback;
    }, null);
  const selectedTitle = () => {
    const current = value();
    if (current === null) return "";
    const match = items().find((item) => item.value === current);
    return match ? match.title : "";
  };

  const handleChange = (event: { value: string | null }): void => {
    const next = typeof event?.value === "string" ? event.value : null;
    control.write(next);
    emitChange(props, { value: next ?? "" });
  };

  return (
    <View class="gap-1.5">
      <Text class="text-sm font-medium text-foreground">{label()}</Text>
      <BaseSelect
        class="min-h-11 w-full focus-visible:ring-2 focus-visible:ring-ring"
        accessibilityLabel={label()}
        items={items()}
        value={value()}
        placeholder={placeholder()}
        disabled={isDisabled(props)}
        onChange={handleChange}
        trigger={
          <View
            class="min-h-11 w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-input bg-background px-3 py-2 transition-colors duration-150 ease-out hover:border-ring active:opacity-95 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
            disabled={isDisabled(props)}
          >
            <Text
              class={
                selectedTitle().length > 0
                  ? "text-sm text-foreground"
                  : "text-sm text-muted-foreground"
              }
            >
              {selectedTitle().length > 0 ? selectedTitle() : placeholder()}
            </Text>
            <View class="size-2 rotate-45 border-b-2 border-r-2 border-muted-foreground" />
          </View>
        }
        empty={
          <Text class="p-3 text-sm text-muted-foreground">No options</Text>
        }
        popupClass={popup().popupClass}
        popupStartingClass={popup().popupStartingClass}
        listClass="max-h-64"
        itemClass="min-h-11 flex-row items-center rounded-sm px-3 py-2 text-sm text-popover-foreground focus:bg-muted selected:bg-muted selected:font-medium"
      />
    </View>
  );
}
