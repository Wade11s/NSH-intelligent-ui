import { expect, open, test, type App } from "nsh/test";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

test("initial UI renders and Run evaluates the sample object", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("text:QuickJS Sandbox Demo");
  expect(app.texts().join("\n")).toContain("Ready");

  await app.press("id:run-button");
  await waitTextContains(app, "ok");
  await waitTextContains(app, '"sum":12');
  await waitTextContains(app, "memoryLimitBytes 8388608");
});

test("infinite loop preset hits the budget and the app stays responsive", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("text:QuickJS Sandbox Demo");

  await app.press("id:loop-button");
  await waitTextContains(app, "error · budget");
  await waitTextContains(app, "Execution budget exceeded");

  await app.clear("id:code-input");
  await app.type("id:code-input", "1 + 2");
  await app.press("id:run-button");
  await waitTextContains(app, "ok");
  await waitTextContains(app, "valueJson: 3");
});

test("memory preset hits the memory limit and input JSON is exposed", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("text:QuickJS Sandbox Demo");

  await app.press("id:memory-button");
  await waitTextContains(app, "error · memory");
  await waitTextContains(app, "Memory limit exceeded");

  await app.clear("id:code-input");
  await app.type("id:code-input", "input.city");
  await app.clear("id:options-input");
  await app.type("id:options-input", "{}");
  await app.press("id:run-button");
  await waitTextContains(app, "ok");
  await waitTextContains(app, '"Seattle"');
});
