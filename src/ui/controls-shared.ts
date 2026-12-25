/**
 * Shared helpers for the built-in input controls (SPEC §5.2, §6).
 *
 * Components run once; values are read from reactive `props` getters (bind or
 * expression attrs) inside JSX bindings. A local fallback signal is used only
 * when no controlled value is supplied (uncontrolled `defaultValue` / no
 * binding), never as a copy of store state.
 */

import { signal } from "nsh";
import type { SelectItem } from "nsh/base";

export type ControlProps = Record<string, any>;

export function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function isDisabled(props: ControlProps): boolean {
  return props.disabled === true;
}

export function isBusy(props: ControlProps): boolean {
  return props.busy === true;
}

export function labelOf(props: ControlProps, fallback: string): string {
  const raw = props.label;
  if (typeof raw === "string" && raw.length > 0) return raw;
  return fallback;
}

/**
 * One value source per control instance: follows the controlled `value` prop
 * when present (a bind getter or expression), and keeps a local fallback for
 * uncontrolled use (`defaultValue` / no binding).
 */
export interface ControlValue<T> {
  read(
    normalize: (raw: unknown, fallback: T) => T,
    fallback: T,
  ): T;
  write(value: T): void;
}

export function createControlValue<T>(
  props: ControlProps,
  initial: T,
): ControlValue<T> {
  const local = signal<T>(initial);
  return {
    read(normalize, fallback) {
      const raw = props.value;
      if (raw === undefined) return local();
      return normalize(raw, fallback);
    },
    write(value) {
      local.set(value);
    },
  };
}

/** Normalize model `options` into `nsh/base` Select items; never throws. */
export function normalizeOptions(raw: unknown): SelectItem[] {
  if (!Array.isArray(raw)) return [];
  const items: SelectItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    let value: string;
    let title: string;
    if (typeof entry === "string" || typeof entry === "number") {
      value = String(entry);
      title = value;
    } else if (
      entry !== null &&
      typeof entry === "object" &&
      !Array.isArray(entry)
    ) {
      const record = entry as Record<string, unknown>;
      const rawValue = record.value;
      if (rawValue === undefined || rawValue === null) continue;
      value = typeof rawValue === "string" ? rawValue : String(rawValue);
      const rawLabel =
        typeof record.label === "string"
          ? record.label
          : typeof record.title === "string"
            ? record.title
            : value;
      title = rawLabel.length > 0 ? rawLabel : value;
    } else {
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    items.push({ value, title });
  }
  return items;
}

/** Format a slider value for its visible readout. */
export function formatSliderValue(
  value: number,
  format: unknown,
  min: number,
  max: number,
): string {
  if (format === "percent") {
    const scaled = max <= 1 && min >= 0 ? value * 100 : value;
    return `${trimNumber(scaled)}%`;
  }
  return trimNumber(value);
}

function trimNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

/** Call a model action callback prop without letting failures break the UI. */
export function callAction(
  props: ControlProps,
  name: string,
  ...args: unknown[]
): void {
  const callback = props[name];
  if (typeof callback !== "function") return;
  try {
    callback(...args);
  } catch {
    // Action failures are reported by the store; never throw into UI.
  }
}

export function emitChange(props: ControlProps, payload: unknown): void {
  callAction(props, "onChange", payload);
}
