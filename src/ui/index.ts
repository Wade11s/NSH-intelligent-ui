/**
 * Public UI barrel for the built-in `answer-ui` library (SPEC §5).
 *
 * Exports the default `builtinComponents()` registration map, every built-in
 * implementation, the per-group component maps, canonical spec aliases and
 * Canvas recorder helpers/types. Implementation names carry the `Impl`
 * suffix so they never shadow the NSH `Canvas`/`Text`/`Image` primitives.
 */

export { builtinComponents } from "./builtin-components";

// Component implementations (SPEC §5.0-§5.3).
export { BoxImpl } from "./box";
export { TextImpl } from "./text";
export {
  CanvasImpl,
  createCanvasImpl,
  type CanvasDrawHooks,
  type CanvasFrame,
} from "./canvas";
export { CardImpl } from "./card";
export { ROW_DEFAULT_GAP, ROW_STACK_WIDTH, RowImpl } from "./row";
export { SliderImpl } from "./slider";
export { SwitchImpl } from "./switch";
export { CheckboxImpl } from "./checkbox";
export {
  InputImpl,
  createInputSubmitGuard,
  type InputSubmitGuard,
} from "./input";
export { SelectImpl } from "./select";
export { ButtonImpl } from "./button";
export { StatImpl } from "./stat";
export { ProgressImpl } from "./progress";
export { ChartImpl } from "./chart";
export { DiffImpl } from "./diff";
export { ImageImpl } from "./image";

// Per-group registrations, specs and canonical types.
export * from "./specs-primitives";
export * from "./specs-canvas";
export * from "./specs-layout";
export * from "./specs-inputs";
export * from "./specs-display";

// Canvas command recorder helpers and types (SPEC §5.0).
export * from "./canvas-recorder";

// Control helpers for host implementations and theme-ecosystem wrappers.
export {
  asBoolean,
  asNumber,
  asString,
  callAction,
  createControlValue,
  emitChange,
  formatSliderValue,
  isBusy,
  isDisabled,
  labelOf,
  normalizeOptions,
  type ControlProps,
  type ControlValue,
} from "./controls-shared";

// Theme ecosystem component merging (NSH-aware; pure token helpers live in
// `nsh-intelligent-ui/theme`).
export {
  answerThemeComponents,
  resolveAnswerThemeKit,
  type ResolvedAnswerThemeKit,
} from "./theme";
