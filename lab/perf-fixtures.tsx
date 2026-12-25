/**
 * Host test components used by the IU-012 state-preservation and performance
 * harnesses. They exercise the same dispatcher path as built-ins (`bind`
 * shorthand -> AnswerStore state, `onChange` -> IU-Action) while wrapping
 * `nsh/base` Slider/Input so `app.drag` / `app.type` drive real controls.
 *
 * Mount accounting uses AnswerStore state (`mount.<id>`), never a local
 * component signal: NSH component bodies run once per instance, so each body
 * invocation is one mount. A remount increments the store counter; a binding
 * update does not re-run the body.
 */

import { Text, View } from "nsh";
import { Input as BaseInput, Slider as BaseSlider } from "nsh/base";
import { defineComponentSpec, type StoreStateApi } from "nsh-intelligent-ui";

interface TrackedProps {
  id?: string;
  label?: string;
  state?: StoreStateApi;
}

function bumpMount(state: StoreStateApi | undefined, id: string): number {
  const key = `mount.${id}`;
  const next = Number(state?.get(key) ?? 0) + 1;
  state?.set(key, next);
  return next;
}

export function StatusStrip(props: { lines: () => string[] }) {
  return (
    <View accessibilityLabel="status">
      <Text class="text-xs text-muted-foreground">
        {props.lines().join(" | ")}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Slider (bind shorthand + drag)
// ---------------------------------------------------------------------------

export const sliderSpec = defineComponentSpec({
  name: "Slider",
  summary: "Lab slider over nsh/base Slider with bind support",
  props: {
    label: { type: "string", default: "Slider" },
    min: { type: "number", default: 0 },
    max: { type: "number", default: 100 },
    step: { type: "number", default: 1 },
    value: { type: "json" },
  },
  events: { onChange: {} },
  children: "none",
  binding: true,
});

export function SliderImpl(props: {
  id?: string;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  value?: unknown;
  state?: StoreStateApi;
  onChange?: (value: unknown) => void;
}) {
  const id = String(props.id ?? "slider");
  const mounts = bumpMount(props.state, id);
  return (
    <View class="gap-1">
      <Text class="text-sm text-foreground">
        {`${props.label ?? "Slider"} #${mounts}: ${String(props.value ?? "")}`}
      </Text>
      <BaseSlider
        class="w-full"
        accessibilityLabel={props.label ?? "Slider"}
        value={Number(props.value ?? 0)}
        min={typeof props.min === "number" ? props.min : 0}
        max={typeof props.max === "number" ? props.max : 100}
        step={typeof props.step === "number" ? props.step : 1}
        trackClass="h-6 justify-center"
        indicatorClass="h-1.5 rounded-full bg-muted"
        rangeClass="rounded-full bg-primary"
        thumbClass="size-4 rounded-full border border-border bg-background"
        onChange={(event) => {
          const value = event.value;
          if (typeof props.onChange === "function") {
            props.onChange(
              typeof value === "number" ? value : value[0],
            );
          }
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Input (bind shorthand + typing, focus and caret probes)
// ---------------------------------------------------------------------------

export const inputSpec = defineComponentSpec({
  name: "Input",
  summary: "Lab text input over nsh/base Input with bind support",
  props: {
    label: { type: "string", default: "Input" },
    placeholder: { type: "string", default: "" },
    value: { type: "json" },
  },
  events: { onChange: {} },
  children: "none",
  binding: true,
});

export function InputImpl(props: {
  id?: string;
  label?: string;
  placeholder?: string;
  value?: unknown;
  state?: StoreStateApi;
  onChange?: (value: unknown) => void;
}) {
  const id = String(props.id ?? "input");
  const mounts = bumpMount(props.state, id);
  const state = props.state;
  return (
    <View class="gap-1">
      <Text class="text-sm text-foreground">
        {`${props.label ?? "Input"} #${mounts}: ${String(props.value ?? "")}`}
      </Text>
      <BaseInput
        class="rounded-(--radius) border border-input bg-background px-2 py-1 text-foreground"
        accessibilityLabel={props.label ?? "Input"}
        value={String(props.value ?? "")}
        placeholder={typeof props.placeholder === "string" ? props.placeholder : ""}
        onChange={(event) => {
          if (typeof props.onChange === "function") {
            props.onChange(event.value);
          }
        }}
        onFocus={() => {
          state?.set(`focus.${id}`, true);
        }}
        onBlur={() => {
          state?.set(`focus.${id}`, false);
        }}
        onSelectionChange={(event) => {
          state?.set(`sel.${id}`, `${event.start}:${event.end}`);
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Closed-block trackers (leaf + container)
// ---------------------------------------------------------------------------

export const trackedBlockSpec = defineComponentSpec({
  name: "TrackedBlock",
  summary: "Leaf host component that counts its own mounts",
  props: {
    label: { type: "string", default: "Block" },
  },
  children: "none",
});

export function TrackedBlockImpl(props: TrackedProps) {
  const id = String(props.id ?? "block");
  const mounts = bumpMount(props.state, id);
  return (
    <View class="rounded-(--radius) border border-border bg-card p-2">
      <Text class="text-sm text-card-foreground">
        {`${props.label ?? "Block"} #${mounts}`}
      </Text>
    </View>
  );
}

export const perfCardSpec = defineComponentSpec({
  name: "PerfCard",
  summary: "Container host component that counts its own mounts",
  props: {
    title: { type: "string", default: "Card" },
  },
  children: "blocks",
});

export function PerfCardImpl(
  props: TrackedProps & { title?: string; children?: unknown },
) {
  const id = String(props.id ?? "card");
  const mounts = bumpMount(props.state, id);
  return (
    <View class="gap-2 rounded-(--radius) border border-border bg-card p-3">
      <Text class="text-sm font-semibold text-card-foreground">
        {`${props.title ?? "Card"} #${mounts}`}
      </Text>
      {props.children as never}
    </View>
  );
}
