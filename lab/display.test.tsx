import { expect, open, test } from "nsh/test";
import type { AccessibilityNode, App, LayoutTreeNode } from "nsh/test";
import {
  ChartImpl,
  DiffImpl,
  ImageImpl,
  ProgressImpl,
  StatImpl,
  builtinSpecMap,
  checkAnswer,
  displayComponents as rootDisplayComponents,
} from "nsh-intelligent-ui";
import {
  chartSpec,
  diffSpec,
  displayComponents,
  imageSpec,
  progressSpec,
  statSpec,
} from "../src/ui/specs-display";

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function layoutOf(app: App, selector: string) {
  const layout = app.layout(selector);
  if (layout === null) throw new Error(`missing layout for ${selector}`);
  return layout;
}

function styleOf(app: App, selector: string) {
  const style = app.viewStyle(selector);
  if (style === null) throw new Error(`missing viewStyle for ${selector}`);
  return style;
}

function findNode(
  node: AccessibilityNode | null,
  predicate: (entry: AccessibilityNode) => boolean,
): AccessibilityNode | undefined {
  if (node === null) return undefined;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findNode(child, predicate);
    if (found !== undefined) return found;
  }
  return undefined;
}

function accByRole(
  app: App,
  role: string,
  name: string,
): AccessibilityNode | undefined {
  return findNode(
    app.accessibility(),
    (node) =>
      node.role === role && (node.name === name || node.label === name),
  );
}

function accByName(app: App, name: string): AccessibilityNode | undefined {
  return findNode(
    app.accessibility(),
    (node) => node.name === name || node.label === name,
  );
}

async function waitForAcc(
  app: App,
  predicate: (node: AccessibilityNode) => boolean,
): Promise<void> {
  await app.waitUntil(() => findNode(app.accessibility(), predicate) !== undefined);
}

function maxRight(nodes: readonly LayoutTreeNode[]): number {
  let max = 0;
  for (const node of nodes) {
    const right = node.frame.x + node.frame.width;
    if (right > max) max = right;
    const childMax = maxRight(node.children);
    if (childMax > max) max = childMax;
  }
  return max;
}

function maxRightOf(app: App): number {
  try {
    return maxRight(app.layoutTree());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // layoutTree is headless-only; on real targets the per-view layouts above
    // still cover the responsive width assertions.
    if (message.includes("headless") || message.includes("unsupported")) {
      return 0;
    }
    throw error;
  }
}

async function saveShot(app: App, path: string): Promise<boolean> {
  try {
    await app.screenshot(path);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("real platform")) return false;
    throw error;
  }
}

test("display specs align with builtin specs and registration map", () => {
  const builtin = builtinSpecMap();
  const specs = [
    ["Stat", statSpec],
    ["Progress", progressSpec],
    ["Chart", chartSpec],
    ["Diff", diffSpec],
    ["Image", imageSpec],
  ] as const;
  for (const [name, spec] of specs) {
    expect(spec).toEqual(builtin[name]);
  }
  expect(Object.keys(displayComponents)).toEqual([
    "Stat",
    "Progress",
    "Chart",
    "Diff",
    "Image",
  ]);
  for (const name of Object.keys(displayComponents)) {
    const entry = displayComponents[name];
    expect(entry.spec).toEqual(builtin[name]);
    expect(typeof entry.impl).toBe("function");
  }
  expect(statSpec.children).toBe("none");
  expect(statSpec.source).toBe(true);
  expect(progressSpec.children).toBe("none");
  expect(chartSpec.children).toBe("none");
  expect(diffSpec.children).toBe("none");
  expect(imageSpec.children).toBe("none");
  expect(rootDisplayComponents.Chart.spec).toEqual(builtin.Chart);
  expect(typeof StatImpl).toBe("function");
  expect(typeof ProgressImpl).toBe("function");
  expect(typeof ChartImpl).toBe("function");
  expect(typeof DiffImpl).toBe("function");
  expect(typeof ImageImpl).toBe("function");
});

test("checkAnswer waives patch-provided required props only for source-bound components", () => {
  const valid = checkAnswer(
    '<Stat id="s" label="Temp" source="weather" />\n\n<Progress id="p" source="job" />\n\n<Diff id="d" source="draft" />\n\n<Chart id="c" source="pace" type="line" />\n\n<Image id="i" alt="Photo" source="image.search" />',
  );
  expect(
    valid.diagnostics.filter((d) => d.code === "W_PROP_REQUIRED"),
  ).toHaveLength(0);

  const bareStat = checkAnswer('<Stat label="x" />');
  expect(
    bareStat.diagnostics.some((d) => d.code === "W_PROP_REQUIRED"),
  ).toBe(true);
  const bareDiff = checkAnswer('<Diff />');
  expect(
    bareDiff.diagnostics.filter((d) => d.code === "W_PROP_REQUIRED").length,
  ).toBeGreaterThanOrEqual(2);
});

test("Stat renders metrics, tones, source loading/error and invalid values", async () => {
  const app = await open("./display-stat.tsx", { width: 1000, height: 3000 });
  await app.waitFor("text:Temperature");
  await waitTextContains(app, "62");
  await app.waitFor("text:°F");
  await app.waitFor("text:-3.5");
  await app.waitFor("text:Compared with yesterday");
  await app.waitFor("text:1250");
  await app.waitFor("text:+12%");
  await app.waitFor("text:steady");

  // Tone classes resolve to distinct semantic tokens.
  const baseValue = app.spanStyle("text:62");
  const primaryValue = app.spanStyle("text:1250");
  const mutedValue = app.spanStyle("text:steady");
  const destructiveValue = app.spanStyle("text:7");
  const negativeDelta = app.spanStyle("text:-3.5");
  const positiveDelta = app.spanStyle("text:+12%");
  expect(primaryValue.color).not.toBe(baseValue.color);
  expect(mutedValue.color).not.toBe(baseValue.color);
  expect(destructiveValue.color).not.toBe(baseValue.color);
  expect(negativeDelta.color).not.toBe(positiveDelta.color);

  // Source-bound Stat shows a loading placeholder with its label.
  expect(app.texts()).toContain("Source temperature");
  expect(app.texts()).toContain("Loading…");

  await app.press("label:Patch source");
  await waitTextContains(app, "21.5");
  await app.waitFor("text:+1.2");
  await app.waitFor("text:From source tool");

  // Pure source-only Stat (no value attr) loads then renders patch data.
  expect(app.texts()).toContain("Pure source metric");
  await app.press("label:Patch pure stat");
  await waitTextContains(app, "21");

  await app.press("label:Error source");
  await waitTextContains(app, "Unavailable");

  // Object and NaN values degrade to a placeholder without throwing.
  await app.press("label:Set bad object");
  await app.waitUntil(() => app.texts().filter((t) => t === "—").length >= 1);
  await app.press("label:Set bad number");
  await app.waitUntil(() => app.texts().filter((t) => t === "—").length >= 1);
  // Direct component props with NaN/object values also degrade safely.
  expect(app.texts()).toContain("Direct NaN metric");
  expect(app.texts()).toContain("Direct object metric");
  expect(app.texts().filter((t) => t === "—").length).toBeGreaterThanOrEqual(3);
  expect(app.texts().join("\n")).not.toContain("E_COMPONENT_THREW");
});

test("Progress clamps values, formats percent/raw and exposes progressbar role", async () => {
  const app = await open("./display-stat.tsx", { width: 1000, height: 3000 });
  await app.waitFor("label:Goal");
  await waitTextContains(app, "4 / 10");
  expect(accByRole(app, "progressbar", "Goal")?.value).toBe("4 / 10");

  await waitTextContains(app, "50%");
  expect(accByRole(app, "progressbar", "Fraction")?.value).toBe("50%");

  await waitTextContains(app, "10 / 10");
  expect(accByRole(app, "progressbar", "Clamped high")?.value).toBe("10 / 10");

  await waitTextContains(app, "0 / 10");
  expect(accByRole(app, "progressbar", "Clamped low")?.value).toBe("0 / 10");

  // max <= 0 falls back to 1; value 3 clamps to 1 -> 100%.
  expect(accByRole(app, "progressbar", "Zero max")?.value).toBe("100%");

  // NaN value clamps to 0 instead of crashing (direct component props).
  expect(accByRole(app, "progressbar", "Direct NaN")?.value).toBe("0 / 10");

  // Plain object values are unavailable, not a 0% progress bar.
  await waitTextContains(app, "Direct object progress");
  await waitTextContains(app, "Unavailable");
  expect(accByRole(app, "progressbar", "Direct object progress")).toBeUndefined();

  // showValue=false hides the readout but keeps the accessible value.
  expect(app.texts()).not.toContain("7 / 10");
  expect(accByRole(app, "progressbar", "Hidden value")?.value).toBe("7 / 10");

  // Source-bound progress: loading -> data patch.
  expect(app.texts()).toContain("Source progress");
  await app.press("label:Patch progress");
  await waitTextContains(app, "6 / 10");
  expect(accByRole(app, "progressbar", "Source progress")?.value).toBe("6 / 10");

  // Pure source-only Progress (no value attr) loads then renders scalar data.
  expect(app.texts()).toContain("Pure progress");
  await app.press("label:Patch pure progress");
  await waitTextContains(app, "50%");
  expect(accByRole(app, "progressbar", "Pure progress")?.value).toBe("50%");
});

test("Chart renders all types, labels, clamped heights and phone width", async () => {
  const app = await open("./display-chart.tsx", { width: 1000, height: 7500 });
  await app.waitFor("text:Line Chart");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Line Chart (line chart)");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Bar Chart (bar chart)");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Area Chart (area chart)");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Pie Chart (pie chart)");
  expect(accByRole(app, "image", "Pie Chart (pie chart)")?.value).toBe("3 points");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Scatter Chart (scatter chart)");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Series Chart (line chart)");

  // Legends and axis labels are rendered as text.
  await waitTextContains(app, "Alpha");
  await waitTextContains(app, "Beta");
  await waitTextContains(app, "A: 3");
  await waitTextContains(app, "B: 5");
  await app.waitFor("text:Month");
  await app.waitFor("text:Value");
  await app.waitFor("text:Index");
  await app.waitFor("text:Count");

  // Height clamps to 100..800.
  const tall = layoutOf(app, "id:tallChart-plot");
  const short = layoutOf(app, "id:shortChart-plot");
  expect(tall.height).toBeLessThanOrEqual(801);
  expect(tall.height).toBeGreaterThanOrEqual(700);
  expect(short.height).toBeGreaterThanOrEqual(99);
  expect(short.height).toBeLessThanOrEqual(201);

  // Charts fit a 390px phone viewport without horizontal overflow.
  await app.setViewport(390, 844);
  await app.waitFor("text:Line Chart");
  const line = layoutOf(app, "id:lineChart");
  expect(line.width).toBeLessThanOrEqual(390);
  expect(line.x + line.width).toBeLessThanOrEqual(391);
  expect(maxRightOf(app)).toBeLessThanOrEqual(391);
});

test("Chart handles loading, empty, invalid, error and fenced chart states", async () => {
  const app = await open("./display-chart.tsx", { width: 1000, height: 7500 });
  await app.waitFor("text:Live Chart");
  await waitTextContains(app, "Loading chart…");
  await app.waitFor("text:Empty Chart");
  await waitTextContains(app, "Nothing here");
  await waitTextContains(app, "Invalid Chart");
  await waitTextContains(app, "No data");

  await app.press("label:Patch live chart");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Live Chart (line chart)");

  await app.press("label:Error live chart");
  await waitTextContains(app, "Chart unavailable");

  // Pure source-only Chart (no data attr) loads then renders patch data.
  expect(app.texts()).toContain("Pure Chart");
  await app.press("label:Patch pure chart");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Pure Chart (line chart)");

  // Valid fenced chart renders the real Chart component, semantically
  // identical to <Chart /> (no extra metadata caption).
  await app.waitFor("text:Fence Sales");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Fence Sales (bar chart)");
  expect(app.texts()).not.toContain("Fence Sales (bar, 3 points)");
  await app.waitFor("text:Q");
  await app.waitFor("text:Rev");

  // yLabel sits above the plot area; xLabel is centered below the plot axis.
  const fencePlot = layoutOf(app, "id:chart-plot");
  const fenceChart = layoutOf(app, "id:chart");
  const yLabelLayout = layoutOf(app, "text:Rev");
  const xLabelLayout = layoutOf(app, "text:Q");
  expect(yLabelLayout.y).toBeLessThan(fencePlot.y);
  expect(xLabelLayout.y).toBeGreaterThan(fencePlot.y + fencePlot.height);
  expect(
    Math.abs(
      xLabelLayout.x +
        xLabelLayout.width / 2 -
        (fenceChart.x + fenceChart.width / 2),
    ),
  ).toBeLessThanOrEqual(4);

  // Invalid JSON at finish falls back to raw code text.
  await app.waitFor("text:{not json}");
  expect(app.texts().join("\n")).not.toContain("E_COMPONENT_THREW");
});

test("chart fenced block streams loading skeleton, then real chart or raw code", async () => {
  const app = await open("./display-chart-stream.tsx", { width: 1000, height: 1200 });
  await waitTextContains(app, "Loading chart…");
  expect(app.texts().join("\n")).not.toContain('"type":"bar"');

  await app.press("label:Complete chart");
  await app.waitFor("text:Stream Chart");
  await waitForAcc(app, (node) => node.role === "image" && node.label === "Stream Chart (bar chart)");
  expect(app.texts()).not.toContain("Stream Chart (bar, 3 points)");

  const broken = await open("./display-chart-stream.tsx", { width: 1000, height: 1200 });
  await waitTextContains(broken, "Loading chart…");
  await broken.press("label:Break chart");
  await broken.waitFor("text:{not json}");
});

test("chart fenced block respects host Chart override and matches Chart props", async () => {
  const app = await open("./display-chart-override.tsx", { width: 1000, height: 1000 });
  await waitTextContains(app, "Override bar Direct 2");
  const matches = app.texts().filter((text) => text === "Override bar Direct 2");
  expect(matches).toHaveLength(2);
  expect(app.count("id:override-chart")).toBe(2);
});

test("Diff renders unified/split changes, reactive updates and phone width", async () => {
  const app = await open("./display-diff.tsx", { width: 1000, height: 3200 });
  await waitTextContains(app, "Draft one");
  await waitTextContains(app, "Draft two");
  await waitTextContains(app, "Added line");
  await waitTextContains(app, "Hello world");
  await waitTextContains(app, "Loading diff…");

  const unified = layoutOf(app, "id:unifiedDiff");
  const split = layoutOf(app, "id:splitDiff");
  expect(unified.width).toBeGreaterThan(600);
  expect(split.width).toBeGreaterThan(600);

  await app.press("label:Patch diff");
  await waitTextContains(app, "Old value");
  await waitTextContains(app, "New value");

  await app.press("label:Error diff");
  await waitTextContains(app, "Diff unavailable");

  // Pure source-only Diff (no before/after attrs) loads then renders patch data.
  expect(app.texts()).toContain("Loading diff…");
  await app.press("label:Patch pure diff");
  await waitTextContains(app, "Alpha draft");
  await waitTextContains(app, "Beta draft");

  await app.press("label:Update diff");
  await waitTextContains(app, "Draft three");
  expect(app.texts()).not.toContain("Draft two");

  await app.setViewport(390, 844);
  await app.waitFor("text:Draft three");
  const phoneDiff = layoutOf(app, "id:unifiedDiff");
  expect(phoneDiff.width).toBeLessThanOrEqual(390);
  expect(phoneDiff.x + phoneDiff.width).toBeLessThanOrEqual(391);
  expect(maxRightOf(app)).toBeLessThanOrEqual(391);
});

test("Image validates URLs, shows placeholders/loading, source patches and diagnostics", async () => {
  const app = await open("./display-image.tsx", { width: 1000, height: 5000 });
  await waitTextContains(app, "Image unavailable: Blocked host");
  await waitTextContains(app, "Image unavailable: JS scheme");
  await waitTextContains(app, "Image unavailable: Data scheme");
  await waitTextContains(app, "Image unavailable: Empty source");
  await waitTextContains(app, "Loading image…");
  await waitTextContains(app, "W_URL_BLOCKED");

  // Allowed loopback image renders with its alt label.
  await waitForAcc(app, (node) => node.label === "Allowed loopback" || node.name === "Allowed loopback");
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("Image unavailable: Allowed loopback");

  // Source patch resolves { src } and updates the image reactively; explicit
  // alt prop wins over a data-slot alt.
  await app.press("label:Patch image");
  await waitForAcc(app, (node) => node.label === "Eiffel" || node.name === "Eiffel");
  expect(
    findNode(
      app.accessibility(),
      (node) => node.label === "Eiffel Tower" || node.name === "Eiffel Tower",
    ),
  ).toBeUndefined();
  const imageLayout = layoutOf(app, "id:sourceImg");
  expect(imageLayout.width).toBeLessThanOrEqual(1000);
  expect(imageLayout.height / imageLayout.width).toBeGreaterThan(0.5);
  expect(imageLayout.height / imageLayout.width).toBeLessThan(0.63);

  // Data-slot alt is used only when the alt prop is absent/empty.
  await app.press("label:Patch data alt");
  await waitForAcc(app, (node) => node.label === "Data alt label" || node.name === "Data alt label");

  await app.press("label:Error image");
  await waitTextContains(app, "Image unavailable: Eiffel");

  await app.press("label:Clear image");
  await waitTextContains(app, "Image unavailable: Eiffel");

  await app.failImages("http://127.0.0.1:8080/pic.png");
  await waitTextContains(app, "Image unavailable: Allowed loopback");
});

test("allowed and empty Image record no W_URL_BLOCKED diagnostic", async () => {
  const app = await open("./display-image-clean.tsx", { width: 800, height: 2400 });
  await waitForAcc(app, (node) => node.label === "Clean image" || node.name === "Clean image");
  await waitTextContains(app, "Image unavailable: Empty clean");
  expect(app.texts().join("\n")).not.toContain("W_URL_BLOCKED");
});

test("display showcase fits phone/desktop and captures light/dark screenshots", async () => {
  const app = await open("./display-showcase.tsx", { width: 1000, height: 2600 });
  await app.waitFor("text:Weekly Overview");
  await app.waitFor("text:Temperature");
  await app.waitFor("text:Sales");
  await waitTextContains(app, "Draft one");
  await app.waitUntil(
    () =>
      findNode(
        app.accessibility(),
        (node) => node.label === "Allowed loopback" || node.name === "Allowed loopback",
      ) !== undefined ||
      app.texts().some((text) => text.includes("Image unavailable: Allowed loopback")),
  );

  await app.setColorScheme("light");
  const lightStyle = styleOf(app, "id:showcaseTemp");
  await saveShot(app, "/tmp/iui-screenshots/iu13-showcase-light-desktop.png");
  await app.setColorScheme("dark");
  const darkStyle = styleOf(app, "id:showcaseTemp");
  expect(lightStyle.backgroundColor).not.toBe(darkStyle.backgroundColor);
  await saveShot(app, "/tmp/iui-screenshots/iu13-showcase-dark-desktop.png");

  await app.setViewport(390, 844);
  await app.waitFor("text:Weekly Overview");
  const chart = layoutOf(app, "id:showcaseChart");
  expect(chart.width).toBeLessThanOrEqual(390);
  expect(maxRightOf(app)).toBeLessThanOrEqual(391);

  await app.setColorScheme("light");
  await saveShot(app, "/tmp/iui-screenshots/iu13-showcase-light-phone.png");
  await app.setColorScheme("dark");
  await saveShot(app, "/tmp/iui-screenshots/iu13-showcase-dark-phone.png");
});
