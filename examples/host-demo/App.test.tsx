import { expect, open, test, type App } from "nsh/test";
import { buildSystemPrompt, builtinSpecs, checkAnswer } from "nsh-intelligent-ui/prompt";
import { DEMO_ANSWER } from "./demo-answer";
import { stockQuoteSpec } from "./host-components";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

test("demo answer passes checkAnswer with the host spec and tool", () => {
  const specs = [...builtinSpecs(), stockQuoteSpec];
  const result = checkAnswer(DEMO_ANSWER, {
    specs,
    tools: ["quote.lookup"],
  });
  expect(result.stats.valid).toBe(true);
  const errors = result.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  );
  expect(errors).toEqual([]);

  const prompt = buildSystemPrompt({
    specs,
    tools: { "quote.lookup": "Look up a local mock stock quote by symbol." },
  });
  expect(prompt).toContain("### StockQuote");
  expect(prompt).toContain("quote.lookup");
});

test("host demo renders the domain component and updates from the host tool", async () => {
  const app = await open("./App.tsx", { width: 1000, height: 1400 });
  await app.waitFor("text:Host Integration Demo");
  await app.waitFor("text:ACME · Host component");
  await waitTextContains(app, "Awaiting quote");
  await waitTextContains(app, "Shares you can buy");
  await waitTextContains(app, "38");
  await app.press("label:Refresh quote");
  await waitTextContains(app, "$128.40 USD");
  await waitTextContains(app, "+1.80% today");
  expect(app.texts().join("\n")).not.toContain("E_");
});
