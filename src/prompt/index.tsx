/** Prompt builder and pure checkAnswer validator (SPEC §7.4, IU-014). */
export * from "./builtin-specs";
export * from "./examples";
export * from "./prompt";
export * from "./check";
export * from "./cli";
export type {
  Diagnostic,
  DiagnosticCode,
  DiagnosticSeverity,
} from "../protocol/diagnostics";
export {
  validateComponent,
  validateComponentSpec,
  validateProps,
  type PropSpec,
  type EventSpec,
  type ComponentSpec,
} from "../protocol/index";
export {
  validateLogicBlocks,
  validateLogicSource,
  extractLogicFences,
} from "../logic/index";
