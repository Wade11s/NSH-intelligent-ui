#!/usr/bin/env bun
/**
 * IU-052: TSX artifact escape hatch smoke test (Ego Lite real browser).
 *
 * Zero npm dependencies. Run from the repository root:
 *   bun scripts/artifact-smoke.mjs
 *
 * Flow:
 *  1. `nsh package examples/tsx-artifact/App.tsx --target web` (outer host TSX compiled once)
 *  2. Serve the packaged host on 127.0.0.1:8791 with strict CSP allowing the
 *     artifact origin for frame-src/connect-src.
 *  3. Start `bun server/artifact-server.ts` on 127.0.0.1:8792 (cookie-less origin).
 *  4. Ego Lite opens the host, clicks Compile & Run (POST /api/artifacts ->
 *     bundle.js + packaged Web site), waits for iframe ready, then clicks
 *     Stream updates (5 postMessage data signals, no iframe reload).
 *  5. Assert cross-origin SOP (`contentDocument === null`), loadId unchanged,
 *     5 acks, strict CSP, no Set-Cookie, 0 CSP violations, screenshots.
 *  6. Clean up every child process and exit non-zero on failure.
 */

import { spawn, spawnSync } from "node:child_process";
import { createReadStream, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeInlineScriptHashes,
  resolvePackagedSiteDir,
} from "./web-smoke-server.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT_DIR, "..");
const HOST_DIR = join(ROOT, "examples", "tsx-artifact");
const ARTIFACTS_DIR = join(ROOT, "lab-artifacts", "tsx-artifact");
const RESULTS_PATH = join(ROOT, "lab-artifacts", "tsx-artifact-results.json");
const HOST_PACKAGE_OUT = join(ARTIFACTS_DIR, "host-package");
const ARTIFACT_DATA_DIR = join(ARTIFACTS_DIR, "artifacts");
const STAGE_SCREENSHOTS_DIR = join(ARTIFACTS_DIR, "screens");
const SCREENSHOTS_DIR = join(ROOT, "docs", "qa", "screens");

const HOST_PORT = 8791;
const ARTIFACT_PORT = 8792;
const HOST_ORIGIN = `http://127.0.0.1:${HOST_PORT}`;
const ARTIFACT_ORIGIN = `http://127.0.0.1:${ARTIFACT_PORT}`;
const HOST_APP_NAME = "TSX Artifact Host";
const EGO_BIN = process.env.EGO_BROWSER_BIN || "ego-browser";
const TASK_SPACE = `iui-tsx-artifact-smoke-${process.pid}`;
const SCREENSHOTS = Object.freeze({
  before: "artifact-desktop-before.png",
  after: "artifact-desktop-after.png",
  light: "artifact-desktop-light.png",
});
const DESKTOP_VIEWPORT = Object.freeze({ width: 1280, height: 860 });

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
});

const metaChecks = [];
const children = [];
let hostServer = null;
let egoRun = null;
let packageDurationMs = 0;
let packageStdout = "";
let hostMeta = null;

function metaCheck(name, pass, detail) {
  metaChecks.push({ name, pass: !!pass, detail });
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function buildHostCsp(inlineHashes) {
  const scriptSrc = ["'self'", "'wasm-unsafe-eval'", ...inlineHashes].join(" ");
  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${ARTIFACT_ORIGIN}`,
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    `frame-src ${ARTIFACT_ORIGIN}`,
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}

function safePathFor(root, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const normalized = normalize(decoded);
  if (normalized.includes("..")) return null;
  const relative = normalized.replace(/^[/\\]+/, "");
  const absolute = resolve(root, relative);
  const rootResolved = resolve(root);
  if (absolute !== rootResolved && !absolute.startsWith(rootResolved + sep)) return null;
  return absolute;
}

async function startHostServer(root) {
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) throw new Error(`Host index.html not found at ${indexPath}`);
  const html = readFileSync(indexPath, "utf8");
  const { hashes: inlineHashes } = computeInlineScriptHashes(html);
  const csp = buildHostCsp(inlineHashes);
  const baseHeaders = {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  };
  const textHeaders = {
    ...baseHeaders,
    "Content-Type": "text/plain; charset=utf-8",
  };
  const server = createServer((req, res) => {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { ...textHeaders, Allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", HOST_ORIGIN).pathname;
    } catch {
      res.writeHead(400, textHeaders);
      res.end("Bad Request");
      return;
    }
    if (pathname === "/favicon.ico") {
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    const filePath = safePathFor(root, pathname);
    if (filePath === null) {
      res.writeHead(400, textHeaders);
      res.end("Bad Request");
      return;
    }
    let stat;
    try {
      stat = statSync(filePath);
      if (!stat.isFile()) throw new Error("not a file");
    } catch {
      res.writeHead(404, textHeaders);
      res.end("Not Found");
      return;
    }
    const type = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
    const headers = {
      ...baseHeaders,
      "Content-Type": type,
      "Content-Length": String(stat.size),
    };
    res.writeHead(200, headers);
    if (method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      try {
        res.destroy();
      } catch {
        // ignore
      }
    });
    stream.pipe(res);
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(HOST_PORT, "127.0.0.1", () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });
  return {
    url: `${HOST_ORIGIN}/`,
    port: HOST_PORT,
    csp,
    inlineHashes,
    async close() {
      await new Promise((resolvePromise) => {
        server.close(() => resolvePromise());
        try {
          server.closeAllConnections?.();
        } catch {
          // ignore
        }
      });
    },
  };
}

function spawnManaged(name, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = { name, stdout: "", stderr: "" };
  child.stdout?.on("data", (chunk) => {
    output.stdout += chunk.toString();
    if (output.stdout.length > 100_000) output.stdout = output.stdout.slice(-50_000);
  });
  child.stderr?.on("data", (chunk) => {
    output.stderr += chunk.toString();
    if (output.stderr.length > 100_000) output.stderr = output.stderr.slice(-50_000);
  });
  child.__output = output;
  children.push(child);
  return child;
}

function signalProcessGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    return !!(error && error.code === "EPERM");
  }
}

function processGroupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return !!(error && error.code === "EPERM");
  }
}

async function stopManaged(child) {
  if (!child || typeof child.pid !== "number") return;
  const pid = child.pid;
  signalProcessGroup(pid, "SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const leaderAlive = child.exitCode === null && child.signalCode === null;
    const groupAlive = processGroupAlive(pid);
    if (!groupAlive && !leaderAlive) break;
    await sleep(80);
  }
  if (processGroupAlive(pid)) signalProcessGroup(pid, "SIGKILL");
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

async function waitForHttp(url, timeoutMs, accept = (res) => res.ok) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (accept(res)) return res;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError ? lastError.message : "unknown error"}`);
}

function readPngInfo(path) {
  const buf = readFileSync(path);
  const signatureOk =
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  if (!signatureOk) return { signatureOk: false, bytes: buf.length, width: 0, height: 0 };
  return {
    signatureOk: true,
    bytes: buf.length,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function cropPngTo(sourcePath, outPath, width, height) {
  const crop = spawnSync(
    "sips",
    ["-c", String(height), String(width), "--cropOffset", "0", "0", sourcePath, "--out", outPath],
    { encoding: "utf8", timeout: 10_000 },
  );
  return crop.status === 0 && existsSync(outPath);
}

async function runEgoScript(config) {
  const scriptText = `const CONFIG = ${JSON.stringify(config)};\n${EGO_SCRIPT}`;
  const started = Date.now();
  const child = spawn(EGO_BIN, ["nodejs"], {
    cwd: ROOT,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.stdin.write(scriptText);
  child.stdin.end();
  const timeoutMs = 240_000;
  let timedOut = false;
  const exit = await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 1500);
    }, timeoutMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal });
    });
  });
  const durationMs = Date.now() - started;
  let result = null;
  let parseError = null;
  const marker = "__TSX_ARTIFACT_SMOKE_RESULT__";
  for (const stream of [stdout, stderr]) {
    for (const line of stream.split(/\r?\n/)) {
      const index = line.indexOf(marker);
      if (index >= 0) {
        try {
          result = JSON.parse(line.slice(index + marker.length));
        } catch (error) {
          parseError = String(error);
        }
        break;
      }
    }
    if (result || parseError) break;
  }
  return {
    exitCode: exit.code,
    signal: exit.signal,
    timedOut,
    durationMs,
    stdout,
    stderr,
    result,
    parseError,
  };
}

async function cleanupEgoSpaceBestEffort(spaceName) {
  const code = `
const spaces = await listTaskSpaces();
const entry = spaces.find((s) => s.name === ${JSON.stringify(spaceName)});
if (entry && entry.ownership === "agent") {
  const task = await useTaskSpace(${JSON.stringify(spaceName)});
  await task.finish({ keep: [] });
}
`;
  await new Promise((resolveCleanup) => {
    const child = spawn(EGO_BIN, ["nodejs", "-e", code], {
      cwd: ROOT,
      env: process.env,
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolveCleanup();
    }, 15000);
    child.on("exit", () => {
      clearTimeout(timer);
      resolveCleanup();
    });
  });
}

const EGO_SCRIPT = String.raw`
const checks = [];
const results = {};

function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectLogs(events) {
  const security = [];
  const cspViolations = [];
  const consoleErrors = [];
  const exceptions = [];
  for (const event of events) {
    if (event.method === "Log.entryAdded") {
      const entry = event.params && event.params.entry ? event.params.entry : {};
      const text = entry.text || "";
      if (entry.source === "security") {
        security.push({ level: entry.level, text });
        const sandboxNotice = /allow-scripts and allow-same-origin/.test(text);
        if (!sandboxNotice && (entry.level === "error" || /Content Security Policy|Refused to|violates/i.test(text))) {
          cspViolations.push({ level: entry.level, text });
        }
      }
      if (entry.level === "error") consoleErrors.push({ source: entry.source, text });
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
      if (type === "error") consoleErrors.push({ source: "console", text });
    }
  }
  return { security, cspViolations, consoleErrors, exceptions };
}

function collectNetwork(events) {
  const requests = [];
  const responses = [];
  for (const event of events) {
    if (event.method === "Network.requestWillBeSent") {
      const url = (event.params && event.params.request && event.params.request.url) || "";
      requests.push(url);
    } else if (event.method === "Network.responseReceived") {
      const response = (event.params && event.params.response) || {};
      responses.push({
        url: response.url,
        status: response.status,
        mimeType: response.mimeType,
        headers: response.headers || {},
      });
    }
  }
  return { requests, responses };
}

function headerValue(headers, name) {
  if (!headers) return null;
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return null;
}

async function setViewport(width, height) {
  const overrideWidth = Math.ceil((width * 2) / 3);
  const overrideHeight = Math.ceil((height * 2) / 3);
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: overrideWidth,
    height: overrideHeight,
    deviceScaleFactor: 1.5,
    mobile: false,
  });
  await sleep(350);
}

let childProcessModule = null;
async function activateEgoWindow() {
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
  await sleep(250);
  const path = CONFIG.screenshotsDir + "/" + name;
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
  if (!data) throw lastError || new Error("Page.captureScreenshot failed for " + name);
  const fs = await import("node:fs/promises");
  await fs.writeFile(path, Buffer.from(data, "base64"));
  return path;
}

async function clickTestId(testId, label) {
  const selector = '[data-testid="' + testId + '"]';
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
  if (!first) throw new Error("clickTestId: element not found: " + selector);
  if (!first.visible) await sleep(120);
  const rect = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, selector);
  if (!rect) throw new Error("clickTestId: element disappeared: " + selector);
  await page.mouse.click(rect.x, rect.y, { label });
}

function readParentState() {
  return page.evaluate(() => {
    const text = (sel) => {
      const el = document.querySelector(sel);
      return el ? el.innerText : null;
    };
    const iframe = document.querySelector('iframe[data-testid="artifact-frame"]');
    let contentDocument = "no-iframe";
    if (iframe) {
      try {
        contentDocument = iframe.contentDocument;
      } catch (error) {
        contentDocument = "threw:" + String(error && error.name ? error.name : error);
      }
    }
    let contentWindowDocument = "no-iframe";
    if (iframe && iframe.contentWindow) {
      try {
        contentWindowDocument = iframe.contentWindow.document ? "accessible" : "null";
      } catch (error) {
        contentWindowDocument = "blocked:" + String(error && error.name ? error.name : error);
      }
    }
    return {
      origin: location.origin,
      status: text('[data-testid="compile-status"]'),
      bundle: text('[data-testid="bundle-info"]'),
      warnings: text('[data-testid="compile-warnings"]'),
      loadIdText: text('[data-testid="artifact-load-id-parent"]'),
      ackCountText: text('[data-testid="artifact-ack-count"]'),
      streamStatus: text('[data-testid="stream-status"]'),
      ackLog: text('[data-testid="artifact-ack-log"]'),
      iframe: iframe
        ? {
            src: iframe.src,
            sandbox: iframe.getAttribute("sandbox"),
            origin: (() => {
              try {
                return new URL(iframe.src).origin;
              } catch {
                return null;
              }
            })(),
          }
        : null,
      contentDocument,
      contentWindowDocument,
    };
  });
}

const task = await createTaskSpace(CONFIG.taskSpaceName);
const page = task.page("p1");
const events = [];
let scriptError = null;

async function drain(phase) {
  const batch = await page.events();
  if (batch && batch.length > 0) {
    for (const event of batch) event.__phase = phase;
    events.push(...batch);
  }
}

try {
  await page.cdp("egoAutomated.disable");
  await page.cdp("Runtime.enable");
  await page.cdp("Log.enable");
  await page.cdp("Network.enable");
  await setViewport(CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  await page.goto(CONFIG.hostUrl, { waitUntil: "load", timeout: 30000 });
  await page.waitForFunction(
    () =>
      document.title === "TSX Artifact Host" &&
      document.body.innerText.includes("TSX Artifact Host") &&
      document.body.innerText.includes("Compile & Run"),
    undefined,
    { timeout: 25000, polling: 50 },
  );
  await sleep(400);
  await drain("boot");

  const boot = await page.evaluate(() => {
    const text = (sel) => {
      const el = document.querySelector(sel);
      return el ? el.innerText : "";
    };
    const input = document.querySelector('textarea[aria-label="Artifact TSX source"]');
    return {
      title: document.title,
      body: document.body.innerText.slice(0, 1500),
      architecture: text('[data-testid="architecture-note"]'),
      slot: !!document.querySelector('[data-testid="artifact-frame-slot"]'),
      sourceLength: input ? (input.value || "").length : 0,
      sw: document.documentElement.scrollWidth,
      iw: innerWidth,
    };
  });
  check("host boot: title", boot.title === "TSX Artifact Host", boot.title);
  check(
    "host boot: TSX host UI + architecture note",
    boot.body.includes("TSX Artifact Host") &&
      boot.body.includes("Compile & Run") &&
      boot.architecture.includes("compiled once") &&
      boot.architecture.includes("never reloaded"),
    boot.architecture.slice(0, 240),
  );
  check(
    "host boot: sample TSX prefilled and preview slot present",
    boot.slot && boot.sourceLength > 200,
    { slot: boot.slot, sourceLength: boot.sourceLength },
  );
  check(
    "host boot: layout fits 1280 with no horizontal overflow",
    boot.sw <= boot.iw + 1,
    { scrollWidth: boot.sw, innerWidth: boot.iw },
  );

  await clickTestId("compile-button", "compile and run artifact");
  await page.waitForFunction(
    () => {
      const status = document.querySelector('[data-testid="compile-status"]');
      const load = document.querySelector('[data-testid="artifact-load-id-parent"]');
      const frame = document.querySelector('iframe[data-testid="artifact-frame"]');
      return (
        !!status &&
        status.innerText.includes("Status: Ready") &&
        !!load &&
        load.innerText.includes("load-") &&
        !!frame
      );
    },
    undefined,
    { timeout: 30000, polling: 100 },
  );
  await sleep(500);
  await drain("compiled");

  const before = await readParentState();
  const snapBefore = await page.snapshot();
  const loadIdBeforeMatch = (before.loadIdText || "").match(/load-[a-z0-9]+/);
  const loadIdBefore = loadIdBeforeMatch ? loadIdBeforeMatch[0] : "";

  check(
    "compile: POST /api/artifacts produced bundle.js bytes and warnings",
    !!before.status &&
      before.status.includes("Status: Ready") &&
      !!before.bundle &&
      before.bundle.includes("bundle.js:") &&
      before.bundle.includes("bytes") &&
      !!before.warnings &&
      before.warnings.includes("Warnings: none"),
    { status: before.status, bundle: before.bundle, warnings: before.warnings },
  );
  check(
    "compile: iframe uses cross-origin artifact URL + sandbox attributes",
    !!before.iframe &&
      before.iframe.sandbox === "allow-scripts allow-same-origin" &&
      typeof before.iframe.src === "string" &&
      before.iframe.src.startsWith(CONFIG.artifactOrigin + "/artifact/") &&
      before.iframe.origin === CONFIG.artifactOrigin &&
      before.origin !== before.iframe.origin,
    before.iframe,
  );
  check(
    "isolation: cross-origin SOP makes iframe contentDocument null",
    before.contentDocument === null &&
      typeof before.contentWindowDocument === "string" &&
      before.contentWindowDocument.startsWith("blocked:"),
    { contentDocument: before.contentDocument, contentWindowDocument: before.contentWindowDocument },
  );
  check(
    "bridge: iframe ready message arrived with loadId and no reload",
    loadIdBefore.length > 0 &&
      (before.loadIdText || "").includes("ready events: 1") &&
      (before.loadIdText || "").includes("reloads: none"),
    before.loadIdText,
  );
  check(
    "artifact rendered before updates: loadId and Updates 0 visible",
    typeof snapBefore === "string" &&
      snapBefore.includes("TSX Artifact") &&
      snapBefore.includes("Load ID: " + loadIdBefore) &&
      snapBefore.includes("Updates: 0"),
    snapBefore.slice(0, 700),
  );

  const shotBefore = await shot(CONFIG.screenshots.before, CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);

  await clickTestId("stream-button", "stream five updates");
  await page.waitForFunction(
    () => {
      const ack = document.querySelector('[data-testid="artifact-ack-count"]');
      const status = document.querySelector('[data-testid="stream-status"]');
      return (
        !!ack &&
        ack.innerText.includes("Updates acknowledged: 5") &&
        !!status &&
        status.innerText.includes("Sent 5 updates")
      );
    },
    undefined,
    { timeout: 15000, polling: 50 },
  );
  await sleep(450);
  await drain("streamed");

  const after = await readParentState();
  const snapAfter = await page.snapshot();
  const loadIdAfterMatch = (after.loadIdText || "").match(/load-[a-z0-9]+/);
  const loadIdAfter = loadIdAfterMatch ? loadIdAfterMatch[0] : "";
  const shotAfter = await shot(CONFIG.screenshots.after, CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);

  const darkBg = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="host-root"]');
    return root ? getComputedStyle(root).backgroundColor : null;
  });
  await page.cdp("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await sleep(500);
  const lightBg = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="host-root"]');
    return root ? getComputedStyle(root).backgroundColor : null;
  });
  const snapLight = await page.snapshot();
  const shotLight = await shot(CONFIG.screenshots.light, CONFIG.desktopViewport.width, CONFIG.desktopViewport.height);
  check(
    "theme: prefers-color-scheme light updates host surfaces without reload",
    typeof darkBg === "string" &&
      typeof lightBg === "string" &&
      darkBg !== lightBg &&
      typeof snapLight === "string" &&
      snapLight.includes("Load ID: " + loadIdBefore) &&
      snapLight.includes("Updates: 5") &&
      snapLight.includes("Preview: chunk 5"),
    { darkBg, lightBg, snapshot: snapLight.slice(0, 500) },
  );

  check(
    "stream: 5 updates acknowledged with expected count/chars/preview",
    !!after.ackCountText &&
      after.ackCountText.includes("Updates acknowledged: 5") &&
      after.ackCountText.includes("last count: 5") &&
      after.ackCountText.includes("chars: 35") &&
      !!after.ackLog &&
      after.ackLog.includes("chunk 5") &&
      !!after.streamStatus &&
      after.streamStatus.includes("loadId unchanged"),
    { ackCount: after.ackCountText, ackLog: after.ackLog, streamStatus: after.streamStatus },
  );
  check(
    "no reload: loadId identical before/after and ready event count stays 1",
    loadIdBefore.length > 0 &&
      loadIdAfter === loadIdBefore &&
      (after.loadIdText || "").includes("ready events: 1") &&
      (after.loadIdText || "").includes("reloads: none"),
    { before: loadIdBefore, after: loadIdAfter, text: after.loadIdText },
  );
  check(
    "artifact UI updated without reload: same loadId, Updates 5, Preview chunk 5",
    typeof snapAfter === "string" &&
      snapAfter.includes("Load ID: " + loadIdBefore) &&
      snapAfter.includes("Updates: 5") &&
      snapAfter.includes("Preview: chunk 5") &&
      snapAfter.includes("Chars: 35"),
    snapAfter.slice(0, 900),
  );

  const logs = collectLogs(events);
  const network = collectNetwork(events);
  const artifactDocUrl = CONFIG.artifactOrigin + "/artifact/" + (before.iframe ? before.iframe.src.split("/artifact/")[1] : "");
  const artifactDocRequests = network.requests.filter((url) => url === artifactDocUrl);
  const artifactResponses = network.responses.filter((response) => (response.url || "").startsWith(CONFIG.artifactOrigin + "/"));
  const artifactDocResponse = network.responses.find((response) => response.url === artifactDocUrl);
  const artifactCsp = artifactDocResponse ? headerValue(artifactDocResponse.headers, "content-security-policy") : null;
  const artifactSetCookie = artifactResponses.filter((response) => headerValue(response.headers, "set-cookie") !== null);
  const wasmResponse = artifactResponses.find((response) => (response.url || "").endsWith(".wasm"));

  check(
    "network: artifact document loaded exactly once (no iframe reload)",
    artifactDocRequests.length === 1,
    { artifactDocUrl, count: artifactDocRequests.length, requests: network.requests.filter((u) => u.includes("/artifact/")) },
  );
  check(
    "CSP: artifact document carries strict script hashes and frame-ancestors *",
    typeof artifactCsp === "string" &&
      artifactCsp.includes("default-src 'none'") &&
      artifactCsp.includes("script-src 'self' 'wasm-unsafe-eval'") &&
      artifactCsp.includes("'sha256-") &&
      artifactCsp.includes("frame-ancestors *") &&
      artifactCsp.includes("frame-src 'none'") &&
      artifactCsp.includes("connect-src 'self'"),
    artifactCsp ? artifactCsp.slice(0, 400) : null,
  );
  check(
    "cookies: artifact responses never set Set-Cookie",
    artifactResponses.length > 0 && artifactSetCookie.length === 0,
    { responses: artifactResponses.length, setCookie: artifactSetCookie.map((r) => r.url) },
  );
  check(
    "artifact runtime: wasm loaded with application/wasm",
    !!wasmResponse && wasmResponse.status === 200 && wasmResponse.mimeType === "application/wasm",
    wasmResponse ? { url: wasmResponse.url, status: wasmResponse.status, mimeType: wasmResponse.mimeType } : null,
  );
  check(
    "security: 0 CSP violations, 0 console errors, 0 exceptions",
    logs.cspViolations.length === 0 &&
      logs.consoleErrors.length === 0 &&
      logs.exceptions.length === 0,
    {
      cspViolations: logs.cspViolations,
      consoleErrors: logs.consoleErrors,
      exceptions: logs.exceptions,
      securityWarnings: logs.security.filter((entry) => entry.level === "warning"),
    },
  );

  results.boot = boot;
  results.compile = { before, loadIdBefore };
  results.stream = { after, loadIdAfter, ackCount: after.ackCountText, ackLog: after.ackLog };
  results.isolation = {
    contentDocument: after.contentDocument,
    contentWindowDocument: after.contentWindowDocument,
    parentOrigin: before.origin,
    artifactOrigin: before.iframe ? before.iframe.origin : null,
  };
  results.network = {
    artifactDocUrl,
    artifactDocRequests: artifactDocRequests.length,
    artifactResponses: artifactResponses.length,
    artifactCsp,
    wasm: wasmResponse ? { status: wasmResponse.status, mimeType: wasmResponse.mimeType } : null,
    setCookieResponses: artifactSetCookie.length,
  };
  results.security = logs;
  results.snapshots = {
    before: snapBefore.slice(0, 1200),
    after: snapAfter.slice(0, 1400),
  };
  results.screenshots = { before: shotBefore, after: shotAfter, light: shotLight };
} catch (error) {
  scriptError = String(error && error.stack ? error.stack : error);
  check("ego script completed", false, scriptError);
} finally {
  try {
    await task.finish({ keep: [] });
  } catch {
    // best effort
  }
}

const result = {
  ok: checks.length > 0 && checks.every((entry) => entry.pass) && scriptError === null,
  checks,
  results,
  error: scriptError,
};
console.log("__TSX_ARTIFACT_SMOKE_RESULT__" + JSON.stringify(result));
`;

let artifactChild = null;
let artifactHealth = null;
let screenshotInfo = {};
let screenshotsPublished = false;

try {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  rmSync(STAGE_SCREENSHOTS_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_SCREENSHOTS_DIR, { recursive: true });
  rmSync(ARTIFACT_DATA_DIR, { recursive: true, force: true });
  mkdirSync(ARTIFACT_DATA_DIR, { recursive: true });

  // 1. Package the outer host TSX once for Web.
  log("==> packaging outer host (examples/tsx-artifact/App.tsx) for web");
  rmSync(HOST_PACKAGE_OUT, { recursive: true, force: true });
  const packageStart = Date.now();
  const pkg = spawnSync(
    "nsh",
    ["package", "App.tsx", "--target", "web", "--out", HOST_PACKAGE_OUT],
    { cwd: HOST_DIR, encoding: "utf8", timeout: 240_000 },
  );
  packageDurationMs = Date.now() - packageStart;
  packageStdout = `${pkg.stdout || ""}${pkg.stderr || ""}`;
  if (pkg.status !== 0) {
    throw new Error(`nsh package failed (status ${pkg.status}):\n${packageStdout.slice(-2000)}`);
  }
  const hostSiteDir = resolvePackagedSiteDir(HOST_PACKAGE_OUT, HOST_APP_NAME);
  if (!existsSync(join(hostSiteDir, "index.html"))) {
    throw new Error(`Packaged host index.html not found under ${HOST_PACKAGE_OUT}`);
  }
  log(`    packaged in ${packageDurationMs}ms -> ${hostSiteDir}`);

  // 2. Serve the packaged host on 127.0.0.1:8791 with strict CSP.
  hostServer = await startHostServer(hostSiteDir);
  hostMeta = {
    root: hostSiteDir,
    url: hostServer.url,
    port: hostServer.port,
    csp: hostServer.csp,
    inlineHashes: hostServer.inlineHashes,
  };
  metaCheck(
    "host CSP: computed inline script hashes",
    hostServer.inlineHashes.length >= 1 &&
      hostServer.inlineHashes.every((hash) => hash.startsWith("'sha256-")),
    { hashes: hostServer.inlineHashes.length },
  );
  metaCheck(
    "host CSP: allows artifact origin for frame-src/connect-src only",
    hostServer.csp.includes(`frame-src ${ARTIFACT_ORIGIN}`) &&
      hostServer.csp.includes(`connect-src 'self' ${ARTIFACT_ORIGIN}`) &&
      hostServer.csp.includes("frame-ancestors 'none'"),
    hostServer.csp,
  );
  const hostRes = await fetch(hostServer.url);
  metaCheck(
    "host server: serves index.html with strict CSP header",
    hostRes.status === 200 &&
      (hostRes.headers.get("content-type") || "").includes("text/html") &&
      (hostRes.headers.get("content-security-policy") || "").includes("script-src 'self' 'wasm-unsafe-eval'") &&
      hostRes.headers.get("set-cookie") === null,
    {
      status: hostRes.status,
      contentType: hostRes.headers.get("content-type"),
      csp: hostRes.headers.get("content-security-policy"),
    },
  );
  await hostRes.arrayBuffer();

  // 3. Start the artifact server on a different port (cookie-less origin).
  log(`==> starting artifact server on ${ARTIFACT_ORIGIN}`);
  artifactChild = spawnManaged(
    "artifact-server",
    "bun",
    [
      "server/artifact-server.ts",
      "--port",
      String(ARTIFACT_PORT),
      "--host",
      "127.0.0.1",
      "--artifact-dir",
      ARTIFACT_DATA_DIR,
      "--parent-origin",
      HOST_ORIGIN,
    ],
    { cwd: ROOT },
  );
  const healthRes = await waitForHttp(`${ARTIFACT_ORIGIN}/health`, 20_000);
  artifactHealth = await healthRes.json();
  metaCheck(
    "artifact server: health ok on loopback port 8792",
    artifactHealth && artifactHealth.ok === true && healthRes.headers.get("set-cookie") === null,
    artifactHealth,
  );

  // 4. Run the Ego Lite real-browser flow.
  log("==> running Ego Lite browser flow");
  egoRun = await runEgoScript({
    taskSpaceName: TASK_SPACE,
    hostUrl: hostServer.url,
    artifactOrigin: ARTIFACT_ORIGIN,
    artifactServer: ARTIFACT_ORIGIN,
    desktopViewport: DESKTOP_VIEWPORT,
    screenshotsDir: STAGE_SCREENSHOTS_DIR,
    screenshots: SCREENSHOTS,
  });
  if (!egoRun.result) {
    throw new Error(
      `Ego script produced no result (exit ${egoRun.exitCode}, timedOut=${egoRun.timedOut}): ${egoRun.stderr.slice(-1200)}`,
    );
  }

  // 5. Verify staged screenshots and publish curated copies.
  const allChecks = [...metaChecks, ...(egoRun.result.checks || [])];
  const failures = allChecks.filter((entry) => !entry.pass);
  const ok = failures.length === 0 && egoRun.result.ok === true;
  if (ok) {
    for (const [key, filename] of Object.entries(SCREENSHOTS)) {
      const staged = join(STAGE_SCREENSHOTS_DIR, filename);
      const croppedPath = join(STAGE_SCREENSHOTS_DIR, `${filename}.crop.png`);
      let finalStage = staged;
      let cropped = false;
      if (existsSync(staged)) {
        const rawInfo = readPngInfo(staged);
        if (
          rawInfo.signatureOk &&
          rawInfo.width >= DESKTOP_VIEWPORT.width &&
          rawInfo.height >= DESKTOP_VIEWPORT.height &&
          cropPngTo(staged, croppedPath, DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height)
        ) {
          finalStage = croppedPath;
          cropped = true;
        }
      }
      const info = existsSync(finalStage) ? readPngInfo(finalStage) : { signatureOk: false, bytes: 0 };
      screenshotInfo[key] = {
        file: filename,
        staged,
        cropped,
        published: join(SCREENSHOTS_DIR, filename),
        ...info,
      };
      if (!info.signatureOk) {
        failures.push({ name: `screenshot ${filename} valid PNG`, pass: false, detail: info });
      }
      if (info.bytes <= 0 || info.bytes >= 250 * 1024) {
        failures.push({
          name: `screenshot ${filename} under 250KB`,
          pass: false,
          detail: { bytes: info.bytes },
        });
      }
    }
    if (failures.length === 0) {
      for (const [key, filename] of Object.entries(SCREENSHOTS)) {
        const info = screenshotInfo[key];
        const source = info.cropped
          ? join(STAGE_SCREENSHOTS_DIR, `${filename}.crop.png`)
          : join(STAGE_SCREENSHOTS_DIR, filename);
        copyFileSync(source, join(SCREENSHOTS_DIR, filename));
        info.published = join(SCREENSHOTS_DIR, filename);
      }
      screenshotsPublished = true;
    }
  }

  const finalOk = failures.length === 0 && egoRun.result.ok === true;
  const durationMs = Date.now() - packageStart;
  const summary = {
    ok: finalOk,
    generatedAt: new Date().toISOString(),
    durationMs,
    mode: "normal-mode Ego Lite browser (packaged host CSP server + artifact server)",
    host: hostMeta,
    artifactServer: {
      url: ARTIFACT_ORIGIN,
      health: artifactHealth,
      port: ARTIFACT_PORT,
    },
    package: {
      outDir: HOST_PACKAGE_OUT,
      durationMs: packageDurationMs,
      stdoutTail: packageStdout.slice(-1200),
    },
    screenshots: {
      published: screenshotsPublished,
      dir: SCREENSHOTS_DIR,
      stageDir: STAGE_SCREENSHOTS_DIR,
      files: screenshotInfo,
    },
    ego: {
      exitCode: egoRun.exitCode,
      signal: egoRun.signal,
      timedOut: egoRun.timedOut,
      durationMs: egoRun.durationMs,
      stderrTail: egoRun.stderr.slice(-800),
      result: egoRun.result,
    },
    checks: allChecks,
    failures,
  };
  mkdirSync(dirname(RESULTS_PATH), { recursive: true });
  writeFileSync(RESULTS_PATH, `${JSON.stringify(summary, null, 2)}\n`);

  log("");
  log(
    `artifact-smoke: ${finalOk ? "PASS" : "FAIL"} (${allChecks.length} checks, ${failures.length} failures) in ${durationMs}ms`,
  );
  const res = egoRun.result.results || {};
  if (res.compile) {
    log(`  compile: status=${JSON.stringify(res.compile.before.status)} bundle=${JSON.stringify(res.compile.before.bundle)}`);
    log(`  loadId before=${res.compile.loadIdBefore} after=${res.stream ? res.stream.loadIdAfter : "(n/a)"}`);
  }
  if (res.isolation) {
    log(
      `  isolation: parent=${res.isolation.parentOrigin} artifact=${res.isolation.artifactOrigin} contentDocument=${JSON.stringify(res.isolation.contentDocument)} contentWindowDocument=${JSON.stringify(res.isolation.contentWindowDocument)}`,
    );
  }
  if (res.network) {
    log(
      `  network: artifactDocRequests=${res.network.artifactDocRequests} artifactResponses=${res.network.artifactResponses} setCookieResponses=${res.network.setCookieResponses} wasm=${JSON.stringify(res.network.wasm)}`,
    );
    log(`  artifact CSP: ${res.network.artifactCsp}`);
  }
  if (res.stream) {
    log(`  stream: ${res.stream.ackCount}`);
    log(`  ack log: ${res.stream.ackLog}`);
  }
  for (const [key, info] of Object.entries(screenshotInfo)) {
    log(`  screenshot ${key}: ${info.file} ${info.width}x${info.height} ${info.bytes} bytes`);
  }
  for (const failure of failures) {
    log(`  FAIL: ${failure.name} :: ${JSON.stringify(failure.detail).slice(0, 900)}`);
  }
  log(`  results: ${RESULTS_PATH}`);
  if (!finalOk) process.exitCode = 1;
} catch (error) {
  log(`artifact-smoke: FAIL ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
} finally {
  if (artifactChild) {
    try {
      await stopManaged(artifactChild);
    } catch {
      // ignore
    }
  }
  if (hostServer) {
    try {
      await hostServer.close();
    } catch {
      // ignore
    }
  }
  try {
    await cleanupEgoSpaceBestEffort(TASK_SPACE);
  } catch {
    // ignore
  }
  for (const child of children) {
    try {
      await stopManaged(child);
    } catch {
      // ignore
    }
  }
  rmSync(ARTIFACT_DATA_DIR, { recursive: true, force: true });
}
