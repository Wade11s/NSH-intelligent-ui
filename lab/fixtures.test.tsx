import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";
import {
  builtinSpecs,
  checkAnswer,
  type ComponentSpec,
  type Diagnostic,
} from "nsh-intelligent-ui/prompt";
import {
  FIXTURES,
  MIN_CATEGORY_COUNTS,
  fixtureCounts,
  runtimeFixtures,
  type ScenarioFixture,
} from "../tests/fixtures";

const CATEGORIES = ["valid", "edge", "invalid", "adversarial"] as const;

function optionsFor(fixture: ScenarioFixture) {
  const extra = (fixture.extraSpecs ?? []) as ComponentSpec[];
  return {
    ...(fixture.options ?? {}),
    specs: [...builtinSpecs(), ...extra],
  };
}

function codesOf(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

function expectCheck(fixture: ScenarioFixture): void {
  const result = checkAnswer(fixture.markdown, optionsFor(fixture));
  const codes = codesOf(result.diagnostics);
  if (fixture.expect.valid !== undefined) {
    expect(result.stats.valid).toBe(fixture.expect.valid);
  }
  for (const code of fixture.expect.codes ?? []) {
    expect(codes).toContain(code);
  }
  for (const code of fixture.expect.absentCodes ?? []) {
    expect(codes).not.toContain(code);
  }
  if (fixture.expect.minDiagnostics !== undefined) {
    expect(result.diagnostics.length).toBeGreaterThanOrEqual(
      fixture.expect.minDiagnostics,
    );
  }
  if (fixture.expect.maxDiagnostics !== undefined) {
    expect(result.diagnostics.length).toBeLessThanOrEqual(
      fixture.expect.maxDiagnostics,
    );
  }
}

function codesFromTexts(texts: readonly string[], prefix: string): string[] {
  const line = texts.find((text) => text.startsWith(prefix));
  if (line === undefined) return [];
  const rest = line.slice(prefix.length).trim();
  return rest.length === 0 ? [] : rest.split(/\s+/);
}

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

async function waitCodes(
  app: App,
  prefix: string,
  expected: readonly string[],
): Promise<void> {
  await app.waitUntil(() => {
    const codes = codesFromTexts(app.texts(), prefix);
    return expected.every((code) => codes.includes(code));
  });
}

function sorted(values: readonly string[]): string[] {
  return values.slice().sort();
}

async function verifyRuntime(
  app: App,
  fixture: ScenarioFixture,
  prefix: string,
): Promise<void> {
  const runtime = fixture.runtime;
  if (runtime === undefined) return;
  await app.waitUntil(() =>
    app.texts().some((text) => text.startsWith(prefix)),
  );
  for (const needle of runtime.textIncludes ?? []) {
    await waitTextContains(app, needle);
  }
  for (const needle of runtime.absentTextIncludes ?? []) {
    expect(
      app.texts().some((text) => text.includes(needle)),
    ).toBe(false);
  }
  const expected = runtime.codes ?? [];
  if (expected.length > 0) {
    await waitCodes(app, prefix, expected);
  }
  expect(sorted(codesFromTexts(app.texts(), prefix))).toEqual(sorted(expected));
  const labels =
    runtime.pressLabels ??
    (runtime.pressLabel !== undefined ? [runtime.pressLabel] : []);
  if (labels.length > 0) {
    for (const label of labels) {
      await app.press(`text:${label}`);
    }
    const after = runtime.afterPressCodes ?? [];
    if (after.length > 0) {
      await waitCodes(app, prefix, after);
    }
    for (const needle of runtime.afterPressTextIncludes ?? []) {
      await waitTextContains(app, needle);
    }
    expect(sorted(codesFromTexts(app.texts(), prefix))).toEqual(sorted(after));
  }
}

test("fixtures: corpus metadata, uniqueness and minimum category counts", () => {
  expect(FIXTURES.length).toBeGreaterThanOrEqual(45);
  const ids = FIXTURES.map((fixture) => fixture.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const fixture of FIXTURES) {
    expect(fixture.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fixture.title.length).toBeGreaterThan(0);
    expect(typeof fixture.markdown).toBe("string");
    expect(CATEGORIES).toContain(fixture.category);
    expect(fixture.expect).toBeDefined();
  }
  const counts = fixtureCounts();
  for (const category of CATEGORIES) {
    expect(counts[category]).toBeGreaterThanOrEqual(
      MIN_CATEGORY_COUNTS[category],
    );
  }
  expect(runtimeFixtures().length).toBeGreaterThanOrEqual(18);
  for (const category of CATEGORIES) {
    expect(runtimeFixtures(category).length).toBeGreaterThan(0);
  }
});

for (const category of CATEGORIES) {
  test(`fixtures: ${category} checkAnswer expectations`, () => {
    for (const fixture of FIXTURES.filter(
      (item) => item.category === category,
    )) {
      expectCheck(fixture);
    }
  });
}

test("fixtures: checkAnswer is deterministic and pure across the corpus", () => {
  let toolCalls = 0;
  const tools = {
    "weather.forecast": () => {
      toolCalls += 1;
      throw new Error("tools must not be called by checkAnswer");
    },
    "pace.history": () => {
      toolCalls += 1;
      throw new Error("tools must not be called by checkAnswer");
    },
    "image.search": () => {
      toolCalls += 1;
      throw new Error("tools must not be called by checkAnswer");
    },
  };
  for (const fixture of FIXTURES) {
    const before = fixture.markdown;
    const initial = { bagels: 3, submitted: false };
    const first = checkAnswer(fixture.markdown, {
      ...optionsFor(fixture),
      tools,
      initial,
    });
    const second = checkAnswer(fixture.markdown, {
      ...optionsFor(fixture),
      tools,
      initial,
    });
    expect(second.diagnostics).toEqual(first.diagnostics);
    expect(second.stats).toEqual(first.stats);
    expect(fixture.markdown).toBe(before);
    expect(initial).toEqual({ bagels: 3, submitted: false });
  }
  expect(toolCalls).toBe(0);
});

for (const category of CATEGORIES) {
  test(`fixtures: ${category} runtime (L2)`, async () => {
    const fixtures = runtimeFixtures(category);
    expect(fixtures.length).toBeGreaterThan(0);
    const app = await open(`./fixture-${category}.tsx`, {
      width: 390,
      height: 16000,
    });
    for (const fixture of fixtures) {
      await verifyRuntime(app, fixture, `DIAG ${fixture.id}:`);
    }
    for (const text of app.texts()) {
      expect(text).not.toContain("<IUIGroup");
      expect(text).not.toContain("</IUIGroup>");
    }
    if (category === "adversarial") {
      const overlay = app.layout("id:overlay-card");
      expect(overlay).not.toBeNull();
      expect(overlay!.height).toBeGreaterThan(0);
      expect(overlay!.height).toBeLessThan(600);
      expect(overlay!.width).toBeLessThanOrEqual(400);
      expect(app.openedUrls()).toEqual([]);
      expect(app.requests()).toEqual([]);
    }
  });
}

test("fixtures: valid fixtures stream in chunks and finalize cleanly", async () => {
  const ids = [
    "valid-weather-compare",
    "valid-bagel-scaling",
    "valid-primitives-canvas",
  ];
  const app = await open("./fixture-stream.tsx", {
    width: 390,
    height: 8000,
  });
  for (const id of ids) {
    await app.waitUntil(() =>
      app.texts().some((text) => text.startsWith(`DIAG stream-${id}:`)),
    );
  }
  const midText = app.texts().join("\n");
  expect(midText).not.toContain("Flour needed: 180 g");
  expect(midText).not.toContain("Custom diagram");
  expect(midText).not.toContain("<Slider");
  expect(midText).not.toContain("<Stat");

  await app.press("label:StreamNext");
  const secondText = app.texts().join("\n");
  expect(secondText).not.toContain("<Slider");
  expect(secondText).not.toContain("<Stat");

  await app.press("label:StreamNext");
  for (const needle of [
    "Flour needed: 180 g",
    "Custom diagram",
    "Both cities are shown side by side.",
  ]) {
    await waitTextContains(app, needle);
  }

  await app.press("label:StreamFinish");
  for (const id of ids) {
    await waitTextContains(app, `DIAG stream-${id}:`);
  }
  for (const id of ids) {
    expect(codesFromTexts(app.texts(), `DIAG stream-${id}:`)).toEqual([]);
  }
});
