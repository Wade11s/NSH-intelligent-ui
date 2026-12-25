/**
 * `<Canvas>` component spec and host registration (SPEC §5.0, §3.7).
 *
 * `canvasSpec` is the same spec as `src/prompt/builtin-specs.ts` (single
 * source of truth for the prompt builder, `checkAnswer` and the registry), so
 * there is no drift between model-facing documentation and runtime props.
 */

import type { ComponentsInput } from "../answer/types";
import { builtinSpecMap } from "../prompt/builtin-specs";
import { CanvasImpl } from "./canvas";

export const canvasSpec = builtinSpecMap().Canvas;

export const canvasComponent: ComponentsInput = {
  Canvas: {
    spec: canvasSpec,
    impl: CanvasImpl,
  },
};

export default canvasComponent;
