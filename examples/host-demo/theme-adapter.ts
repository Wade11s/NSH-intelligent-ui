import { defineAnswerTheme } from "nsh-intelligent-ui/theme";

/**
 * Example host adapter: this demo's `nsh.json` theme already defines the
 * standard answer-ui semantic tokens (`background`, `card`, `primary`,
 * `chart-1..5`, `radius`, ...), so no token mapping is needed. A host using a
 * different token vocabulary adds `tokenMap` / `theme` here, and hosts wanting
 * their own controls add `components` (see docs/THEMES.md).
 */
export const hostDemoThemeAdapter = defineAnswerTheme({
  id: "host-demo",
  label: "Host Demo",
  description: "Standard semantic token set from examples/host-demo/nsh.json",
});
