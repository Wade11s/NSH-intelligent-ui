/**
 * Low-level `Box` primitive (SPEC §5.0): token-only flexbox container.
 *
 * Every prop is an enum/boolean allowlist value; model-supplied `class`,
 * `style`, colors or arbitrary numbers never reach NSH views (the component
 * spec drops them before implementation). Each top-level child block becomes
 * its own flex item with a nested `TextView` sharing the answer renderer.
 */

import { View, type JSX } from "nsh";
import type { TextViewBlock, TextViewInline } from "nsh/base";

type BoxDirection = "row" | "column";
type BoxGap = "none" | "xs" | "sm" | "md" | "lg";
type BoxPad = "none" | "xs" | "sm" | "md" | "lg";
type BoxAlign = "start" | "center" | "end" | "stretch";
type BoxJustify = "start" | "center" | "end" | "between";
type BoxWidth = "auto" | "full" | "half" | "third" | "two-thirds";
type BoxSurface = "none" | "card" | "muted" | "primary" | "destructive";

type ClassInput<T> = T | (() => T);

interface BoxRenderOptions {
  classes?: ClassInput<Record<string, string | null | undefined>>;
  rootClass?: ClassInput<string>;
  testID?: string;
  surfaceTone?: () => string;
}

interface BoxProps {
  direction?: unknown;
  gap?: unknown;
  pad?: unknown;
  align?: unknown;
  justify?: unknown;
  wrap?: unknown;
  width?: unknown;
  surface?: unknown;
  border?: unknown;
  blocks?: unknown;
  renderBlocks?: unknown;
  renderBlock?: unknown;
  surfaceTone?: unknown;
  id?: unknown;
  children?: JSX.Element;
}

const GAP_CLASS: Record<BoxGap, string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-2",
  md: "gap-4",
  lg: "gap-6",
};

const PAD_CLASS: Record<BoxPad, string> = {
  none: "",
  xs: "p-1",
  sm: "p-2",
  md: "p-4",
  lg: "p-6",
};

const ALIGN_CLASS: Record<BoxAlign, string> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
};

const JUSTIFY_CLASS: Record<BoxJustify, string> = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
};

const WIDTH_CLASS: Record<BoxWidth, string> = {
  auto: "",
  full: "w-full",
  half: "w-1/2",
  third: "w-1/3",
  "two-thirds": "w-2/3",
};

/** Surface tone transition tokens (base 200ms, reduced-motion off). */
export const BOX_TRANSITION_CLASS =
  "transition-colors duration-200 ease-out motion-reduce:transition-none";

const SURFACE_CLASS: Record<BoxSurface, string> = {
  none: "",
  card: "bg-card",
  muted: "bg-muted",
  primary: "bg-primary",
  destructive: "bg-destructive",
};

/** Text tone inherited by nested TextView children on a surfaced Box. */
const SURFACE_TEXT_CLASS: Record<BoxSurface, string> = {
  none: "",
  card: "text-card-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary-foreground",
  destructive: "text-primary-foreground",
};

function pick<T extends string>(
  map: Record<T, string>,
  value: unknown,
  fallback: T,
): string {
  if (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(map, value)
  ) {
    return map[value as T];
  }
  return map[fallback];
}

function normalize<T extends string>(
  allowed: readonly T[],
  value: unknown,
  fallback: T,
): T {
  return typeof value === "string" &&
    (allowed as readonly string[]).indexOf(value) >= 0
    ? (value as T)
    : fallback;
}

const DIRECTIONS: readonly BoxDirection[] = ["row", "column"];
const GAPS: readonly BoxGap[] = ["none", "xs", "sm", "md", "lg"];
const PADS: readonly BoxPad[] = ["none", "xs", "sm", "md", "lg"];
const ALIGNS: readonly BoxAlign[] = ["start", "center", "end", "stretch"];
const JUSTIFIES: readonly BoxJustify[] = ["start", "center", "end", "between"];
const WIDTHS: readonly BoxWidth[] = [
  "auto",
  "full",
  "half",
  "third",
  "two-thirds",
];
const SURFACES: readonly BoxSurface[] = [
  "none",
  "card",
  "muted",
  "primary",
  "destructive",
];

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
 * Top-level child blocks of a Box. Consecutive component tags without blank
 * lines arrive as one paragraph holding inline component markers (plus the
 * whitespace between them); each marker becomes its own flex item so `row`
 * lays children out horizontally and `gap`/`align`/`justify` apply to them.
 */
function boxBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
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

interface BoxItemProps {
  block: TextViewBlock;
  renderBlock: (
    block: TextViewBlock,
    options?: BoxRenderOptions,
  ) => JSX.Element;
  rootClass: () => string;
}

function BoxItem(props: BoxItemProps): JSX.Element {
  return props.renderBlock(props.block, {
    rootClass: props.rootClass,
    surfaceTone: props.rootClass,
  });
}

export function BoxImpl(props: BoxProps): JSX.Element {
  const inheritedTone = (): string =>
    typeof props.surfaceTone === "function"
      ? (props.surfaceTone as () => string)()
      : "";
  const direction = (): BoxDirection =>
    normalize(DIRECTIONS, props.direction, "column");
  const gap = (): BoxGap => normalize(GAPS, props.gap, "sm");
  const pad = (): BoxPad => normalize(PADS, props.pad, "none");
  const align = (): BoxAlign | undefined => {
    if (typeof props.align !== "string") return undefined;
    return (ALIGNS as readonly string[]).indexOf(props.align) >= 0
      ? (props.align as BoxAlign)
      : undefined;
  };
  const justify = (): BoxJustify | undefined => {
    if (typeof props.justify !== "string") return undefined;
    return (JUSTIFIES as readonly string[]).indexOf(props.justify) >= 0
      ? (props.justify as BoxJustify)
      : undefined;
  };
  const width = (): BoxWidth => normalize(WIDTHS, props.width, "auto");
  const surface = (): BoxSurface =>
    normalize(SURFACES, props.surface, "none");
  const border = (): boolean => props.border === true;

  const containerClass = (): string => {
    const parts: string[] = [];
    parts.push(direction() === "row" ? "flex-row" : "flex-col");
    parts.push(pick(GAP_CLASS, gap(), "sm"));
    parts.push(pick(PAD_CLASS, pad(), "none"));
    const alignValue = align();
    if (alignValue !== undefined) parts.push(ALIGN_CLASS[alignValue]);
    const justifyValue = justify();
    if (justifyValue !== undefined) parts.push(JUSTIFY_CLASS[justifyValue]);
    if (props.wrap === true) parts.push("flex-wrap");
    parts.push(pick(WIDTH_CLASS, width(), "auto"));
    const surfaceValue = surface();
    parts.push(pick(SURFACE_CLASS, surfaceValue, "none"));
    if (border()) parts.push("border border-border");
    if (border() || surfaceValue !== "none") {
      parts.push("rounded-(--radius)");
    }
    parts.push(BOX_TRANSITION_CLASS);
    return parts.filter((part) => part.length > 0).join(" ");
  };

  const textClass = (): string => {
    const own = SURFACE_TEXT_CLASS[surface()] ?? "";
    return own.length > 0 ? own : inheritedTone();
  };

  const renderBlock =
    typeof props.renderBlock === "function"
      ? props.renderBlock
      : props.renderBlocks;
  const rawBlocks = props.blocks;
  const blocks: TextViewBlock[] = Array.isArray(rawBlocks)
    ? boxBlocks(rawBlocks as TextViewBlock[])
    : [];

  const testID = typeof props.id === "string" ? props.id : undefined;
  if (typeof renderBlock === "function" && blocks.length > 0) {
    const renderChild = renderBlock as BoxItemProps["renderBlock"];
    const items = blocks.map((block) => (
      <BoxItem
        block={block}
        renderBlock={renderChild}
        rootClass={textClass}
      />
    ));
    return (
      <View testID={testID} class={containerClass()}>
        {items}
      </View>
    );
  }
  return (
    <View testID={testID} class={containerClass()}>
      {props.children}
    </View>
  );
}
