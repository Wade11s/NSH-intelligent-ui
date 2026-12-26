import { expect, open, test } from "nsh/test";
import { checkAnswer } from "nsh-intelligent-ui";
import { labComponentSpecs } from "./app/specs";
import { SHOWCASE_SOURCE } from "./app/showcase-source";

async function saveShot(
  app: Awaited<ReturnType<typeof open>>,
  path: string,
): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("real platform")) return false;
    throw error;
  }
}

test("L1 showcase source is a valid iui/1 answer with no diagnostics", () => {
  const result = checkAnswer(SHOWCASE_SOURCE, {
    specs: labComponentSpecs(),
    tools: ["weather.forecast", "image.search", "weather.sample", "image.sample"],
  });
  expect(result.stats.valid).toBe(true);
  expect(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
  ).toHaveLength(0);
  expect(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "warning"),
  ).toHaveLength(0);
});

test("L2 showcase renders live components, interacts, switches to chat and captures screenshots", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 840 });
  await app.waitFor("text:Generative UI, rendered natively");
  await app.waitFor("text:Quiz form");
  await app.waitFor("text:Sunset simulator");
  await app.waitFor("text:Flour needed: 300 g");

  const root = app.layout("id:lab-root");
  const center = app.layout("id:lab-center");
  expect(root?.width ?? 9999).toBeLessThanOrEqual(1280);
  expect(center?.width ?? 0).toBeGreaterThan(200);
  expect((center?.x ?? 0) + (center?.width ?? 0)).toBeLessThanOrEqual(1281);

  await app.setColorScheme("light");
  await saveShot(app, "/tmp/iui-screenshots/showcase-light.png");
  await app.setColorScheme("dark");
  await saveShot(app, "/tmp/iui-screenshots/showcase-dark.png");

  // Live bound control: the showcase runs through the real AnswerStore.
  await app.press("label:Advance time");
  await app.waitFor("text:Sunset at 55%");

  // Workspace navigation: the chat host stays one click away.
  await app.press("label:Open chat host");
  await app.waitFor("label:Prompt");
  await app.waitFor("text:Start a conversation");
  await app.press("label:Scenario: Bagel recipe scaling");
  await app.waitUntil(() =>
    (app.value("label:Prompt") ?? "").includes("bagel recipe"),
  );
});

test("L2 showcase phone layout stays inside 390px", async () => {
  const app = await open("./App.tsx", { width: 390, height: 844 });
  await app.waitFor("text:Generative UI, rendered natively");
  const root = app.layout("id:lab-root");
  const center = app.layout("id:lab-center");
  expect(root?.width ?? 9999).toBeLessThanOrEqual(390);
  expect(center?.width ?? 0).toBeGreaterThan(200);
  expect((center?.x ?? 0) + (center?.width ?? 0)).toBeLessThanOrEqual(391);
  // Narrow layout hides the sidebar; the toggle reveals it.
  await app.press("label:Toggle scenarios");
  await app.waitFor("text:Intelligent UI Lab");
});
