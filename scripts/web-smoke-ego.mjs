/**
 * IU-042 web smoke Ego Lite script.
 *
 * Run by scripts/web-smoke.mjs inside `ego-browser nodejs` with a prepended
 * `const CONFIG = {...};` (ego scripts do not inherit shell environment
 * variables). Zero imports: it only uses the documented Ego TaskSpace/Page
 * APIs plus standard page JavaScript inside `page.evaluate`.
 *
 * Covers:
 *  - packaged strict-CSP boot (title, WASM, 0 CSP/console errors)
 *  - desktop/phone light+dark screenshots and overflow checks
 *  - theme toggle computed-style change
 *  - keyboard Tab order + visible focus indicator
 *  - Direct mode composer typing, reasoning separation, scenario switching
 *  - bagel Slider adjusted with a real mouse click while streaming
 *  - Box/Text/Canvas + logic sunset scenario and logic-budget failure rollback
 *  - gateway mode against the loopback gateway on 127.0.0.1:8798
 *  - CSP exfiltration 4-vector block evidence (image/fetch/iframe/inline script)
 *  - dev server boot (`nsh run --target web`)
 */

const checks = [];
const results = {};

function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function btnSel(label) {
  return `[role="button"][aria-label="${label}"]`;
}

function summarizeLogs(events) {
  const security = [];
  const consoleErrors = [];
  const exceptions = [];
  const all = [];
  for (const event of events) {
    if (event.method === "Log.entryAdded") {
      const entry = event.params && event.params.entry ? event.params.entry : {};
      const item = {
        phase: event.__phase,
        level: entry.level,
        source: entry.source,
        text: entry.text,
        url: entry.url,
      };
      all.push(item);
      if (entry.source === "security" || /Content Security Policy/i.test(entry.text || "")) {
        security.push(item);
      }
      if (entry.level === "error") consoleErrors.push(item);
    } else if (event.method === "Runtime.exceptionThrown") {
      const details = event.params ? event.params.exceptionDetails : {};
      exceptions.push({
        text: details.text,
        exception: details.exception ? details.exception.description : undefined,
      });
    } else if (event.method === "Runtime.consoleAPICalled") {
      const type = event.params ? event.params.type : "";
      const args = (event.params && event.params.args) || [];
      const text = args.map((a) => (a && (a.value !== undefined ? a.value : a.description)) || "").join(" ");
      all.push({ phase: event.__phase, level: type, source: "console", text });
      if (type === "error") consoleErrors.push({ phase: event.__phase, source: "console", text });
    }
  }
  return { security, consoleErrors, exceptions, all };
}

function collectNetwork(events) {
  const origins = new Set();
  const urls = [];
  const failures = [];
  const responses = [];
  for (const event of events) {
    if (event.method === "Network.requestWillBeSent") {
      const url = (event.params && event.params.request && event.params.request.url) || "";
      urls.push(url);
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") origins.add(parsed.origin);
      } catch {
        // ignore non-URL requests
      }
    } else if (event.method === "Network.responseReceived") {
      const response = (event.params && event.params.response) || {};
      responses.push({
        url: response.url,
        status: response.status,
        mimeType: response.mimeType,
        headers: response.headers || {},
      });
    } else if (event.method === "Network.loadingFailed") {
      failures.push({
        errorText: event.params ? event.params.errorText : undefined,
        blockedReason: event.params ? event.params.blockedReason : undefined,
        type: event.params ? event.params.type : undefined,
        requestId: event.params ? event.params.requestId : undefined,
      });
    }
  }
  return { origins: Array.from(origins), urls, failures, responses };
}

const task = await createTaskSpace(CONFIG.taskSpaceName);
const page = task.page("p1");
const normalEvents = [];

async function drainTo(target, phase) {
  const events = await page.events();
  if (events && events.length > 0) {
    for (const event of events) event.__phase = phase;
    target.push(...events);
  }
  return events || [];
}

async function setViewport(width, height) {
  // Ego's browser has a 2/3 page zoom: innerWidth = overrideWidth / 0.667 and
  // devicePixelRatio = deviceScaleFactor * 0.667. Using deviceScaleFactor 1.5
  // makes dpr 1.0 (1 CSS px = 1 screenshot px) and an override of
  // ceil(desired * 0.667) makes the CSS layout match the requested size.
  const overrideWidth = Math.ceil((width * 2) / 3);
  const overrideHeight = Math.ceil((height * 2) / 3);
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: overrideWidth,
    height: overrideHeight,
    deviceScaleFactor: 1.5,
    mobile: false,
  });
  await sleep(350);
  const actual = await page.evaluate(() => {
    const header = document.querySelector('[data-testid="lab-header"]');
    const main = document.querySelector('[data-testid="lab-main"]');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    return {
      iw: innerWidth,
      ih: innerHeight,
      sw: document.documentElement.scrollWidth,
      sh: document.documentElement.scrollHeight,
      header: rect(header),
      main: rect(main),
    };
  });
  return { requested: { width, height }, override: { width: overrideWidth, height: overrideHeight }, ...actual };
}

let childProcessModule = null;
async function activateEgoWindow() {
  // Page.captureScreenshot waits for a compositor frame; an occluded Ego Lite
  // window can defer frames indefinitely. Bringing Ego Lite to the front makes
  // the capture return in ~70ms (and avoids CDP timeouts that stall input).
  try {
    if (!childProcessModule) childProcessModule = await import("node:child_process");
    childProcessModule.spawnSync(
      "osascript",
      ["-e", 'tell application "ego lite" to activate'],
      { encoding: "utf8", timeout: 5000 },
    );
  } catch {
    // best effort
  }
  await sleep(220);
}

async function shot(name, width, height) {
  await sleep(220);
  const path = `${CONFIG.screenshotsDir}/${name}`;
  // Capture the full CSS viewport at dpr 1.0. The desktop CSS viewport is
  // 1281x861 (1px larger than 1280x860 because 1280*2/3 is fractional);
  // scripts/web-smoke.mjs crops that 1px to the exact curated dimensions.
  let data = null;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await activateEgoWindow();
      const captured = await page.cdp(
        "Page.captureScreenshot",
        { format: "png", captureBeyondViewport: false },
        { timeout: 6000 },
      );
      if (captured && typeof captured.data === "string" && captured.data.length > 0) {
        data = captured.data;
        break;
      }
      lastError = new Error("empty screenshot data");
    } catch (error) {
      lastError = error;
    }
  }
  if (!data) {
    throw lastError || new Error(`Page.captureScreenshot failed for ${name}`);
  }
  const fs = await import("node:fs/promises");
  await fs.writeFile(path, Buffer.from(data, "base64"));
  return path;
}

async function waitReady() {
  await page.waitForFunction(
    () =>
      document.title === "Intelligent UI Lab" &&
      document.body.innerText.includes("Protocol iui/1") &&
      document.body.innerText.includes("Scenarios"),
    undefined,
    { timeout: 25000, polling: 50 },
  );
  await sleep(300);
}

async function gotoPackaged() {
  await page.goto(CONFIG.packagedUrl, { waitUntil: "load", timeout: 30000 });
  await waitReady();
}

async function readColors() {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="lab-root"]');
    const header = document.querySelector('[data-testid="lab-header"]');
    const title = [...document.querySelectorAll("div,span,p")].find(
      (e) => e.children.length === 0 && e.textContent.trim() === "Intelligent UI Lab",
    );
    const style = (el) => (el ? getComputedStyle(el) : null);
    const themeButton = document.querySelector('[role="button"][aria-label="Toggle theme"]');
    return {
      rootBg: style(root) ? style(root).backgroundColor : null,
      headerBg: style(header) ? style(header).backgroundColor : null,
      titleColor: style(title) ? style(title).color : null,
      theme: themeButton ? themeButton.textContent.trim() : null,
    };
  });
}

async function clickEl(selector, label) {
  // Ego page.click coordinate mapping is unreliable under the 2/3 page zoom
  // with deviceScaleFactor 1.5; compute the element center in CSS pixels and
  // dispatch a real mouse click (documented page.mouse.click API).
  const first = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r0 = el.getBoundingClientRect();
    const visible =
      r0.width > 0 &&
      r0.height > 0 &&
      r0.top >= 0 &&
      r0.left >= 0 &&
      r0.bottom <= innerHeight &&
      r0.right <= innerWidth;
    if (!visible) el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, visible };
  }, selector);
  if (!first) throw new Error(`clickEl: element not found: ${selector}`);
  if (!first.visible) await sleep(90);
  const rect = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  }, selector);
  if (!rect) throw new Error(`clickEl: element disappeared: ${selector}`);
  await page.mouse.click(rect.x, rect.y, { label });
  return rect;
}

async function ensureTheme(target) {
  const label = await page.evaluate(() =>
    (document.querySelector('[role="button"][aria-label="Toggle theme"]')?.textContent || "").trim(),
  );
  if (!label.includes(target)) {
    await clickEl(btnSel("Toggle theme"), `toggle theme to ${target}`);
    await sleep(320);
  }
  return page.evaluate(() =>
    (document.querySelector('[role="button"][aria-label="Toggle theme"]')?.textContent || "").trim(),
  );
}

async function lastAnswerText() {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    return last ? last.innerText : "";
  });
}

try {
  // -------------------------------------------------------------------------
  // 1. Packaged boot under the strict CSP header
  // -------------------------------------------------------------------------
  await page.cdp("egoAutomated.disable");
  await page.cdp("Runtime.enable");
  await page.cdp("Log.enable");
  await page.cdp("Network.enable");
  await page.goto(CONFIG.packagedUrl, { waitUntil: "load", timeout: 30000 });
  await waitReady();
  await sleep(450);
  await drainTo(normalEvents, "boot");

  const boot = await page.evaluate(() => {
    const resources = performance.getEntriesByType("resource").map((r) => r.name);
    return {
      title: document.title,
      text: document.body.innerText.slice(0, 500),
      appChildren: document.querySelector("#app") ? document.querySelector("#app").children.length : 0,
      wasmEntries: resources.filter((name) => name.endsWith(".wasm")),
      resourceOrigins: Array.from(new Set(resources.map((name) => {
        try { return new URL(name).origin; } catch { return null; }
      }).filter(Boolean))),
      scripts: [...document.scripts].map((s) => ({
        type: s.type,
        src: s.src,
        inlineBytes: s.textContent.length,
      })),
    };
  });
  const bootNet = collectNetwork(normalEvents);
  const bootLogs = summarizeLogs(normalEvents);
  const wasmResponse = bootNet.responses.find((r) => (r.url || "").endsWith(".wasm"));
  const docResponse = bootNet.responses.find(
    (r) => r.url === CONFIG.packagedUrl || r.url === CONFIG.packagedUrl.replace(/\/$/, ""),
  );
  const cspHeaderSeen = docResponse
    ? docResponse.headers["content-security-policy"] || docResponse.headers["Content-Security-Policy"] || null
    : null;

  check("packaged boot: title", boot.title === CONFIG.appName, boot.title);
  check(
    "packaged boot: app shell visible",
    boot.text.includes("Intelligent UI Lab") &&
      boot.text.includes("Protocol iui/1") &&
      boot.text.includes("Scenarios") &&
      boot.appChildren > 0,
    boot.text.slice(0, 140),
  );
  check(
    "packaged boot: WASM loaded (application/wasm 200)",
    boot.wasmEntries.length > 0 && !!wasmResponse && wasmResponse.status === 200,
    {
      wasmEntries: boot.wasmEntries,
      wasmResponse: wasmResponse
        ? { status: wasmResponse.status, mimeType: wasmResponse.mimeType }
        : null,
    },
  );
  check("packaged boot: 0 CSP violations", bootLogs.security.length === 0, bootLogs.security);
  check(
    "packaged boot: 0 console errors/exceptions",
    bootLogs.consoleErrors.length === 0 && bootLogs.exceptions.length === 0,
    { consoleErrors: bootLogs.consoleErrors, exceptions: bootLogs.exceptions },
  );
  check(
    "packaged boot: strict CSP header present",
    typeof cspHeaderSeen === "string" &&
      cspHeaderSeen.includes("default-src 'none'") &&
      cspHeaderSeen.includes("'wasm-unsafe-eval'"),
    cspHeaderSeen ? cspHeaderSeen.slice(0, 240) : null,
  );
  results.boot = {
    title: boot.title,
    wasmEntries: boot.wasmEntries,
    wasmResponse: wasmResponse
      ? { status: wasmResponse.status, mimeType: wasmResponse.mimeType, url: wasmResponse.url }
      : null,
    resourceOrigins: boot.resourceOrigins,
    cspHeaderSeen,
    securityViolations: bootLogs.security,
    consoleErrors: bootLogs.consoleErrors,
    exceptions: bootLogs.exceptions,
  };

  // -------------------------------------------------------------------------
  // 2. Desktop 1280x860 light/dark screenshots, overflow, theme toggle
  // -------------------------------------------------------------------------
  const desktopVp = await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  check(
    "desktop: app layout fits 1280 with no horizontal overflow",
    !!desktopVp.header &&
      desktopVp.header.right <= CONFIG.desktopViewport.width + 1 &&
      !!desktopVp.main &&
      desktopVp.main.right <= CONFIG.desktopViewport.width + 1 &&
      desktopVp.sw <= desktopVp.iw + 1,
    desktopVp,
  );

  await ensureTheme("Dark");
  const colorsDark = await readColors();
  const shotDesktopDark = await shot(
    CONFIG.screenshots.desktopDark,
    CONFIG.desktopViewport.width,
    CONFIG.desktopViewport.height,
  );
  await clickEl(btnSel("Toggle theme"), "toggle theme to light");
  await sleep(340);
  const colorsLight = await readColors();
  const shotDesktopLight = await shot(
    CONFIG.screenshots.desktopLight,
    CONFIG.desktopViewport.width,
    CONFIG.desktopViewport.height,
  );
  check(
    "theme toggle: background colors changed",
    colorsDark.rootBg !== colorsLight.rootBg &&
      colorsDark.headerBg !== colorsLight.headerBg &&
      colorsLight.theme.includes("Light"),
    { dark: colorsDark, light: colorsLight },
  );
  check(
    "theme toggle: foreground text color changed",
    colorsDark.titleColor !== colorsLight.titleColor,
    { dark: colorsDark.titleColor, light: colorsLight.titleColor },
  );
  await clickEl(btnSel("Toggle theme"), "toggle theme back to dark");
  await sleep(300);
  const colorsBack = await readColors();
  check(
    "theme toggle: toggles back to dark",
    colorsBack.rootBg === colorsDark.rootBg && colorsBack.theme.includes("Dark"),
    colorsBack,
  );
  results.theme = {
    dark: colorsDark,
    light: colorsLight,
    back: colorsBack,
    screenshots: { dark: shotDesktopDark, light: shotDesktopLight },
  };
  await drainTo(normalEvents, "desktop-theme");

  // -------------------------------------------------------------------------
  // 3. Phone 390x844 light/dark screenshots and overflow
  // -------------------------------------------------------------------------
  await ensureTheme("Light");
  const phoneVp = await setViewport(CONFIG.phoneViewport.width, CONFIG.phoneViewport.height);
  await sleep(250);
  const phoneMetrics = await page.evaluate(() => {
    const header = document.querySelector('[data-testid="lab-header"]');
    const main = document.querySelector('[data-testid="lab-main"]');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    return {
      iw: innerWidth,
      ih: innerHeight,
      sw: document.documentElement.scrollWidth,
      sh: document.documentElement.scrollHeight,
      sidebar: !!document.querySelector('[data-testid="lab-sidebar"]'),
      header: rect(header),
      main: rect(main),
    };
  });
  check(
    "phone 390x844: app layout fits width with no horizontal overflow",
    !!phoneMetrics.header &&
      phoneMetrics.header.right <= CONFIG.phoneViewport.width + 1 &&
      !!phoneMetrics.main &&
      phoneMetrics.main.right <= CONFIG.phoneViewport.width + 1 &&
      phoneMetrics.sw <= phoneMetrics.iw + 1,
    { viewport: phoneVp, metrics: phoneMetrics },
  );
  check("phone: sidebar hidden at narrow width", phoneMetrics.sidebar === false, phoneMetrics);
  const shotPhoneLight = await shot(
    CONFIG.screenshots.phoneLight,
    CONFIG.phoneViewport.width,
    CONFIG.phoneViewport.height,
  );
  await clickEl(btnSel("Toggle theme"), "toggle theme dark on phone");
  await sleep(340);
  const phoneColors = await readColors();
  const shotPhoneDark = await shot(
    CONFIG.screenshots.phoneDark,
    CONFIG.phoneViewport.width,
    CONFIG.phoneViewport.height,
  );
  check("phone dark: theme toggled", phoneColors.theme.includes("Dark"), phoneColors);
  results.phone = {
    viewport: phoneVp,
    metrics: phoneMetrics,
    colorsDark: phoneColors,
    screenshots: { light: shotPhoneLight, dark: shotPhoneDark },
  };
  await drainTo(normalEvents, "phone");
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);

  // -------------------------------------------------------------------------
  // 4. Keyboard Tab order + visible focus indicator
  // -------------------------------------------------------------------------
  await gotoPackaged();
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  const tabOrder = [];
  let focusShot = null;
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press("Tab");
    await sleep(60);
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName,
        role: el.getAttribute("role"),
        aria: el.getAttribute("aria-label"),
        text: (el.textContent || "").trim().slice(0, 32),
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        boxShadow: cs.boxShadow,
        borderColor: cs.borderColor,
      };
    });
    tabOrder.push(info);
    if (i === 6) {
      focusShot = await shot(
        CONFIG.screenshots.focus,
        CONFIG.desktopViewport.width,
        CONFIG.desktopViewport.height,
      );
    }
  }
  const tabLabels = tabOrder.map((entry) => (entry ? entry.aria || entry.text : null));
  const expectedPrefix = ["Toggle scenarios", "Gateway mode", "Direct mode", "Toggle theme", "Debug drawer"];
  const prefixOk = expectedPrefix.every((label, index) => tabLabels[index] === label);
  const scenarioTabs = tabLabels.slice(5).filter((label) => typeof label === "string" && label.startsWith("Scenario:"));
  const ringEntries = tabOrder.filter(
    (entry) =>
      entry &&
      ((entry.boxShadow && entry.boxShadow !== "none") ||
        (entry.outlineStyle && entry.outlineStyle !== "none" && parseFloat(entry.outlineWidth) >= 2)),
  );
  check(
    "keyboard: Tab order follows visible controls",
    prefixOk && scenarioTabs.length >= 1,
    tabLabels,
  );
  check(
    "keyboard: visible focus indicator on focused controls",
    ringEntries.length >= 5,
    { ringCount: ringEntries.length, sample: ringEntries.slice(0, 2) },
  );
  results.keyboard = {
    tabOrder: tabOrder.map((entry) => ({
      tag: entry ? entry.tag : null,
      role: entry ? entry.role : null,
      aria: entry ? entry.aria : null,
      rect: entry ? entry.rect : null,
      boxShadow: entry ? entry.boxShadow : null,
      outlineStyle: entry ? entry.outlineStyle : null,
    })),
    ringCount: ringEntries.length,
    focusShot,
  };
  await drainTo(normalEvents, "keyboard");

  // -------------------------------------------------------------------------
  // 5. Direct mode composer typing, reasoning separation, scenario switching
  // -------------------------------------------------------------------------
  await gotoPackaged();
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await clickEl(btnSel("Direct mode"), "switch to direct mode");
  await clickEl('textarea[aria-label="Prompt"]', "focus prompt composer");
  await page.keyboard.type(CONFIG.expected.composerPrompt);
  const typedPrompt = await page.evaluate(
    () => document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
  );
  check(
    "composer: real keyboard typing enters text",
    typedPrompt.includes(CONFIG.expected.composerPrompt),
    typedPrompt,
  );
  await clickEl(btnSel("Send"), "send composer prompt");
  await page.waitForFunction(
    (expected) => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !document.body.innerText.includes("Streaming…") &&
        !!last &&
        last.innerText.includes(expected)
      );
    },
    CONFIG.expected.composerAnswer,
    { timeout: 12000, polling: 30 },
  );
  const composerState = await page.evaluate((reasoning) => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const answerText = last ? last.innerText : "";
    return {
      answerText,
      bodyHasReasoning: document.body.innerText.includes(reasoning),
      answerHasReasoning: answerText.includes(reasoning),
    };
  }, CONFIG.expected.reasoningMarker);
  check(
    "composer: Direct mode answer renders",
    composerState.answerText.includes(CONFIG.expected.composerAnswer),
    composerState.answerText.slice(0, 160),
  );
  check(
    "reasoning: collapsed and not part of answer",
    composerState.bodyHasReasoning === false && composerState.answerHasReasoning === false,
    composerState,
  );
  await clickEl(btnSel("Reasoning"), "expand reasoning panel");
  await page.waitForFunction(
    (marker) => document.body.innerText.includes(marker),
    CONFIG.expected.reasoningMarker,
    { timeout: 6000, polling: 30 },
  );
  const reasoningExpanded = await page.evaluate((reasoning) => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    return {
      bodyHasReasoning: document.body.innerText.includes(reasoning),
      answerHasReasoning: (last ? last.innerText : "").includes(reasoning),
    };
  }, CONFIG.expected.reasoningMarker);
  check(
    "reasoning: expanded panel stays separate from answer",
    reasoningExpanded.bodyHasReasoning === true && reasoningExpanded.answerHasReasoning === false,
    reasoningExpanded,
  );
  await clickEl(btnSel("Reasoning"), "collapse reasoning panel");
  await sleep(220);
  const reasoningCollapsed = await page.evaluate(
    (reasoning) => document.body.innerText.includes(reasoning),
    CONFIG.expected.reasoningMarker,
  );
  check("reasoning: collapses again", reasoningCollapsed === false, reasoningCollapsed);

  await clickEl(btnSel("Scenario: Two-city weather comparison"), "pick weather scenario");
  await sleep(180);
  const promptWeather = await page.evaluate(
    () => document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
  );
  check(
    "scenario switch: weather scenario loads prompt",
    promptWeather.startsWith("Compare the current weather in Seattle and Portland"),
    promptWeather.slice(0, 100),
  );
  await clickEl(btnSel("Scenario: Last eight 5K paces"), "pick 5K scenario");
  await sleep(180);
  const promptPace = await page.evaluate(
    () => document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
  );
  check(
    "scenario switch: 5K scenario loads prompt",
    promptPace.startsWith("Show my last eight 5K paces"),
    promptPace.slice(0, 100),
  );
  await clickEl(btnSel("Send"), "send 5K scenario");
  await page.waitForFunction(
    (marker) => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !document.body.innerText.includes("Streaming…") &&
        !!last &&
        last.innerText.includes(marker)
      );
    },
    CONFIG.expected.paceAnswer,
    { timeout: 12000, polling: 30 },
  );
  const paceAnswer = await lastAnswerText();
  check(
    "direct scenario: 5K chart answer renders",
    paceAnswer.includes(CONFIG.expected.paceAnswer) && paceAnswer.includes("5K pace"),
    paceAnswer.slice(0, 220),
  );

  await clickEl(btnSel("Scenario: What changed in this draft?"), "pick diff scenario");
  await sleep(180);
  const promptDiff = await page.evaluate(
    () => document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
  );
  check(
    "scenario switch: diff scenario loads prompt",
    promptDiff.startsWith("Show what changed between these two drafts"),
    promptDiff.slice(0, 100),
  );
  await clickEl(btnSel("Send"), "send diff scenario");
  await page.waitForFunction(
    (marker) => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !document.body.innerText.includes("Streaming…") &&
        !!last &&
        last.innerText.includes(marker)
      );
    },
    CONFIG.expected.diffAnswer,
    { timeout: 12000, polling: 30 },
  );
  const diffAnswer = await lastAnswerText();
  check(
    "direct scenario: unified diff answer renders",
    diffAnswer.includes(CONFIG.expected.diffAnswer) && diffAnswer.includes("Thursday"),
    diffAnswer.slice(0, 220),
  );
  results.composer = {
    typedPrompt,
    answerText: composerState.answerText.slice(0, 180),
    reasoningExpanded,
    reasoningCollapsed,
    scenarios: {
      promptWeather: promptWeather.slice(0, 100),
      promptPace: promptPace.slice(0, 100),
      paceAnswer: paceAnswer.slice(0, 220),
      promptDiff: promptDiff.slice(0, 100),
      diffAnswer: diffAnswer.slice(0, 220),
    },
  };
  await drainTo(normalEvents, "composer-scenarios");

  // -------------------------------------------------------------------------
  // 6. Bagel Slider adjusted with real mouse input while streaming (Direct)
  //    The Debug drawer is opened first: on the Web build, the answer's
  //    streaming markdown repaint was only observed while the Debug drawer
  //    subscribed to the same raw text signal (documented in docs/qa/web.md).
  // -------------------------------------------------------------------------
  await gotoPackaged();
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await clickEl(btnSel("Direct mode"), "switch to direct mode");
  await clickEl(btnSel("Debug drawer"), "open debug drawer for streaming");
  await sleep(220);
  await clickEl(btnSel("Scenario: Bagel recipe scaling"), "pick bagel scenario");
  await sleep(180);
  await clickEl(btnSel("Send"), "send bagel scenario");
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !!last &&
        !!last.querySelector('[role="slider"]') &&
        document.body.innerText.includes("Streaming…")
      );
    },
    undefined,
    { timeout: 5000, polling: 5 },
  );
  const sliderBefore = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const slider = last.querySelector('[role="slider"]');
    const track = slider.parentElement;
    const rect = track.getBoundingClientRect();
    return {
      value: slider.getAttribute("aria-valuenow"),
      streaming: document.body.innerText.includes("Streaming…"),
      track: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      answerText: last.innerText.slice(0, 180),
    };
  });
  check(
    "bagel: Slider rendered during streaming",
    sliderBefore.streaming === true && sliderBefore.value === "3" && sliderBefore.track.w > 100,
    sliderBefore,
  );
  const clickStarted = Date.now();
  await page.mouse.click(
    sliderBefore.track.x + sliderBefore.track.w * 0.75,
    sliderBefore.track.y + sliderBefore.track.h / 2,
    { label: "adjust bagel slider while streaming" },
  );
  const clickMs = Date.now() - clickStarted;
  const sliderMid = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const slider = last.querySelector('[role="slider"]');
    return {
      value: slider ? slider.getAttribute("aria-valuenow") : null,
      streaming: document.body.innerText.includes("Streaming…"),
      answerText: last.innerText.slice(0, 220),
    };
  });
  check(
    "bagel: real mouse click changed Slider while still streaming",
    sliderMid.streaming === true && sliderMid.value !== null && sliderMid.value !== "3",
    { clickMs, sliderMid },
  );
  const adjustedValue = sliderMid.value;
  await page.waitForFunction(
    () =>
      !document.body.innerText.includes("Streaming…") &&
      document.body.innerText.includes("Flour needed"),
    undefined,
    { timeout: 12000, polling: 20 },
  );
  const sliderAfter = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const slider = last.querySelector('[role="slider"]');
    return {
      value: slider ? slider.getAttribute("aria-valuenow") : null,
      streaming: document.body.innerText.includes("Streaming…"),
      answerText: last ? last.innerText : "",
      debugOpen: !!document.querySelector('[data-testid="lab-debug"]'),
    };
  });
  const expectedFlour = Math.round(Number(adjustedValue) * 60);
  const expectedWater = Math.round(Number(adjustedValue) * 36);
  check(
    "bagel: Slider value survived later streamed tokens",
    sliderAfter.value === adjustedValue && sliderAfter.value !== "3" && sliderAfter.streaming === false,
    { adjustedValue, afterValue: sliderAfter.value },
  );
  check(
    "bagel: logic inline expressions reflect surviving Slider value",
    sliderAfter.answerText.includes(`Flour needed: ${expectedFlour} g`) &&
      sliderAfter.answerText.includes(`Water: ${expectedWater} g`),
    sliderAfter.answerText.slice(-220),
  );
  results.bagel = {
    clickMs,
    before: { value: sliderBefore.value, streaming: sliderBefore.streaming, track: sliderBefore.track },
    mid: { value: sliderMid.value, streaming: sliderMid.streaming },
    after: {
      value: sliderAfter.value,
      streaming: sliderAfter.streaming,
      debugOpen: sliderAfter.debugOpen,
      answerText: sliderAfter.answerText.slice(0, 400),
    },
    expectedFlour,
    expectedWater,
  };
  await drainTo(normalEvents, "bagel");

  // -------------------------------------------------------------------------
  // 7. Box/Text/Canvas + logic sunset scenario
  // -------------------------------------------------------------------------
  const debugOpenNow = await page.evaluate(() => !!document.querySelector('[data-testid="lab-debug"]'));
  if (debugOpenNow) {
    await clickEl(btnSel("Debug drawer"), "close debug drawer");
    await sleep(220);
  }
  await ensureTheme("Light");
  await clickEl(btnSel("Scenario: Sunset simulator primitives"), "pick sunset scenario");
  await sleep(180);
  await clickEl(btnSel("Send"), "send sunset scenario");
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !document.body.innerText.includes("Streaming…") &&
        !!last &&
        !!last.querySelector("canvas")
      );
    },
    undefined,
    { timeout: 15000, polling: 40 },
  );
  const canvasBefore = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const canvas = last.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const url = canvas.toDataURL();
    let hash = 0;
    for (let i = 0; i < url.length; i += 1) hash = (hash * 31 + url.charCodeAt(i)) >>> 0;
    return {
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
      width: canvas.width,
      height: canvas.height,
      dataUrlLen: url.length,
      dataUrlHash: hash,
      text: last.innerText.slice(0, 220),
    };
  });
  check(
    "canvas: <canvas> in DOM with non-zero rect and pixels",
    canvasBefore.rect.w > 100 &&
      canvasBefore.rect.h > 100 &&
      canvasBefore.width > 0 &&
      canvasBefore.height > 0 &&
      canvasBefore.dataUrlLen > 1000,
    canvasBefore,
  );
  check(
    "canvas: logic initial state renders",
    canvasBefore.text.includes(CONFIG.expected.sunsetInitial),
    canvasBefore.text,
  );
  await clickEl(btnSel("Advance time"), "advance sunset time");
  await page.waitForFunction(
    (marker) => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return !!last && last.innerText.includes(marker);
    },
    CONFIG.expected.sunsetAdvanced,
    { timeout: 6000, polling: 30 },
  );
  const canvasAfter = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const canvas = last.querySelector("canvas");
    const url = canvas.toDataURL();
    let hash = 0;
    for (let i = 0; i < url.length; i += 1) hash = (hash * 31 + url.charCodeAt(i)) >>> 0;
    return {
      dataUrlLen: url.length,
      dataUrlHash: hash,
      text: last.innerText.slice(0, 220),
    };
  });
  check(
    "canvas: logic action advances state and redraws",
    canvasAfter.text.includes(CONFIG.expected.sunsetAdvanced) &&
      canvasAfter.dataUrlHash !== canvasBefore.dataUrlHash,
    canvasAfter.text,
  );
  const canvasShot = await shot(
    CONFIG.screenshots.canvasLogic,
    CONFIG.desktopViewport.width,
    CONFIG.desktopViewport.height,
  );
  results.canvas = {
    before: canvasBefore,
    after: canvasAfter,
    screenshot: canvasShot,
  };
  await drainTo(normalEvents, "canvas");

  // -------------------------------------------------------------------------
  // 8. Failure preset: logic budget rollback + diagnostic + still responsive
  // -------------------------------------------------------------------------
  await clickEl(btnSel("Debug drawer"), "open debug drawer for budget");
  await sleep(220);
  await clickEl(btnSel("Scenario: Failure: logic budget rollback"), "pick logic budget scenario");
  await sleep(180);
  await clickEl(btnSel("Send"), "send logic budget scenario");
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
      const last = rows[rows.length - 1];
      return (
        !document.body.innerText.includes("Streaming…") &&
        !!last &&
        last.innerText.includes("Run loop")
      );
    },
    undefined,
    { timeout: 12000, polling: 40 },
  );
  const loopStarted = Date.now();
  await clickEl(btnSel("Run loop"), "run long loop preset");
  const loopClickMs = Date.now() - loopStarted;
  await sleep(500);
  const evalStarted = Date.now();
  const budgetState = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    const debug = document.querySelector('[data-testid="lab-debug"]');
    return {
      answerText: last ? last.innerText : "",
      debugText: debug ? debug.innerText : "",
      debugOpen: !!debug,
    };
  });
  const evalMs = Date.now() - evalStarted;
  check(
    "budget: click returns quickly and page stays responsive",
    loopClickMs < 2000 && evalMs < 1000,
    { loopClickMs, evalMs },
  );
  check(
    "budget: answer shows rollback (no escaped state write)",
    budgetState.answerText.includes(CONFIG.expected.budgetRollback) &&
      !budgetState.answerText.includes(CONFIG.expected.budgetEscaped),
    budgetState.answerText.slice(0, 220),
  );
  check(
    "budget: E_LOGIC_BUDGET diagnostic rendered",
    budgetState.debugText.includes(CONFIG.expected.budgetDiagnostic) &&
      budgetState.debugText.includes("E_LOGIC_BUDGET=1"),
    budgetState.debugText.slice(-420),
  );
  const budgetShot = await shot(
    CONFIG.screenshots.budgetDebug,
    CONFIG.desktopViewport.width,
    CONFIG.desktopViewport.height,
  );
  await clickEl(btnSel("Scenario: Plain chit-chat"), "switch scenario after budget failure");
  await sleep(220);
  const promptAfterBudget = await page.evaluate(
    () => document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
  );
  check(
    "budget: clicking another scenario still responds",
    promptAfterBudget.startsWith("Let's just chat"),
    promptAfterBudget.slice(0, 100),
  );
  results.budget = {
    loopClickMs,
    evalMs,
    answerText: budgetState.answerText.slice(0, 220),
    diagnosticFound: budgetState.debugText.includes("E_LOGIC_BUDGET=1"),
    promptAfter: promptAfterBudget.slice(0, 100),
    screenshot: budgetShot,
  };
  await drainTo(normalEvents, "budget");

  // -------------------------------------------------------------------------
  // 9. Gateway mode against loopback gateway 127.0.0.1:8798 (.env.local)
  // -------------------------------------------------------------------------
  await gotoPackaged();
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await ensureTheme("Light");
  // Drain boot events first so the gatewayEvents buffer below contains only
  // traffic caused by setting the Gateway URL to 127.0.0.1:8798.
  await drainTo(normalEvents, "gateway-boot");
  const gatewayEvents = [];
  await page.fill('input[aria-label="Gateway URL"]', CONFIG.gatewayUrl, { clearFirst: true });
  let gatewayModelsResponse = null;
  let gatewayModels = "";
  const modelsDeadline = Date.now() + 10000;
  while (Date.now() < modelsDeadline) {
    await drainTo(gatewayEvents, "gateway");
    const netSoFar = collectNetwork(gatewayEvents);
    gatewayModelsResponse =
      netSoFar.responses.find(
        (response) => response.url === `${CONFIG.gatewayUrl}/models` && response.status === 200,
      ) || null;
    gatewayModels = await page.evaluate(
      () => (document.body.innerText.match(/Models: \d+/) || [])[0] || "",
    );
    const hasGatewayStatus = await page.evaluate(() =>
      document.body.innerText.includes("Gateway models"),
    );
    if (gatewayModelsResponse && gatewayModels.length > 0 && hasGatewayStatus) break;
    await sleep(80);
  }
  const modelCount = Number((gatewayModels.match(/\d+/) || ["0"])[0]);
  check(
    "gateway: /models loaded from 127.0.0.1:8798 (HTTP 200 response observed)",
    !!gatewayModelsResponse &&
      gatewayModelsResponse.status === 200 &&
      gatewayModelsResponse.url === `${CONFIG.gatewayUrl}/models` &&
      modelCount > 0,
    {
      gatewayModels,
      response: gatewayModelsResponse
        ? {
            url: gatewayModelsResponse.url,
            status: gatewayModelsResponse.status,
            mimeType: gatewayModelsResponse.mimeType,
          }
        : null,
    },
  );
  await clickEl(btnSel("Gateway mode"), "ensure gateway mode");
  await clickEl('textarea[aria-label="Prompt"]', "focus gateway prompt");
  await page.keyboard.type("Reply with exactly one word: pong");
  await sleep(180);
  await clickEl(btnSel("Send"), "send gateway prompt");
  await page.waitForFunction(
    () =>
      !document.body.innerText.includes("Streaming…") &&
      (document.body.innerText.includes("Done") || document.body.innerText.includes("Error")),
    undefined,
    { timeout: 20000, polling: 100 },
  );
  await sleep(800);
  const gatewayState = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid^="answer-"]')];
    const last = rows[rows.length - 1];
    return {
      bodyTail: document.body.innerText.slice(-800),
      lastAnswerText: last ? last.innerText : "",
      hasError: document.body.innerText.includes("Error"),
      hasDone: document.body.innerText.includes("Done"),
      streaming: document.body.innerText.includes("Streaming…"),
    };
  });
  await drainTo(gatewayEvents, "gateway");
  normalEvents.push(...gatewayEvents);
  const gatewayNet = collectNetwork(gatewayEvents);
  const gatewayAnswerRequests = gatewayNet.urls.filter(
    (url) => url.startsWith(CONFIG.gatewayUrl) && url.includes("/answer"),
  );
  const gatewayModelsRequests = gatewayNet.urls.filter(
    (url) => url === `${CONFIG.gatewayUrl}/models`,
  );
  const gatewayModelsResponses = gatewayNet.responses.filter(
    (response) => response.url === `${CONFIG.gatewayUrl}/models` && response.status === 200,
  );
  check(
    "gateway: browser posted /answer to 127.0.0.1:8798",
    gatewayAnswerRequests.length >= 1,
    {
      answerRequests: gatewayAnswerRequests,
      modelRequests: gatewayModelsRequests.slice(0, 3),
      modelResponses: gatewayModelsResponses.map((response) => ({
        url: response.url,
        status: response.status,
      })),
    },
  );
  check(
    "gateway: UI settled without hanging",
    gatewayState.streaming === false && (gatewayState.hasDone || gatewayState.hasError),
    { hasDone: gatewayState.hasDone, hasError: gatewayState.hasError, bodyTail: gatewayState.bodyTail.slice(-320) },
  );
  results.gateway = {
    gatewayUrl: CONFIG.gatewayUrl,
    gatewayModels,
    modelCount,
    answerRequests: gatewayAnswerRequests,
    modelRequests: gatewayModelsRequests.slice(0, 3),
    modelResponses: gatewayModelsResponses.map((response) => ({
      url: response.url,
      status: response.status,
      mimeType: response.mimeType,
    })),
    outcome: gatewayState.hasError ? "error" : "done",
    lastAnswerText: gatewayState.lastAnswerText.slice(0, 160),
    bodyTail: gatewayState.bodyTail.slice(-420),
    prompt: "Reply with exactly one word: pong",
    note: "Upstream provider auth is supplied by .env.local; a settled Error state is accepted when the provider rejects the account, as long as gateway transport and UI settle.",
  };

  // -------------------------------------------------------------------------
  // 10. CSP exfiltration 4-vector block evidence (CDP Log/Network)
  // -------------------------------------------------------------------------
  await gotoPackaged();
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await sleep(350);
  await drainTo(normalEvents, "pre-evil");
  const perfOrigins = await page.evaluate(() =>
    Array.from(
      new Set(
        performance
          .getEntriesByType("resource")
          .map((entry) => {
            try {
              return new URL(entry.name).origin;
            } catch {
              return null;
            }
          })
          .filter(Boolean),
      ),
    ),
  );
  const evilStart = await page.evaluate(async (host) => {
    const out = {};
    out.img = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () =>
        resolve({ loaded: true, complete: img.complete, naturalWidth: img.naturalWidth });
      img.onerror = () =>
        resolve({ loaded: false, complete: img.complete, naturalWidth: img.naturalWidth });
      img.src = `https://${host}/pixel.png`;
      document.body.appendChild(img);
      setTimeout(
        () =>
          resolve({
            loaded: img.naturalWidth > 0,
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            timedOut: true,
          }),
        1500,
      );
    });
    try {
      await fetch(`https://${host}/x`);
      out.fetch = { rejected: false };
    } catch (error) {
      out.fetch = { rejected: true, error: String(error) };
    }
    const iframe = document.createElement("iframe");
    iframe.id = "evil-iframe";
    iframe.src = `https://${host}/`;
    document.body.appendChild(iframe);
    out.iframe = { appended: true, src: iframe.src };
    const script = document.createElement("script");
    script.textContent = "globalThis.__iuiEvil = 1;";
    document.body.appendChild(script);
    out.inlineScriptAppended = true;
    return out;
  }, CONFIG.evilHost);
  await sleep(1100);
  const evilAfter = await page.evaluate((host) => {
    const img = [...document.images].find((candidate) => candidate.src.includes(host));
    const iframe = document.getElementById("evil-iframe");
    return {
      evilType: typeof globalThis.__iuiEvil,
      img: img ? { complete: img.complete, naturalWidth: img.naturalWidth } : null,
      iframePresent: !!iframe,
      iframeContentDocument: iframe ? (iframe.contentDocument === null ? "null" : "accessible") : "absent",
    };
  }, CONFIG.evilHost);
  const evilEvents = [];
  await drainTo(evilEvents, "evil");
  const evilLogs = summarizeLogs(evilEvents);
  const evilNet = collectNetwork(evilEvents);
  const findSecurity = (pattern) =>
    evilLogs.security.find((entry) => pattern.test(entry.text || "")) || null;
  const imgViolation = findSecurity(/Loading the image.*evil-csp-block\.example\.com.*img-src/);
  const connectViolation = findSecurity(/Connecting to.*evil-csp-block\.example\.com.*connect-src/);
  const frameViolation = findSecurity(/Framing.*evil-csp-block\.example\.com.*frame-src/);
  const inlineViolation = findSecurity(/Executing inline script.*script-src/);
  const fetchConsoleError = evilLogs.consoleErrors.find((entry) =>
    /Fetch API cannot load.*evil-csp-block\.example\.com/.test(entry.text || ""),
  );
  const imgBlocked = evilNet.failures.find(
    (failure) => failure.type === "Image" && (failure.blockedReason === "csp" || failure.errorText === "net::ERR_BLOCKED_BY_CSP"),
  );
  const frameBlocked = evilNet.failures.find(
    (failure) => failure.type === "Document" && (failure.blockedReason === "csp" || /ERR_BLOCKED_BY_CSP/.test(failure.errorText || "")),
  );
  check(
    "CSP (a) image: blocked, naturalWidth 0",
    evilStart.img.loaded === false && evilAfter.img && evilAfter.img.naturalWidth === 0 && !!imgViolation,
    { img: evilAfter.img, violation: imgViolation ? imgViolation.text.slice(0, 220) : null, failure: imgBlocked || null },
  );
  check(
    "CSP (b) fetch: rejected and logged",
    evilStart.fetch.rejected === true &&
      (!!connectViolation || !!fetchConsoleError),
    { fetch: evilStart.fetch, violation: connectViolation ? connectViolation.text.slice(0, 220) : null, console: fetchConsoleError || null },
  );
  check(
    "CSP (c) iframe: blocked by frame-src 'none'",
    evilStart.iframe.appended === true &&
      evilAfter.iframePresent === true &&
      !!frameViolation &&
      !!frameBlocked,
    { violation: frameViolation ? frameViolation.text.slice(0, 220) : null, failure: frameBlocked || null },
  );
  check(
    "CSP (d) inline script: blocked, global stays undefined",
    evilStart.inlineScriptAppended === true &&
      evilAfter.evilType === "undefined" &&
      !!inlineViolation,
    { evilType: evilAfter.evilType, violation: inlineViolation ? inlineViolation.text.slice(0, 220) : null },
  );
  results.cspBlocking = {
    vectors: {
      image: {
        result: evilAfter.img,
        violation: imgViolation ? imgViolation.text : null,
        networkFailure: imgBlocked || null,
      },
      fetch: {
        result: evilStart.fetch,
        violation: connectViolation ? connectViolation.text : null,
        consoleError: fetchConsoleError ? fetchConsoleError.text : null,
      },
      iframe: {
        result: { present: evilAfter.iframePresent, contentDocument: evilAfter.iframeContentDocument },
        violation: frameViolation ? frameViolation.text : null,
        networkFailure: frameBlocked || null,
      },
      inlineScript: {
        evilType: evilAfter.evilType,
        violation: inlineViolation ? inlineViolation.text : null,
      },
    },
    allSecurityMessages: evilLogs.security.map((entry) => entry.text),
    blockedNetworkFailures: evilNet.failures.filter(
      (failure) => failure.blockedReason === "csp" || /ERR_BLOCKED_BY_CSP/.test(failure.errorText || ""),
    ),
  };

  // Normal-flow event assertions (boot, theme, keyboard, scenarios, gateway)
  const normalLogs = summarizeLogs(normalEvents);
  const normalNet = collectNetwork(normalEvents);
  const allowedOrigins = new Set(CONFIG.allowedOrigins);
  const unexpectedOrigins = normalNet.origins.filter((origin) => !allowedOrigins.has(origin));
  check(
    "packaged flows: 0 CSP violations outside deliberate probe",
    normalLogs.security.length === 0,
    normalLogs.security.slice(0, 5),
  );
  check(
    "packaged flows: 0 unhandled console errors/exceptions",
    normalLogs.consoleErrors.length === 0 && normalLogs.exceptions.length === 0,
    {
      consoleErrors: normalLogs.consoleErrors.slice(0, 5),
      exceptions: normalLogs.exceptions.slice(0, 5),
    },
  );
  check(
    "network: packaged flows only contacted declared origins",
    unexpectedOrigins.length === 0,
    {
      observedOrigins: normalNet.origins,
      allowedOrigins: CONFIG.allowedOrigins,
      unexpectedOrigins,
    },
  );
  results.network = {
    packagedObservedOrigins: normalNet.origins,
    performanceResourceOrigins: perfOrigins,
    allowedOrigins: CONFIG.allowedOrigins,
    unexpectedOrigins,
    normalSecurityViolations: normalLogs.security,
    normalConsoleErrors: normalLogs.consoleErrors,
    normalExceptions: normalLogs.exceptions,
    evilProbeOrigins: evilNet.origins,
  };

  // -------------------------------------------------------------------------
  // 11. Dev server boot (`nsh run --target web --port 8811`)
  // -------------------------------------------------------------------------
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await page.goto(CONFIG.devUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("Intelligent UI Lab") &&
      document.body.innerText.includes("Protocol iui/1") &&
      document.body.innerText.includes("Scenarios"),
    undefined,
    { timeout: 30000, polling: 100 },
  );
  await sleep(500);
  // Make the dev capture visually distinct from the packaged desktop shots:
  // switch to light theme, Direct mode, and select the bagel scenario.
  await ensureTheme("Light");
  await clickEl(btnSel("Direct mode"), "dev direct mode");
  await clickEl(btnSel("Scenario: Bagel recipe scaling"), "dev bagel scenario");
  await sleep(260);
  const devState = await page.evaluate(() => ({
    title: document.title,
    text: document.body.innerText.slice(0, 260),
    prompt: document.querySelector('textarea[aria-label="Prompt"]')?.value || "",
    theme: document.querySelector('[role="button"][aria-label="Toggle theme"]')?.textContent?.trim() || "",
    iw: innerWidth,
    sw: document.documentElement.scrollWidth,
    scripts: [...document.scripts].map((s) => ({
      type: s.type,
      src: s.src,
      inlineBytes: s.textContent.length,
    })),
  }));
  const devShot = await shot(
    CONFIG.screenshots.devServer,
    CONFIG.desktopViewport.width,
    CONFIG.desktopViewport.height,
  );
  const devEvents = [];
  await drainTo(devEvents, "dev");
  const devLogs = summarizeLogs(devEvents);
  check(
    "dev server: app boots in Ego Lite",
    (devState.title === CONFIG.appName || devState.title === "nsh dev") &&
      devState.text.includes("Intelligent UI Lab") &&
      devState.text.includes("Protocol iui/1"),
    { title: devState.title, text: devState.text.slice(0, 160) },
  );
  check(
    "dev server: scenario click updates Prompt (interactive)",
    devState.prompt.startsWith("Scale a bagel recipe") && devState.theme.includes("Light"),
    { prompt: devState.prompt.slice(0, 100), theme: devState.theme },
  );
  check(
    "dev server: no unhandled console errors/CSP violations",
    devLogs.consoleErrors.length === 0 &&
      devLogs.security.length === 0 &&
      devLogs.exceptions.length === 0,
    {
      consoleErrors: devLogs.consoleErrors.slice(0, 5),
      security: devLogs.security.slice(0, 5),
      exceptions: devLogs.exceptions.slice(0, 5),
    },
  );
  results.devServer = {
    title: devState.title,
    text: devState.text,
    prompt: devState.prompt.slice(0, 160),
    theme: devState.theme,
    inlineScripts: devState.scripts.filter((s) => s.inlineBytes > 0),
    screenshot: devShot,
    consoleErrors: devLogs.consoleErrors,
    securityViolations: devLogs.security,
    exceptions: devLogs.exceptions,
  };
} catch (error) {
  check("script completed without throwing", false, String(error && error.stack ? error.stack : error));
} finally {
  try {
    await task.finish({ keep: [] });
  } catch (error) {
    check("task.finish completed", false, String(error));
  }
}

results.checks = checks;
results.failures = checks.filter((entry) => !entry.pass);
results.ok = results.failures.length === 0;
console.log(`__WEB_SMOKE_RESULT__${JSON.stringify(results)}`);
