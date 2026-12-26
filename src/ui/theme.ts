/**
 * NSH-aware theme component merging. Kept separate from `src/theme/index.ts`
 * so the `nsh-intelligent-ui/theme` entry point stays pure TS and can be
 * imported by Bun tooling, validators and server-side code without `nsh`.
 */

import type { ComponentsInput } from "../answer/types";
import {
  defineAnswerTheme,
  resolveAnswerTheme,
  type AnswerTheme,
  type AnswerThemeAdapter,
  type ResolvedAnswerTheme,
} from "../theme";
import { builtinComponents } from "./builtin-components";

function hasImpl(entry: unknown): boolean {
  return (
    entry !== null &&
    typeof entry === "object" &&
    typeof (entry as { impl?: unknown }).impl === "function"
  );
}

/**
 * Merge built-in components with adapter overrides and optional host
 * overrides (host `components` win). Plain-function overrides keep the
 * canonical built-in spec/allowlist; a spec-only adapter registration keeps
 * the built-in implementation for that name.
 */
export function answerThemeComponents(
  adapter: AnswerThemeAdapter,
  hostComponents?: ComponentsInput,
): ComponentsInput {
  const normalized = defineAnswerTheme(adapter);
  const base = builtinComponents();
  const merged: ComponentsInput = { ...base };
  for (const [name, entry] of Object.entries(normalized.components ?? {})) {
    if (
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as { impl?: unknown }).impl !== "function" &&
      hasImpl(base[name])
    ) {
      const baseImpl = (base[name] as { impl?: unknown }).impl;
      merged[name] = {
        ...(entry as unknown as Record<string, unknown>),
        impl: baseImpl,
      } as unknown as ComponentsInput[string];
      continue;
    }
    merged[name] = entry;
  }
  return { ...merged, ...(hostComponents ?? {}) };
}

/** Resolved token layer plus the merged built-in/adapter components map. */
export interface ResolvedAnswerThemeKit extends ResolvedAnswerTheme {
  /** Built-ins merged with adapter component overrides. */
  components: ComponentsInput;
}

/**
 * Convenience helper for hosts that consume the components map directly:
 * equivalent to `resolveAnswerTheme(adapter, hostTheme)` plus
 * `answerThemeComponents(adapter)`.
 */
export function resolveAnswerThemeKit(
  adapter: AnswerThemeAdapter,
  hostTheme?: AnswerTheme | null,
): ResolvedAnswerThemeKit {
  return {
    ...resolveAnswerTheme(adapter, hostTheme),
    components: answerThemeComponents(adapter),
  };
}
