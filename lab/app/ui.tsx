/**
 * Lab host `ui` layer: tokenized wrappers around `nsh/base` controls.
 * Feature screens import these instead of styling `nsh/base` controls inline.
 */

import { Text, View, type JSX } from "nsh";
import {
  Button as BaseButton,
  Input as BaseInput,
  Select as BaseSelect,
  type SelectItem,
} from "nsh/base";

export type LabButtonTone = "primary" | "secondary" | "ghost" | "destructive";

const BUTTON_BASE =
  "min-h-11 flex-row items-center justify-center gap-2 rounded-(--radius) px-3 py-2 text-sm font-medium transition-all duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100";
const BUTTON_BASE_SM =
  "min-h-11 md:min-h-8 flex-row items-center justify-center gap-1.5 rounded-(--radius) px-2.5 py-1 text-xs font-medium transition-all duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100";

function buttonClass(tone: LabButtonTone, size: "sm" | "md"): string {
  const base = size === "sm" ? BUTTON_BASE_SM : BUTTON_BASE;
  switch (tone) {
    case "secondary":
      return `${base} border border-border bg-secondary text-secondary-foreground hover:opacity-95 active:opacity-90`;
    case "ghost":
      return `${base} bg-transparent text-foreground hover:bg-muted active:bg-muted`;
    case "destructive":
      return `${base} bg-destructive text-primary-foreground hover:opacity-95 active:opacity-90`;
    case "primary":
    default:
      return `${base} bg-primary text-primary-foreground hover:opacity-95 active:opacity-90`;
  }
}

function buttonTextClass(tone: LabButtonTone, size: "sm" | "md"): string {
  const textSize = size === "sm" ? "text-xs" : "text-sm";
  switch (tone) {
    case "secondary":
      return `${textSize} font-medium text-secondary-foreground`;
    case "ghost":
      return `${textSize} font-medium text-foreground`;
    case "destructive":
      return `${textSize} font-medium text-primary-foreground`;
    case "primary":
    default:
      return `${textSize} font-medium text-primary-foreground`;
  }
}

export function LabButton(props: {
  label: string;
  onPress?: () => void;
  tone?: LabButtonTone;
  size?: "sm" | "md";
  disabled?: boolean;
  selected?: boolean;
  expanded?: boolean | null;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
}): JSX.Element {
  const tone = (): LabButtonTone => props.tone ?? "primary";
  const size = (): "sm" | "md" => props.size ?? "md";
  const disabled = (): boolean => props.disabled === true;
  const selected = (): boolean => props.selected === true;
  return (
    <BaseButton
      testID={props.testID}
      class={`${buttonClass(tone(), size())} ${props.class ?? ""}`}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={disabled()}
      selected={selected()}
      expanded={props.expanded ?? null}
      onPress={() => {
        if (disabled()) return;
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      <Text class={buttonTextClass(tone(), size())}>{props.label}</Text>
    </BaseButton>
  );
}

/** Compact sidebar navigation row with a leading status dot. */
export function LabNavItem(props: {
  label: string;
  selected?: boolean;
  dot?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  testID?: string;
}): JSX.Element {
  const selected = (): boolean => props.selected === true;
  return (
    <BaseButton
      testID={props.testID}
      class="min-h-11 md:min-h-9 w-full flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 transition-colors duration-150 ease-out hover:bg-sidebar-accent active:opacity-90 focus-visible:ring-2 focus-visible:ring-sidebar-ring selected:bg-sidebar-accent motion-reduce:transition-none"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      selected={selected()}
      onPress={() => {
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      {props.dot !== false ? (
        <View
          class={`size-2 shrink-0 rounded-full ${
            selected() ? "bg-sidebar-primary" : "bg-muted-foreground"
          }`}
        />
      ) : null}
      <Text
        class={`flex-1 text-sm ${
          selected()
            ? "font-medium text-sidebar-accent-foreground"
            : "text-sidebar-foreground"
        }`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

/** Small tokenized pill used for badges and metadata. */
export function LabBadge(props: {
  label: string;
  tone?: "muted" | "primary";
}): JSX.Element {
  const tone = (): "muted" | "primary" => props.tone ?? "muted";
  return (
    <View
      class={`rounded-full px-2 py-0.5 ${
        tone() === "primary"
          ? "bg-primary text-primary-foreground"
          : "bg-muted text-muted-foreground"
      }`}
    >
      <Text
        class={`text-xs font-medium ${
          tone() === "primary" ? "text-primary-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** Full-width two-line list button for the scenario sidebar. */
export function LabListButton(props: {
  label: string;
  detail?: string;
  category?: string;
  selected?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  testID?: string;
}): JSX.Element {
  return (
    <BaseButton
      testID={props.testID}
      class="min-h-11 w-full flex-row items-start justify-start gap-2 rounded-(--radius) border border-border bg-card px-3 py-2 transition-all duration-150 ease-out hover:bg-muted active:opacity-90 focus-visible:ring-2 focus-visible:ring-ring selected:border-primary selected:bg-muted motion-reduce:transition-none"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      selected={props.selected === true}
      onPress={() => {
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      <View class="w-full items-start gap-0.5">
        <Text class="text-xs font-medium text-muted-foreground">
          {props.category ?? "scenario"}
        </Text>
        <Text class="text-sm font-medium text-foreground">{props.label}</Text>
        <Text class="text-xs text-muted-foreground">{props.detail ?? ""}</Text>
      </View>
    </BaseButton>
  );
}

/** Compact search field for the sidebar. */
export function LabSearchField(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  testID?: string;
}): JSX.Element {
  return (
    <BaseInput
      testID={props.testID}
      role="textbox"
      class="min-h-11 md:min-h-8 w-full rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-sm text-foreground transition-colors duration-150 ease-out placeholder:text-muted-foreground hover:border-ring focus:border-ring focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
      accessibilityLabel={props.accessibilityLabel ?? "Search"}
      value={props.value}
      placeholder={props.placeholder ?? "Search…"}
      onChange={(event) => props.onChange(event.value)}
    />
  );
}

/** Labeled text field (visible label == accessibilityLabel). */
export function LabTextField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
  onSubmit?: () => void;
}): JSX.Element {
  const multiline = (): boolean => props.multiline === true;
  return (
    <View class={`gap-1 ${props.class ?? ""}`}>
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <BaseInput
        testID={props.testID}
        role="textbox"
        class={`rounded-(--radius) border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors duration-150 ease-out placeholder:text-muted-foreground hover:border-ring focus:border-ring focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring active:opacity-95 motion-reduce:transition-none ${
          multiline() ? "min-h-24" : "min-h-11"
        }`}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        value={props.value}
        placeholder={props.placeholder ?? ""}
        multiline={multiline()}
        submitBehavior={multiline() ? "newline" : "blurAndSubmit"}
        onChange={(event) => props.onChange(event.value)}
        onSubmit={() => {
          if (typeof props.onSubmit === "function") props.onSubmit();
        }}
      />
    </View>
  );
}

/** Labeled select field wrapping `nsh/base` Select with a tokenized trigger. */
export function LabSelectField(props: {
  label: string;
  value: string;
  items: SelectItem[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
}): JSX.Element {
  const selectedTitle = (): string => {
    for (const item of props.items) {
      if (item.value === props.value) return item.title;
    }
    return "";
  };
  return (
    <View class={`gap-1 ${props.class ?? ""}`}>
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <BaseSelect
        testID={props.testID}
        class="min-h-11 w-full focus-visible:ring-2 focus-visible:ring-ring"
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        items={props.items}
        value={props.value}
        placeholder={props.placeholder ?? "Select"}
        disabled={props.disabled === true}
        onChange={(event) => {
          if (typeof event.value === "string") props.onChange(event.value);
        }}
        trigger={
          <View
            class="min-h-11 w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-input bg-background px-3 py-2 transition-colors duration-150 ease-out hover:border-ring active:opacity-95 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
            disabled={props.disabled === true}
          >
            <Text class="text-sm text-foreground">
              {selectedTitle().length > 0 ? selectedTitle() : (props.placeholder ?? "Select")}
            </Text>
            <View class="size-2 rotate-45 border-b-2 border-r-2 border-muted-foreground" />
          </View>
        }
        empty={<Text class="p-3 text-sm text-muted-foreground">No options</Text>}
        popupClass="rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
        listClass="max-h-64"
        itemClass="min-h-11 flex-row items-center rounded-sm px-3 py-2 text-sm text-popover-foreground focus:bg-muted selected:bg-muted selected:font-medium"
      />
    </View>
  );
}
