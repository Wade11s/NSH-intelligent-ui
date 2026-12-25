/** Built-in `Input` control wrapping `nsh/base` Input (SPEC §5.2, §6). */

import { cleanup, Text, View, type JSX } from "nsh";
import { Input as BaseInput } from "nsh/base";
import {
  asString,
  callAction,
  createControlValue,
  emitChange,
  labelOf,
  type ControlProps,
} from "./controls-shared";

const KEYBOARD_TYPES = new Set([
  "default",
  "decimal-pad",
  "email-address",
  "url",
]);

type KeyboardType = "default" | "decimal-pad" | "email-address" | "url";

/**
 * Composition/submit guard (SPEC §5.2 CJK composition).
 *
 * The platform ends composition just before it reports the Return key that
 * caused it, so a submit arriving in that same step is suppressed. The
 * suppression is short-lived: the next tick and any normal onChange clear it,
 * so a candidate-commit Return that produces no submit cannot swallow a later
 * genuine submit.
 */
export interface InputSubmitGuard {
  composition(composing: boolean): void;
  keyPress(key: string): void;
  change(): void;
  shouldSubmit(): boolean;
  dispose(): void;
}

export function createInputSubmitGuard(): InputSubmitGuard {
  let composing = false;
  let compositionEnded = false;
  let suppressNextSubmit = false;
  let endTimer: ReturnType<typeof setTimeout> | undefined;

  const clearEndTimer = (): void => {
    if (endTimer !== undefined) {
      clearTimeout(endTimer);
      endTimer = undefined;
    }
  };

  return {
    composition(nextComposing: boolean): void {
      if (nextComposing) {
        composing = true;
        compositionEnded = false;
        suppressNextSubmit = false;
        clearEndTimer();
        return;
      }
      if (!composing) return;
      composing = false;
      compositionEnded = true;
      clearEndTimer();
      endTimer = setTimeout(() => {
        endTimer = undefined;
        if (!composing) {
          compositionEnded = false;
          suppressNextSubmit = false;
        }
      }, 0);
    },
    keyPress(key: string): void {
      if (key !== "Enter") {
        compositionEnded = false;
        return;
      }
      if (compositionEnded && !composing) {
        suppressNextSubmit = true;
        compositionEnded = false;
      }
    },
    change(): void {
      if (!composing) {
        compositionEnded = false;
        suppressNextSubmit = false;
      }
    },
    shouldSubmit(): boolean {
      if (composing) return false;
      if (suppressNextSubmit) {
        suppressNextSubmit = false;
        return false;
      }
      return true;
    },
    dispose(): void {
      clearEndTimer();
    },
  };
}

export function InputImpl(props: ControlProps): JSX.Element {
  const label = () => labelOf(props, "Input");
  const placeholder = () => asString(props.placeholder, "");
  const multiline = () => props.multiline === true;
  const keyboardType = (): KeyboardType => {
    const raw = props.keyboardType;
    return typeof raw === "string" && KEYBOARD_TYPES.has(raw)
      ? (raw as KeyboardType)
      : "default";
  };
  const initial = typeof props.initial === "string" ? props.initial : "";
  const control = createControlValue(props, initial);
  const value = () => control.read(asString, "");
  const guard = createInputSubmitGuard();
  cleanup(() => guard.dispose());

  const handleChange = (event: { value: string }): void => {
    const next = typeof event?.value === "string" ? event.value : "";
    guard.change();
    control.write(next);
    emitChange(props, { value: next });
  };

  const handleKeyPress = (event: { key: string }): void => {
    guard.keyPress(typeof event?.key === "string" ? event.key : "");
  };

  const handleSubmit = (event: { text: string }): void => {
    if (!guard.shouldSubmit()) return;
    const text = typeof event?.text === "string" ? event.text : value();
    callAction(props, "submit", { text });
  };

  const handleComposition = (event: { composing: boolean }): void => {
    guard.composition(event?.composing === true);
  };

  return (
    <View class="gap-1.5">
      <Text class="text-sm font-medium text-foreground">{label()}</Text>
      <BaseInput
        class={`rounded-(--radius) border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors duration-150 ease-out placeholder:text-muted-foreground hover:border-ring focus:border-ring focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring active:opacity-95 motion-reduce:transition-none ${
          multiline() ? "min-h-24" : "min-h-11"
        }`}
        accessibilityLabel={label()}
        value={value()}
        placeholder={placeholder()}
        multiline={multiline()}
        keyboardType={keyboardType()}
        submitBehavior={
          multiline()
            ? typeof props.submit === "function"
              ? "submit"
              : "newline"
            : "blurAndSubmit"
        }
        onChange={handleChange}
        onKeyPress={handleKeyPress}
        onSubmit={handleSubmit}
        onCompositionChange={handleComposition}
      />
    </View>
  );
}
