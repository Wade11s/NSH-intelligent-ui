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

// Built-in answer-ui library (SPEC §5): default registration map, component
// implementations, per-group maps/specs and Canvas recorder helpers.
export * from "./ui/index";
