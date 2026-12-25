import { Text, View } from "nsh";

export function StatusStrip(props: { lines: () => string[] }) {
  return (
    <View accessibilityLabel="status">
      <Text class="text-xs text-muted-foreground">
        {props.lines().join(" | ")}
      </Text>
    </View>
  );
}

export function DiagStrip(props: { codes: () => string[] }) {
  return (
    <View accessibilityLabel="diags">
      <Text class="text-xs text-muted-foreground">
        {props.codes().join(" ")}
      </Text>
    </View>
  );
}
