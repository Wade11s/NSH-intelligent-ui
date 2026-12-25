/**
 * Low-level `Text` primitive (SPEC §5.0): tokenized typography wrapper with
 * inline Markdown and inline `{expr}` support.
 *
 * The answer runtime renders inline content through `TextView` so Markdown
 * spans, expressions, links and images keep working with the same renderer
 * and typography defaults (15pt/25.5pt baseline). Only enum/boolean tokens
 * are accepted; model `class`, `style` or raw colors are dropped by the spec.
 */

import { View, type JSX } from "nsh";
import type { TextViewBlock, TextViewInline } from "nsh/base";

type TextSize = "xs" | "sm" | "base" | "lg" | "xl" | "2xl";
type TextWeight = "normal" | "medium" | "semibold" | "bold";
type TextTone = "default" | "muted" | "primary" | "destructive";
type TextAlign = "start" | "center" | "end";

type ClassInput<T> = T | (() => T);

interface TextRenderOptions {
  classes?: ClassInput<Record<string, string | null | undefined>>;
  rootClass?: ClassInput<string>;
  testID?: string;
  surfaceTone?: () => string;
}

interface TextProps {
  size?: unknown;
  weight?: unknown;
  tone?: unknown;
  align?: unknown;
  mono?: unknown;
  inline?: unknown;
  blocks?: unknown;
  renderBlocks?: unknown;
  surfaceTone?: unknown;
  id?: unknown;
  children?: JSX.Element;
}

const SIZE_CLASS: Record<TextSize, string> = {
  xs: "text-xs",
  sm: "text-sm",
  // `base` keeps TextView's own 15pt/25.5pt reading typography.
  base: "",
  lg: "text-lg",
  xl: "text-xl",
  "2xl": "text-2xl",
};

const WEIGHT_CLASS: Record<TextWeight, string> = {
  normal: "font-normal",
  medium: "font-medium",
  semibold: "font-semibold",
  bold: "font-bold",
};

const TONE_CLASS: Record<TextTone, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary",
  destructive: "text-destructive",
};

const ALIGN_CLASS: Record<TextAlign, string> = {
  start: "text-left",
  center: "text-center",
  end: "text-right",
};

const SIZES: readonly TextSize[] = ["xs", "sm", "base", "lg", "xl", "2xl"];
const WEIGHTS: readonly TextWeight[] = ["normal", "medium", "semibold", "bold"];
const TONES: readonly TextTone[] = ["default", "muted", "primary", "destructive"];
const ALIGNS: readonly TextAlign[] = ["start", "center", "end"];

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

export function TextImpl(props: TextProps): JSX.Element {
  const inheritedTone = (): string =>
    typeof props.surfaceTone === "function"
      ? (props.surfaceTone as () => string)()
      : "";
  const size = (): TextSize => normalize(SIZES, props.size, "base");
  const weight = (): TextWeight | undefined => {
    if (typeof props.weight !== "string") return undefined;
    return (WEIGHTS as readonly string[]).indexOf(props.weight) >= 0
      ? (props.weight as TextWeight)
      : undefined;
  };
  const tone = (): TextTone => normalize(TONES, props.tone, "default");
  const toneClass = (): string => {
    const toneValue = tone();
    if (toneValue !== "default") return TONE_CLASS[toneValue];
    const inherited = inheritedTone();
    return inherited.length > 0 ? inherited : TONE_CLASS.default;
  };
  const align = (): TextAlign | undefined => {
    if (typeof props.align !== "string") return undefined;
    return (ALIGNS as readonly string[]).indexOf(props.align) >= 0
      ? (props.align as TextAlign)
      : undefined;
  };
  const mono = (): boolean => props.mono === true;

  const rootClass = (): string => {
    const parts: string[] = [SIZE_CLASS[size()], toneClass()];
    const weightValue = weight();
    if (weightValue !== undefined) parts.push(WEIGHT_CLASS[weightValue]);
    if (mono()) parts.push("font-mono");
    if (align() !== undefined) parts.push("self-stretch");
    return parts.filter((part) => part.length > 0).join(" ");
  };

  const paragraphClass = (): string | undefined => {
    const alignValue = align();
    return alignValue !== undefined ? ALIGN_CLASS[alignValue] : undefined;
  };

  const renderBlocks = props.renderBlocks;
  const inline = props.inline;

  const renderOptions = (): TextRenderOptions => ({
    rootClass,
    classes: () => ({ paragraph: paragraphClass() }),
    // Inline expressions and nested content follow this Text's resolved tone.
    surfaceTone: toneClass,
    ...(typeof props.id === "string" ? { testID: props.id } : {}),
  });

  if (typeof renderBlocks === "function") {
    const renderDocument = renderBlocks as (
      childBlocks: TextViewBlock[],
      options?: TextRenderOptions,
    ) => JSX.Element;
    if (Array.isArray(inline)) {
      const blocks: TextViewBlock[] = [
        { type: "paragraph", content: inline as TextViewInline[] },
      ];
      return renderDocument(blocks, renderOptions());
    }
    // Multi-block content (paragraphs, headings, lists): keep the same
    // typography and surface tone instead of dropping to an unstyled document.
    if (Array.isArray(props.blocks) && props.blocks.length > 0) {
      return renderDocument(
        props.blocks as TextViewBlock[],
        renderOptions(),
      );
    }
  }

  if (props.children !== undefined) return props.children;
  return <View />;
}
