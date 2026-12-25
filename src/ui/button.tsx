/** Built-in `Button` control wrapping `nsh/base` Button (SPEC §5.2, §6). */

import { Text, View, type JSX } from "nsh";
import { Button as BaseButton, Progress as BaseProgress } from "nsh/base";
import {
  callAction,
  isBusy,
  isDisabled,
  labelOf,
  type ControlProps,
} from "./controls-shared";

type Tone = "primary" | "secondary" | "ghost" | "destructive";

const TONES = new Set(["primary", "secondary", "ghost", "destructive"]);

function toneOf(props: ControlProps): Tone {
  const raw = props.tone;
  return typeof raw === "string" && TONES.has(raw) ? (raw as Tone) : "primary";
}

/** Shared Button base classes (motion tokens + focus/disabled states). */
export const BUTTON_BASE_CLASS =
  "min-h-11 flex-row items-center justify-center gap-2 rounded-(--radius) px-4 py-2 text-sm font-medium transition-all duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100";

function buttonClass(tone: Tone): string {
  const base = BUTTON_BASE_CLASS;
  switch (tone) {
    case "secondary":
      return `${base} border border-border bg-secondary text-secondary-foreground hover:opacity-95 active:opacity-90`;
    case "ghost":
      return `${base} bg-transparent text-foreground hover:bg-muted active:bg-muted`;
    case "destructive":
      return `${base} bg-destructive text-background hover:opacity-95 active:opacity-90`;
    case "primary":
    default:
      return `${base} bg-primary text-primary-foreground hover:opacity-95 active:opacity-90`;
  }
}

function textClass(tone: Tone): string {
  switch (tone) {
    case "secondary":
      return "text-sm font-medium text-secondary-foreground";
    case "ghost":
      return "text-sm font-medium text-foreground";
    case "destructive":
      return "text-sm font-medium text-background";
    case "primary":
    default:
      return "text-sm font-medium text-primary-foreground";
  }
}

function progressTrackClass(tone: Tone): string {
  switch (tone) {
    case "secondary":
      return "h-1 w-8 overflow-hidden rounded-full bg-secondary-foreground/25";
    case "ghost":
      return "h-1 w-8 overflow-hidden rounded-full bg-foreground/20";
    case "destructive":
      return "h-1 w-8 overflow-hidden rounded-full bg-background/25";
    case "primary":
    default:
      return "h-1 w-8 overflow-hidden rounded-full bg-primary-foreground/25";
  }
}

function progressIndicatorClass(tone: Tone): string {
  switch (tone) {
    case "secondary":
      return "h-1 w-4 rounded-full bg-secondary-foreground animate-pulse motion-reduce:animate-none";
    case "ghost":
      return "h-1 w-4 rounded-full bg-foreground animate-pulse motion-reduce:animate-none";
    case "destructive":
      return "h-1 w-4 rounded-full bg-background animate-pulse motion-reduce:animate-none";
    case "primary":
    default:
      return "h-1 w-4 rounded-full bg-primary-foreground animate-pulse motion-reduce:animate-none";
  }
}

export function ButtonImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Button");
  const tone = () => toneOf(props);
  const busy = () => isBusy(props);
  const disabled = () => isDisabled(props) || busy();

  const handlePress = (): void => {
    if (disabled()) return;
    callAction(props, "onPress");
  };

  return (
    <BaseButton
      class={buttonClass(tone())}
      accessibilityLabel={label()}
      disabled={disabled()}
      busy={busy()}
      onPress={handlePress}
    >
      <View class="flex-row items-center justify-center gap-2">
        {busy() ? (
          <BaseProgress
            indeterminate
            accessibilityLabel={`${label()} in progress`}
            trackClass={progressTrackClass(tone())}
            indicatorClass={progressIndicatorClass(tone())}
          />
        ) : null}
        <Text class={textClass(tone())}>{label()}</Text>
      </View>
    </BaseButton>
  );
}
