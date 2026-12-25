/**
 * `Row` container (SPEC §5.1): side-by-side flex row or equal-column grid for
 * child blocks, stacking on narrow widths.
 *
 * Layout uses computed `ViewStyle` values from declared numeric/enum props
 * only (gap is clamped to 0..64 points); model `class`/`style` never reach
 * NSH views (the component spec drops them before implementation). Width is
 * observed with `onLayout` so a Row inside a narrow column also stacks, with
 * the reactive surface width as the pre-measurement fallback.
 */

import { signal, View, windowSize, type JSX } from "nsh";
import type { TextViewBlock, TextViewInline } from "nsh/base";

type RowAlign = "start" | "center" | "end" | "stretch";
type ClassInput<T> = T | (() => T);

interface RowRenderOptions {
  classes?: ClassInput<Record<string, string | null | undefined>>;
  rootClass?: ClassInput<string>;
  testID?: string;
  surfaceTone?: () => string;
}

interface RowProps {
  gap?: unknown;
  align?: unknown;
  wrap?: unknown;
  columns?: unknown;
  blocks?: unknown;
  renderBlocks?: unknown;
  renderBlock?: unknown;
  surfaceTone?: unknown;
  id?: unknown;
  children?: JSX.Element;
}

/** Container/viewport width below which a multi-column Row stacks. */
export const ROW_STACK_WIDTH = 520;
/** Default gap in points when `gap` is omitted or not a finite number. */
export const ROW_DEFAULT_GAP = 12;
const MAX_GAP = 64;
const MAX_COLUMNS = 8;

const ALIGNS: readonly RowAlign[] = ["start", "center", "end", "stretch"];
const ALIGN_STYLE: Record<RowAlign, "start" | "center" | "end" | "stretch"> = {
  start: "start",
  center: "center",
  end: "end",
  stretch: "stretch",
};

function normalizeAlign(value: unknown): RowAlign | undefined {
  return typeof value === "string" &&
    (ALIGNS as readonly string[]).indexOf(value) >= 0
    ? (value as RowAlign)
    : undefined;
}

function gapValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return ROW_DEFAULT_GAP;
  }
  return Math.max(0, Math.min(MAX_GAP, value));
}

/** Column count for grid mode; 0 means plain flex row. */
function columnsValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const floored = Math.floor(value);
  if (floored < 2) return 0;
  return Math.min(floored, MAX_COLUMNS);
}

function isComponentMarker(item: TextViewInline): boolean {
  return (
    item.type === "custom" &&
    (item.name === "IUINode" || item.name === "IUIGroup")
  );
}

function isBlankInline(item: TextViewInline): boolean {
  return item.type === "text" && item.text.trim().length === 0;
}

/**
 * Top-level child blocks of a Row. Consecutive component tags without blank
 * lines arrive as one paragraph holding inline component markers (plus the
 * whitespace between them); each marker becomes its own item so `columns`,
 * `gap`, `align` and `wrap` apply to it.
 */
function rowBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
  const result: TextViewBlock[] = [];
  for (const block of blocks) {
    if (block.type !== "paragraph") {
      result.push(block);
      continue;
    }
    const content = block.content;
    if (!content.some(isComponentMarker)) {
      result.push(block);
      continue;
    }
    let run: TextViewInline[] = [];
    const flushRun = (): void => {
      if (run.length === 0) return;
      if (run.some((item) => !isBlankInline(item))) {
        result.push({ ...block, content: run });
      }
      run = [];
    };
    for (const item of content) {
      if (isComponentMarker(item)) {
        flushRun();
        result.push(item as TextViewBlock);
      } else if (isBlankInline(item)) {
        // Whitespace between block-level child components is not an item.
      } else {
        run.push(item);
      }
    }
    flushRun();
  }
  return result;
}

export function RowImpl(props: RowProps): JSX.Element {
  const measuredWidth = signal(0);

  const layoutWidth = (): number => {
    const own = measuredWidth();
    if (own > 0) return own;
    const surface = windowSize();
    return surface !== null && typeof surface.width === "number"
      ? surface.width
      : 0;
  };
  const columns = (): number => columnsValue(props.columns);
  const stacked = (): boolean =>
    columns() >= 2 && layoutWidth() < ROW_STACK_WIDTH;

  const containerStyle = () => {
    const gap = gapValue(props.gap);
    const cols = columns();
    const align = normalizeAlign(props.align);
    const alignItems = align !== undefined ? ALIGN_STYLE[align] : undefined;
    if (cols >= 2) {
      if (stacked()) {
        return {
          display: "flex" as const,
          flexDirection: "column" as const,
          gap,
          ...(alignItems !== undefined ? { alignItems } : {}),
        };
      }
      return {
        display: "grid" as const,
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gap,
        ...(alignItems !== undefined ? { alignItems } : {}),
      };
    }
    return {
      display: "flex" as const,
      flexDirection: "row" as const,
      gap,
      ...(props.wrap === true ? { flexWrap: "wrap" as const } : {}),
      ...(alignItems !== undefined ? { alignItems } : {}),
    };
  };

  const handleLayout = (event: {
    bounds: { size: { width: number } };
  }): void => {
    const width = event?.bounds?.size?.width;
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) {
      return;
    }
    if (Math.abs(measuredWidth() - width) > 0.5) measuredWidth.set(width);
  };

  const inheritedTone = (): string =>
    typeof props.surfaceTone === "function"
      ? (props.surfaceTone as () => string)()
      : "";

  const renderBlock =
    typeof props.renderBlock === "function"
      ? props.renderBlock
      : props.renderBlocks;
  const rawBlocks = props.blocks;
  const blocks: TextViewBlock[] = Array.isArray(rawBlocks)
    ? rowBlocks(rawBlocks as TextViewBlock[])
    : [];
  const testID = typeof props.id === "string" ? props.id : undefined;

  if (typeof renderBlock === "function" && blocks.length > 0) {
    const renderChild = renderBlock as (
      block: TextViewBlock,
      options?: RowRenderOptions,
    ) => JSX.Element;
    const items = blocks.map((block) =>
      renderChild(block, {
        rootClass: inheritedTone,
        surfaceTone: inheritedTone,
      }),
    );
    return (
      <View
        testID={testID}
        style={containerStyle()}
        onLayout={handleLayout}
      >
        {items}
      </View>
    );
  }

  return (
    <View testID={testID} style={containerStyle()} onLayout={handleLayout}>
      {props.children}
    </View>
  );
}
