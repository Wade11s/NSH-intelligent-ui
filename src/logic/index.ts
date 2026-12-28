/** IU-Logic blocks: bounded JS-like subset parser/interpreter (SPEC §3.5.1). */
export * from "./budget";
export * from "./ast";
export * from "./tokenizer";
export * from "./parser";
export * from "./interpreter";
export * from "./registry";
export * from "./fences";
export * from "./integration";
export {
  isValidCanvasColorValue,
  isValidCanvasRadius,
  isValidCanvasStrokeWidth,
  CANVAS_MIN_RADIUS,
  CANVAS_MAX_RADIUS,
  CANVAS_MIN_STROKE_WIDTH,
  CANVAS_MAX_STROKE_WIDTH,
} from "./canvas-rules";
