/**
 * `<Canvas>` host component (SPEC §5.0).
 *
 * Wraps the NSH `Canvas` primitive and renders the answer's named logic
 * function in Canvas draw mode through the answer-scoped runtime prop
 * `runCanvasDraw` (never locally compiled, never `eval`). The draw function
 * receives the current box size `(w, h)`, runs read-only for state/actions,
 * and emits token-only commands through the Canvas recorder. The logic
 * function is re-executed reactively when state it reads changes, when the
 * box resizes, or when a later `logic` fence registers the draw function
 * (`logicVersion` runtime prop).
 *
 * Runtime props consumed (injected by `<IntelligentAnswer>` in `answer.tsx`,
 * set after model attrs so unlisted model attrs can never override them):
 *   - `logicVersion: () => number` — reactive logic table revision;
 *   - `runCanvasDraw: CanvasRunner` — allowLogic-guarded Canvas draw runner
 *     bound to this answer's store/LogicRuntime;
 *   - `reportDiagnostic: (d: Diagnostic) => void` — answer diagnostic sink.
 *
 * Failure modes (missing/invalid draw function, unknown helper, raw color,
 * read-only violation, step/op budget overflow, allowLogic=false) render a
 * stable placeholder card showing the accessibility label and record
 * diagnostics via the answer store; the rest of the answer keeps rendering.
 */

import {
  Canvas as NshCanvas,
  computed,
  effect,
  signal,
  Text,
  View,
  type JSX,
} from "nsh";
import {
  createDiagnostic,
  type Diagnostic,
  type DiagnosticCode,
  W_CANVAS_INVALID,
} from "../protocol/diagnostics";
import type { CanvasRunner, HostComponentImpl } from "../answer/types";
import {
  executeCanvasCommands,
  runCanvasDrawWithRunner,
  type CanvasDrawCommand,
} from "./canvas-recorder";

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface CanvasFrame {
  readonly ok: boolean;
  readonly commands: readonly CanvasDrawCommand[];
  readonly diagnostics: readonly Diagnostic[];
  readonly width: number;
  readonly height: number;
  readonly pending: boolean;
}

export interface CanvasDrawHooks {
  /** Test/observability hook called after each frame computation. */
  onFrame?: (frame: CanvasFrame) => void;
  /** Test/observability hook called once per native Canvas surface mount. */
  onSurfaceMount?: () => void;
}

const MIN_CANVAS_HEIGHT = 40;
const MAX_CANVAS_HEIGHT = 1200;
const DEFAULT_CANVAS_HEIGHT = 180;

function clampHeight(value: unknown): number {
  const numeric =
    typeof value === "number" && Number.isFinite(value)
      ? value
      : DEFAULT_CANVAS_HEIGHT;
  return Math.min(
    MAX_CANVAS_HEIGHT,
    Math.max(MIN_CANVAS_HEIGHT, Math.round(numeric)),
  );
}

function failureFrame(
  code: DiagnosticCode,
  message: string,
  key: string | undefined,
  attr: string,
  detail?: unknown,
): CanvasFrame {
  const diagnostic = createDiagnostic(code, message, {
    ...(key !== undefined ? { key } : {}),
    attr,
    ...(detail !== undefined ? { detail } : {}),
  });
  return {
    ok: false,
    commands: [],
    diagnostics: [diagnostic],
    width: 0,
    height: 0,
    pending: false,
  };
}

/**
 * Native Canvas surface. A component body runs once per mount, so
 * `onSurfaceMount` firing more than once proves the branch was rebuilt.
 */
function CanvasSurface(props: {
  frame: () => CanvasFrame;
  label: () => string;
  onMount?: () => void;
}): JSX.Element {
  if (typeof props.onMount === "function") {
    const onMount = props.onMount;
    effect(() => {
      try {
        onMount();
      } catch {
        // Test/observability hooks must never break rendering.
      }
    });
  }
  return (
    <NshCanvas
      accessibilityLabel={props.label()}
      role="image"
      style={{ width: "100%", height: "100%" }}
      draw={(cx, size) => {
        const current = props.frame();
        if (!current.ok) return;
        executeCanvasCommands(cx, current.commands, {
          width: size.width,
          height: size.height,
        });
      }}
    />
  );
}

function CanvasPlaceholder(props: { label: () => string }): JSX.Element {
  return (
    <View
      accessibilityLabel={props.label()}
      role="image"
      class="items-center justify-center rounded-(--radius) border border-border bg-muted p-3"
      style={{ width: "100%", height: "100%" }}
    >
      <Text class="text-sm text-muted-foreground">{props.label()}</Text>
    </View>
  );
}

function CanvasView(
  props: Record<string, any>,
  hooks?: CanvasDrawHooks,
): JSX.Element {
  const nodeKey =
    typeof props.id === "string"
      ? props.id
      : typeof props.key === "string"
        ? props.key
        : undefined;
  const runner =
    typeof props.runCanvasDraw === "function"
      ? (props.runCanvasDraw as CanvasRunner)
      : undefined;
  const logicVersion =
    typeof props.logicVersion === "function"
      ? (props.logicVersion as () => number)
      : undefined;
  const layoutWidth = signal(0);
  const layoutHeight = signal(0);

  const readLabel = (): string => {
    const raw = props.label;
    return typeof raw === "string" && raw.trim().length > 0 ? raw : "Canvas";
  };
  const hasValidLabel = (): boolean => {
    const raw = props.label;
    return typeof raw === "string" && raw.trim().length > 0;
  };
  const readHeight = (): number => clampHeight(props.height);
  const readDrawName = (): string => {
    const raw = props.draw;
    return typeof raw === "string" ? raw.trim() : "";
  };

  const frame = computed<CanvasFrame>(() => {
    if (logicVersion !== undefined) logicVersion();
    const validLabel = hasValidLabel();
    const name = readDrawName();
    const propHeight = readHeight();
    if (!validLabel) {
      return failureFrame(
        W_CANVAS_INVALID,
        "Canvas label must be a non-empty string",
        nodeKey,
        "label",
        { component: "Canvas" },
      );
    }
    const width = layoutWidth();
    const measuredHeight = layoutHeight();
    const height = measuredHeight > 0 ? measuredHeight : propHeight;
    if (width <= 0) {
      return {
        ok: true,
        commands: [],
        diagnostics: [],
        width: 0,
        height,
        pending: true,
      };
    }
    if (name.length === 0) {
      return failureFrame(
        W_CANVAS_INVALID,
        "Canvas draw prop must name a logic function",
        nodeKey,
        "draw",
        { component: "Canvas", reason: "missing-or-invalid" },
      );
    }
    if (runner === undefined) {
      return failureFrame(
        W_CANVAS_INVALID,
        "Canvas logic runtime is unavailable",
        nodeKey,
        "draw",
        { component: "Canvas" },
      );
    }
    const result = runCanvasDrawWithRunner({
      runner,
      draw: name,
      width,
      height,
      ...(nodeKey !== undefined ? { key: nodeKey } : {}),
      attr: "draw",
    });
    if (!result.ok) {
      return {
        ok: false,
        commands: [],
        diagnostics: result.diagnostics,
        width,
        height,
        pending: false,
      };
    }
    return {
      ok: true,
      commands: result.commands,
      diagnostics: result.diagnostics,
      width,
      height,
      pending: false,
    };
  });

  // Boolean branch key: state redraws change `frame` but not `ok`, so the
  // native Canvas surface is NOT rebuilt/remounted on each redraw.
  const ok = computed<boolean>(() => frame().ok, { equals: Object.is });

  effect(() => {
    const current = frame();
    if (hooks !== undefined && typeof hooks.onFrame === "function") {
      try {
        hooks.onFrame(current);
      } catch {
        // Test/observability hooks must never break rendering.
      }
    }
    if (
      current.diagnostics.length > 0 &&
      typeof props.reportDiagnostic === "function"
    ) {
      for (const diagnostic of current.diagnostics) {
        try {
          (props.reportDiagnostic as (diagnostic: Diagnostic) => void)(
            diagnostic,
          );
        } catch {
          // Diagnostic sink failures must never break rendering.
        }
      }
    }
  });

  return (
    <View
      style={{ width: "100%", height: readHeight() }}
      onLayout={(event) => {
        const size = event.bounds.size;
        if (typeof size.width === "number" && Number.isFinite(size.width)) {
          layoutWidth.set(size.width);
        }
        if (typeof size.height === "number" && Number.isFinite(size.height)) {
          layoutHeight.set(size.height);
        }
      }}
    >
      {ok() ? (
        <CanvasSurface
          frame={frame}
          label={readLabel}
          onMount={hooks?.onSurfaceMount}
        />
      ) : (
        <CanvasPlaceholder label={readLabel} />
      )}
    </View>
  );
}

/** Create a Canvas host component implementation with optional hooks. */
export function createCanvasImpl(hooks?: CanvasDrawHooks): HostComponentImpl {
  return (props: Record<string, any>): JSX.Element => CanvasView(props, hooks);
}

/** Default `<Canvas>` implementation (no hooks). */
export const CanvasImpl: HostComponentImpl = createCanvasImpl();
