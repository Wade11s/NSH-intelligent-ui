/**
 * Semantic-token chrome wrappers for the showcase player.
 * Modeled on lab/app/ui.tsx LabButton so focus rings, reduced motion and
 * semantic tokens stay consistent with the host app.
 */

import { Scroll, Text, View, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";

export type ChromeTone = "primary" | "secondary" | "ghost";

function toneClass(tone: ChromeTone, selected: boolean): string {
  const base =
    "min-h-8 flex-row items-center justify-center gap-1 rounded-(--radius) px-2.5 py-1 text-xs font-medium transition-all duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100";
  if (selected) {
    return `${base} bg-primary text-primary-foreground`;
  }
  if (tone === "primary") return `${base} bg-primary text-primary-foreground hover:opacity-90`;
  if (tone === "secondary") {
    return `${base} border border-border bg-secondary text-secondary-foreground hover:opacity-95`;
  }
  return `${base} bg-transparent text-foreground hover:bg-muted`;
}

function textClass(tone: ChromeTone, selected: boolean): string {
  if (selected || tone === "primary") return "text-xs font-medium text-primary-foreground";
  return "text-xs font-medium text-secondary-foreground";
}

export function ChromeButton(props: {
  label: string;
  tone?: ChromeTone;
  selected?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}): JSX.Element {
  const tone = (): ChromeTone => props.tone ?? "secondary";
  const selected = (): boolean => props.selected === true;
  return (
    <BaseButton
      class={toneClass(tone(), selected())}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      disabled={props.disabled === true}
      selected={selected()}
      onPress={() => {
        if (props.disabled === true) return;
        props.onPress?.();
      }}
    >
      <Text class={textClass(tone(), selected())}>{props.label}</Text>
    </BaseButton>
  );
}

export function ChromeBadge(props: {
  label: string;
  primary?: boolean;
}): JSX.Element {
  return (
    <View
      class={
        props.primary === true
          ? "rounded-full bg-accent px-2 py-0.5"
          : "rounded-full bg-muted px-2 py-0.5"
      }
    >
      <Text
        class={
          props.primary === true
            ? "text-xs font-medium text-accent-foreground"
            : "text-xs text-muted-foreground"
        }
      >
        {props.label}
      </Text>
    </View>
  );
}

export interface DemoFrameProps {
  title: string;
  subtitle?: string;
  statusLabel?: () => string;
  statusPrimary?: () => boolean;
  diagnosticCount?: () => number;
  onReplay?: () => void;
  instant?: boolean;
  onToggleInstant?: () => void;
  speedLabel?: () => string;
  onCycleSpeed?: () => void;
  promptText?: string;
  modelLabel?: string;
  bannerText?: string;
  actions?: JSX.Element;
  children?: JSX.Element;
}

/**
 * Compact native frame around every demo. Root fills the iframe viewport and
 * the answer area scrolls in an NSH Scroll view.
 */
export function DemoFrame(props: DemoFrameProps): JSX.Element {
  return (
    <View class="flex-1 bg-background">
      <View class="w-full flex-row flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
        <View class="gap-0.5">
          <Text class="text-xs font-semibold text-card-foreground">{props.title}</Text>
          {props.subtitle !== undefined ? (
            <Text class="text-xs text-muted-foreground">{props.subtitle}</Text>
          ) : null}
        </View>
        <View class="flex-row flex-wrap items-center gap-1.5">
          {props.statusLabel !== undefined ? (
            <ChromeBadge label={props.statusLabel()} primary={props.statusPrimary?.() === true} />
          ) : null}
          {props.speedLabel !== undefined && props.onCycleSpeed !== undefined ? (
            <ChromeButton label={props.speedLabel()} tone="ghost" onPress={props.onCycleSpeed} />
          ) : null}
          {props.onToggleInstant !== undefined ? (
            <ChromeButton
              label="Instant"
              tone="ghost"
              selected={props.instant === true}
              onPress={props.onToggleInstant}
            />
          ) : null}
          {props.onReplay !== undefined ? (
            <ChromeButton label="Replay" tone="secondary" onPress={props.onReplay} />
          ) : null}
          {props.actions}
        </View>
      </View>

      {props.promptText !== undefined ? (
        <View class="w-full gap-1 border-b border-border bg-muted px-3 py-2">
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="text-xs font-medium text-muted-foreground">Recorded user prompt</Text>
            {props.modelLabel !== undefined ? (
              <Text class="text-xs text-muted-foreground">· {props.modelLabel}</Text>
            ) : null}
          </View>
          <Text class="text-xs text-foreground">{props.promptText}</Text>
        </View>
      ) : null}

      {props.bannerText !== undefined ? (
        <View class="w-full bg-accent px-3 py-1.5">
          <Text class="text-xs text-accent-foreground">{props.bannerText}</Text>
        </View>
      ) : null}

      <Scroll class="flex-1">
        <View class="w-full p-3">{props.children}</View>
      </Scroll>

      <View class="w-full flex-row items-center justify-between border-t border-border bg-card px-3 py-1.5">
        <Text class="text-xs text-muted-foreground">nsh-intelligent-ui · iui/1</Text>
        {props.diagnosticCount !== undefined ? (
          <Text class="text-xs text-muted-foreground">
            {`Diagnostics: ${props.diagnosticCount()}`}
          </Text>
        ) : (
          <Text class="text-xs text-muted-foreground">Zero eval · token-only</Text>
        )}
      </View>
    </View>
  );
}
