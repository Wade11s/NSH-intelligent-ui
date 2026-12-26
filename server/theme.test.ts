import { describe, expect, test } from "bun:test";
import {
  ANSWER_THEME_TOKENS,
  answerTheme,
  defineAnswerTheme,
  mergeAnswerTheme,
  missingAnswerThemeTokens,
  resolveAnswerTheme,
  type AnswerTheme,
} from "../src/theme/index.ts";

describe("theme adapter pure-TS entry", () => {
  test("loads and resolves tokens without an NSH runtime", () => {
    const adapter = defineAnswerTheme({
      id: "bun-tooling",
      tokenMap: { primary: "--brand" },
      theme: { cssVars: { theme: { radius: "12px" } } },
    });
    expect(answerTheme(adapter).cssVars.theme?.radius).toBe("12px");
    expect(answerTheme(adapter).cssVars.theme?.primary).toBe("var(--brand)");
  });

  test("merges over a host theme and reports missing contract tokens", () => {
    const colors: Record<string, string> = {};
    for (const token of ANSWER_THEME_TOKENS) {
      colors[token] = token === "radius" ? "0.75rem" : "oklch(0.5 0.1 200)";
    }
    const host: AnswerTheme = { cssVars: { light: colors, dark: colors } };
    const adapter = defineAnswerTheme({ id: "host", theme: { cssVars: {} } });
    const resolved = resolveAnswerTheme(adapter, host);
    expect(resolved.missingTokens).toEqual([]);
    expect(mergeAnswerTheme(host, adapter).cssVars.light?.primary).toBe(
      colors.primary,
    );
    expect(missingAnswerThemeTokens(host)).toEqual([]);
  });

  test("rejects invalid adapters with clear TypeErrors", () => {
    expect(() => defineAnswerTheme({ id: "" })).toThrow(/adapter.id/);
    expect(() =>
      defineAnswerTheme({ id: "x", tokenMap: { unknown: "brand" } as never }),
    ).toThrow(/unknown answer token/);
  });
});
