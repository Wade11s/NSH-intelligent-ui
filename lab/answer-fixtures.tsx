import { signal, Text, View, type JSX } from "nsh";
import { defineComponentSpec } from "nsh-intelligent-ui";

export const labelSpec = defineComponentSpec({
  name: "Label",
  summary: "Host label test component",
  props: {
    label: { type: "string", required: true },
    text: { type: "string", default: "" },
    count: { type: "number" },
    disabled: { type: "boolean", default: false },
  },
  children: "none",
});

export function LabelImpl(props: {
  label?: string;
  text?: string;
  count?: number;
  disabled?: boolean;
}) {
  const suffix = () => {
    const parts: string[] = [];
    if (props.text) parts.push(String(props.text));
    if (props.count !== undefined) parts.push(`#${String(props.count)}`);
    if (props.disabled) parts.push("disabled");
    return parts.join(" ");
  };
  return (
    <View class="rounded-(--radius) border border-border bg-card p-2">
      <Text class="text-sm font-medium text-card-foreground">
        {`${props.label ?? ""}${suffix() ? ` ${suffix()}` : ""}`}
      </Text>
    </View>
  );
}

export const cardSpec = defineComponentSpec({
  name: "Card",
  summary: "Host container test component",
  props: {
    title: { type: "string", default: "Card" },
  },
  children: "blocks",
});

export function CardImpl(props: { title?: string; children?: JSX.Element }) {
  return (
    <View class="gap-2 rounded-(--radius) border border-border bg-card p-3">
      <Text class="text-sm font-semibold text-card-foreground">
        {props.title ?? "Card"}
      </Text>
      {props.children}
    </View>
  );
}

export const boomSpec = defineComponentSpec({
  name: "Boom",
  summary: "Throws during render",
  props: {},
  children: "none",
});

export function BoomImpl(): JSX.Element {
  throw new Error("boom from host component");
}

export const actionButtonSpec = defineComponentSpec({
  name: "ActionButton",
  summary: "Pressable host test component",
  props: {
    label: { type: "string", required: true },
  },
  events: { onPress: {} },
  children: "none",
});

export function ActionButtonImpl(props: {
  label?: string;
  onPress?: () => void;
}) {
  return (
    <View
      class="rounded-(--radius) border border-border bg-secondary p-2"
      accessibilityLabel={props.label ?? "ActionButton"}
      onPress={() => {
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      <Text class="text-sm text-secondary-foreground">
        {props.label ?? "Action"}
      </Text>
    </View>
  );
}

export const actionInputSpec = defineComponentSpec({
  name: "ActionInput",
  summary: "Changeable host test component",
  props: {
    label: { type: "string", required: true },
  },
  events: { onChange: {} },
  children: "none",
});

export function ActionInputImpl(props: {
  label?: string;
  onChange?: (value: unknown) => void;
}) {
  return (
    <View
      class="rounded-(--radius) border border-border bg-secondary p-2"
      accessibilityLabel={props.label ?? "ActionInput"}
      onPress={() => {
        if (typeof props.onChange === "function") {
          props.onChange({ value: "Ada" });
        }
      }}
    >
      <Text class="text-sm text-secondary-foreground">
        {props.label ?? "Input"}
      </Text>
    </View>
  );
}

export function DiagStrip(props: { codes: () => string[] }) {
  return (
    <View accessibilityLabel="diags">
      <Text class="text-xs text-muted-foreground">{props.codes().join(" ")}</Text>
    </View>
  );
}

export function OpenedStrip(props: { urls: () => string[] }) {
  return (
    <View accessibilityLabel="opened">
      <Text class="text-xs text-muted-foreground">{props.urls().join(" ")}</Text>
    </View>
  );
}

export const counterSpec = defineComponentSpec({
  name: "Counter",
  summary: "Stateful host test component",
  props: {},
  children: "none",
});

export function CounterImpl() {
  const count = signal(0);
  return (
    <View
      class="rounded-(--radius) border border-border bg-card p-2"
      accessibilityLabel="Increment"
      onPress={() => count.update((value) => value + 1)}
    >
      <Text class="text-sm text-card-foreground">{`Counted ${count()}`}</Text>
    </View>
  );
}

export function PlainImpl(props: {
  label?: string;
  text?: unknown;
  onPress?: () => void;
}) {
  return (
    <View
      class="rounded-(--radius) border border-border bg-card p-2"
      accessibilityLabel={props.label ?? "Plain"}
      onPress={() => {
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      <Text class="text-sm text-card-foreground">
        {`${props.label ?? ""} ${String(props.text ?? "")}`}
      </Text>
    </View>
  );
}

export const boundControlSpec = defineComponentSpec({
  name: "BoundControl",
  summary: "Bind shorthand test control",
  props: {
    label: { type: "string", required: true },
    value: { type: "json" },
  },
  events: { onChange: {} },
  children: "none",
  binding: true,
});

export function BoundControlImpl(props: {
  label?: string;
  value?: unknown;
  onChange?: (value: unknown) => void;
}) {
  return (
    <View
      class="rounded-(--radius) border border-border bg-card p-2"
      accessibilityLabel={props.label ?? "BoundControl"}
      onPress={() => {
        if (typeof props.onChange === "function") props.onChange(5);
      }}
    >
      <Text class="text-sm text-card-foreground">
        {`Bound value: ${String(props.value ?? "none")}`}
      </Text>
    </View>
  );
}
