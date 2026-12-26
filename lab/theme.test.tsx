import { expect, open, test } from "nsh/test";
import {
  builtinComponents,
  CANVAS_COLOR_TOKENS,
} from "nsh-intelligent-ui";
import {
  answerThemeComponents,
  resolveAnswerThemeKit,
} from "nsh-intelligent-ui/ui";
import {
  ANSWER_THEME_COLOR_TOKENS,
  ANSWER_THEME_TOKENS,
  answerTheme,
  answerThemeCssVars,
  defineAnswerTheme,
  mergeAnswerTheme,
  missingAnswerThemeTokens,
  resolveAnswerTheme,
  type AnswerTheme,
} from "nsh-intelligent-ui/theme";

function completeHostTheme(): AnswerTheme {
  const colors: Record<string, string> = {};
  for (const token of ANSWER_THEME_COLOR_TOKENS) {
    colors[token] = `oklch(0.5 0.1 200)`;
  }
  return {
    cssVars: {
      theme: { radius: "0.75rem" },
      light: { ...colors },
      dark: { ...colors },
    },
  };
}

test("L1 theme contract covers the semantic colors used by built-ins and Canvas", () => {
  expect(ANSWER_THEME_TOKENS).toContain("radius");
  for (const token of ANSWER_THEME_COLOR_TOKENS) {
    expect(ANSWER_THEME_TOKENS).toContain(token);
    expect(CANVAS_COLOR_TOKENS).toContain(token);
  }
  const missing = missingAnswerThemeTokens(completeHostTheme());
  expect(missing).toEqual([]);
  const partial = missingAnswerThemeTokens({
    cssVars: { theme: { radius: "0.75rem" } },
  });
  expect(partial).toContain("primary");
  expect(partial).toContain("card");
  expect(partial).not.toContain("radius");
});

test("L1 defineAnswerTheme validates adapters and normalizes token aliases", () => {
  expect(() => defineAnswerTheme({ id: "  " })).toThrow(/adapter.id/);
  expect(() =>
    defineAnswerTheme({
      id: "bad",
      tokenMap: { nope: "brand" } as never,
    }),
  ).toThrow(/unknown answer token/);
  expect(() =>
    defineAnswerTheme({
      id: "bad",
      tokenMap: { primary: "bad token" },
    }),
  ).toThrow(/valid NSH token name/);
  expect(() =>
    defineAnswerTheme({
      id: "bad",
      components: { Custom: () => null },
    }),
  ).toThrow(/must target a built-in component/);
  expect(() =>
    defineAnswerTheme({
      id: "bad",
      components: {
        Button: {
          spec: { name: "Other" } as never,
          impl: () => null,
        },
      },
    }),
  ).toThrow(/spec.name/);

  const adapter = defineAnswerTheme({
    id: "  shadcn-nsh/graphite  ",
    label: "Graphite",
    tokenMap: { primary: "--brand", card: "surface" },
    theme: { cssVars: { theme: { radius: "14px" }, light: { card: "#fff" } } },
  });
  expect(adapter.id).toBe("shadcn-nsh/graphite");
  expect(adapter.label).toBe("Graphite");
  const vars = answerThemeCssVars(adapter);
  expect(vars.theme?.radius).toBe("14px");
  expect(vars.theme?.primary).toBe("var(--brand)");
  // Explicit theme value wins over tokenMap alias for the same token.
  expect(vars.light?.card).toBe("#fff");
  expect(vars.theme?.card).toBeUndefined();
  expect(answerTheme(adapter).cssVars).toEqual(vars);
});

test("L1 mergeAnswerTheme preserves host values and fills missing answer tokens", () => {
  const host = completeHostTheme();
  host.cssVars.light!.primary = "oklch(0.7 0.15 140)";
  delete host.cssVars.dark!.card;
  const adapter = defineAnswerTheme({
    id: "shadcn-nsh",
    tokenMap: { primary: "brand" },
    theme: {
      cssVars: {
        theme: { radius: "12px" },
        light: { card: "oklch(0.99 0 0)" },
        dark: { card: "oklch(0.2 0 0)" },
      },
    },
  });
  const merged = mergeAnswerTheme(host, adapter);
  expect(merged.cssVars.light?.primary).toBe("oklch(0.7 0.15 140)");
  expect(merged.cssVars.theme?.primary).toBe("var(--brand)");
  expect(merged.cssVars.theme?.radius).toBe("0.75rem");
  expect(merged.cssVars.dark?.card).toBe("oklch(0.2 0 0)");
  // Original host theme object is not mutated.
  expect(host.cssVars.dark?.card).toBeUndefined();

  const resolved = resolveAnswerTheme(adapter, completeHostTheme());
  expect(resolved.id).toBe("shadcn-nsh");
  expect(resolved.label).toBe("shadcn-nsh");
  expect(resolved.missingTokens).toEqual([]);
  expect(resolved.tokenMap.primary).toBe("brand");
  expect(resolved.theme.cssVars.theme?.primary).toBe("var(--brand)");

  const adapterOnly = resolveAnswerTheme(defineAnswerTheme({ id: "bare" }));
  expect(adapterOnly.missingTokens.length).toBe(ANSWER_THEME_TOKENS.length);
  const kit = resolveAnswerThemeKit(adapter, completeHostTheme());
  expect(kit.theme.cssVars.theme?.primary).toBe("var(--brand)");
  expect(kit.components.Button).toBeDefined();
});

test("L1 answerThemeComponents merges built-ins, adapter overrides and host overrides", () => {
  const themedButton = () => null;
  const hostButton = () => null;
  const adapter = defineAnswerTheme({
    id: "shadcn-nsh",
    components: { Button: themedButton },
  });
  const merged = answerThemeComponents(adapter);
  expect(Object.keys(builtinComponents()).length).toBe(16);
  expect(merged.Button).toBe(themedButton);
  expect(merged.Card).toBeDefined();
  const hostWins = answerThemeComponents(adapter, { Button: hostButton });
  expect(hostWins.Button).toBe(hostButton);

  // Spec-only override keeps the built-in implementation in the merged map.
  const builtinButton = builtinComponents().Button as unknown as {
    spec: Record<string, unknown>;
    impl?: unknown;
  };
  const specOnly = defineAnswerTheme({
    id: "spec-only",
    components: {
      Button: {
        spec: {
          ...builtinButton.spec,
          summary: "Themed Button spec",
        } as never,
      },
    },
  });
  const mergedSpecOnly = answerThemeComponents(specOnly);
  const entry = mergedSpecOnly.Button as { impl?: unknown };
  expect(typeof entry.impl).toBe("function");
  expect(entry.impl).toBe(builtinButton.impl);
});

test("L2 themeAdapter applies component overrides while keeping canonical spec validation", async () => {
  const app = await open("./theme-adapter.tsx", { width: 900, height: 600 });
  await app.waitFor("text:Themed Tap");
  await app.waitFor("text:Not tapped");
  await app.waitFor("text:Diagnostics: W_UNKNOWN_PROP");
  expect(app.texts().join("\n")).not.toContain("drop-me");

  await app.press("label:Themed Tap");
  await app.waitFor("text:Tapped via adapter");
});
