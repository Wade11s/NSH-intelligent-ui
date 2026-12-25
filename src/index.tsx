/** NSH-intelligent-ui: iui/1 protocol and runtime (see docs/SPEC.md). */
export const PROTOCOL_VERSION = "iui/1";

export * from "./protocol/index";
export * from "./expr/index";
export * from "./logic/index";
export * from "./store/index";
export * from "./stream/index";
export * from "./answer/index";
export {
  PROMPT_VERSION,
  BUILTIN_COMPONENT_NAMES,
  BUILTIN_EXAMPLES,
  builtinSpecs,
  builtinSpecMap,
  buildSystemPrompt,
  checkAnswer,
  runCheckCli,
  type CheckAnswerOptions,
  type CheckAnswerResult,
  type CheckAnswerStats,
  type CheckAnswerBudget,
  type CheckCliIo,
  type CheckCliResult,
  type PromptExample,
  type PromptToolSpec,
  type PromptToolsInput,
  type SystemPromptOptions,
} from "./prompt/index";

// Low-level Canvas primitive (SPEC §5.0): safe token-only drawing surface.
export {
  CanvasImpl,
  createCanvasImpl,
  type CanvasDrawHooks,
  type CanvasFrame,
} from "./ui/canvas";
export { canvasComponent, canvasSpec } from "./ui/specs-canvas";
export {
  CANVAS_COLOR_TOKENS,
  CanvasRecorder,
  createCanvasRecorder,
  executeCanvasCommands,
  isCanvasColorToken,
  normalizeCanvasCommands,
  resolveCanvasColor,
  runCanvasDraw,
  runCanvasDrawWithRunner,
  validateCanvasCommand,
  type CanvasCircleCommand,
  type CanvasClearCommand,
  type CanvasCommandError,
  type CanvasCommandValidation,
  type CanvasDrawCommand,
  type CanvasDrawSize,
  type CanvasLineCommand,
  type CanvasPathCommand,
  type CanvasRectCommand,
  type CanvasRecorderOptions,
  type CanvasRecorderResult,
  type CanvasTextCommand,
  type CanvasTextSize,
  type CanvasTextWeight,
  type RunCanvasDrawOptions,
  type RunCanvasDrawWithRunnerOptions,
} from "./ui/canvas-recorder";

// Data display components (SPEC §5.3): Stat, Progress, Chart, Diff, Image.
export { StatImpl } from "./ui/stat";
export { ProgressImpl } from "./ui/progress";
export { ChartImpl } from "./ui/chart";
export { DiffImpl } from "./ui/diff";
export { ImageImpl } from "./ui/image";
export {
  statSpec,
  progressSpec,
  chartSpec,
  diffSpec,
  imageSpec,
  displayComponents,
  type DisplayComponents,
} from "./ui/specs-display";
