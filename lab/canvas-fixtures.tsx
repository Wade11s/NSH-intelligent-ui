import type { ComponentsInput } from "nsh-intelligent-ui";
import {
  createCanvasImpl,
  type CanvasDrawHooks,
} from "../src/ui/canvas";
import { canvasSpec } from "../src/ui/specs-canvas";

/** Canvas registration with optional frame/surface hooks for L2 tests. */
export function canvasProbeComponents(
  hooks?: CanvasDrawHooks,
): ComponentsInput {
  return {
    Canvas: {
      spec: canvasSpec,
      impl:
        hooks !== undefined
          ? createCanvasImpl(hooks)
          : createCanvasImpl(),
    },
  };
}
