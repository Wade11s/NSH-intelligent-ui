/**
 * `Card` container (SPEC §5.1): tokenized surface with optional title,
 * subtitle and nested TextView body sharing the answer renderer.
 *
 * The surface uses semantic theme tokens only; model `class`/`style`/colors
 * never reach NSH views (the component spec drops them before implementation).
 */

import { Text, View, type JSX } from "nsh";
import type { TextViewBlock } from "nsh/base";

type CardTone = "default" | "muted" | "primary" | "destructive";
type ClassInput<T> = T | (() => T);

interface CardRenderOptions {
  classes?: ClassInput<Record<string, string | null | undefined>>;
  rootClass?: ClassInput<string>;
  testID?: string;
  surfaceTone?: () => string;
}

interface CardProps {
  title?: unknown;
  subtitle?: unknown;
  tone?: unknown;
  blocks?: unknown;
  renderBlocks?: unknown;
  id?: unknown;
  children?: JSX.Element;
}

const TONES: readonly CardTone[] = [
  "default",
  "muted",
  "primary",
  "destructive",
];

/** Surface background token per tone (same vocabulary as `Box surface`). */
const SURFACE_CLASS: Record<CardTone, string> = {
  default: "bg-card",
  muted: "bg-muted",
  primary: "bg-primary",
  destructive: "bg-destructive",
};

const TITLE_CLASS: Record<CardTone, string> = {
  default: "text-card-foreground",
  muted: "text-foreground",
  primary: "text-primary-foreground",
  destructive: "text-primary-foreground",
};

const SUBTITLE_CLASS: Record<CardTone, string> = {
  default: "text-muted-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary-foreground",
  destructive: "text-primary-foreground",
};

/** Text tone inherited by nested body blocks on each surface. */
const BODY_CLASS: Record<CardTone, string> = {
  default: "text-card-foreground",
  muted: "text-foreground",
  primary: "text-primary-foreground",
  destructive: "text-primary-foreground",
};

/** Surface tone transition tokens (base 200ms, reduced-motion off). */
export const CARD_TRANSITION_CLASS =
  "transition-colors duration-200 ease-out motion-reduce:transition-none";

function normalizeTone(value: unknown): CardTone {
  return typeof value === "string" &&
    (TONES as readonly string[]).indexOf(value) >= 0
    ? (value as CardTone)
    : "default";
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function CardImpl(props: CardProps): JSX.Element {
  const tone = (): CardTone => normalizeTone(props.tone);
  const title = (): string => asText(props.title);
  const subtitle = (): string => asText(props.subtitle);

  const containerClass = (): string =>
    `gap-2 rounded-(--radius) border border-border p-4 ${CARD_TRANSITION_CLASS} ${SURFACE_CLASS[tone()]}`;
  const titleClass = (): string =>
    `text-base font-semibold ${TITLE_CLASS[tone()]}`;
  const subtitleClass = (): string => `text-sm ${SUBTITLE_CLASS[tone()]}`;
  const bodyClass = (): string => BODY_CLASS[tone()];

  const renderBlocks = props.renderBlocks;
  const rawBlocks = props.blocks;
  const blocks: TextViewBlock[] = Array.isArray(rawBlocks)
    ? (rawBlocks as TextViewBlock[])
    : [];
  const body =
    typeof renderBlocks === "function" && blocks.length > 0
      ? (renderBlocks as (b: TextViewBlock[], o?: CardRenderOptions) => JSX.Element)(
          blocks,
          { rootClass: bodyClass, surfaceTone: bodyClass },
        )
      : props.children;

  const testID = typeof props.id === "string" ? props.id : undefined;

  return (
    <View testID={testID} class={containerClass()}>
      {title().length > 0 ? (
        <Text class={titleClass()}>{title()}</Text>
      ) : null}
      {subtitle().length > 0 ? (
        <Text class={subtitleClass()}>{subtitle()}</Text>
      ) : null}
      {body}
    </View>
  );
}
