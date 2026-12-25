#!/usr/bin/env bun
/**
 * IU-042: Web real-browser smoke suite (packaged strict CSP + dev host) via Ego Lite.
 *
 * Zero npm dependencies. Run from the repository root:
 *   bun scripts/web-smoke.mjs
 *
 * Flow:
 *  1. `nsh package lab/App.tsx --target web --out lab-artifacts/web-smoke/package`
 *  2. Start the strict-CSP static server (scripts/web-smoke-server.mjs)
 *  3. Start the local gateway on 127.0.0.1:8798 from the worktree cwd
 *     (Bun auto-loads .env.local; no MAGPIE_* override is applied)
 *  4. Start the dev web host `nsh run lab --target web --port 8811`
 *  5. Run scripts/web-smoke-ego.mjs inside `ego-browser nodejs` (Ego Lite)
 *  6. Assert results, verify screenshot PNGs, write lab-artifacts/web-smoke-results.json
 *  7. Clean up every child process in finally and exit non-zero on failure
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_NAME,
  DEFAULT_GATEWAY_PORT,
  DESKTOP_VIEWPORT,
  DEV_PORT,
  EVIL_HOST,
  EXPECTED,
  GATEWAY_PORT,
  PHONE_VIEWPORT,
  PROTOCOL_LABEL,
  SCENARIO,
  SCREENSHOTS,
} from "./web-smoke-fixtures.mjs";
import {
  resolvePackagedSiteDir,
  startWebSmokeServer,
} from "./web-smoke-server.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT_DIR, "..");
const ARTIFACTS_DIR = join(ROOT, "lab-artifacts", "web-smoke");
const RESULTS_PATH = join(ROOT, "lab-artifacts", "web-smoke-results.json");
const PACKAGE_OUT = join(ARTIFACTS_DIR, "package");
const SCREENSHOTS_DIR = join(ROOT, "docs", "qa", "screens");
const STAGE_SCREENSHOTS_DIR = join(ARTIFACTS_DIR, "screens");
const EGO_BIN = process.env.EGO_BROWSER_BIN || "ego-browser";

const startedAt = Date.now();
const metaChecks = [];
const children = [];
let serverHandle = null;
let gatewayChild = null;
let defaultGatewayChild = null;
let defaultGatewayInfo = null;
let devChild = null;

function metaCheck(name, pass, detail) {
  metaChecks.push({ name, pass: !!pass, detail });
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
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
    if (output.stdout.length > 200_000) output.stdout = output.stdout.slice(-100_000);
  });
  child.stderr?.on("data", (chunk) => {
    output.stderr += chunk.toString();
    if (output.stderr.length > 200_000) output.stderr = output.stderr.slice(-100_000);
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
    // ESRCH = no such process group; EPERM = permission denied (group may
    // still exist). Never fall back to a broad pattern; only this group.
    return error && error.code === "EPERM";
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
  // Always signal the detached process group, even when the spawned leader
  // already exited: a wrapper/leader can exit while child servers remain in
  // the same group (e.g. nsh run -> dev server on 8811). process.kill(-pid)
  // only targets the process group created for this child.
  signalProcessGroup(pid, "SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const leaderAlive = child.exitCode === null && child.signalCode === null;
    const groupAlive = processGroupAlive(pid);
    if (!groupAlive && !leaderAlive) break;
    await sleep(80);
  }
  if (processGroupAlive(pid)) {
    signalProcessGroup(pid, "SIGKILL");
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
  if (processGroupAlive(pid)) {
    await sleep(150);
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
    await sleep(200);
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

async function runEgoScript(config) {
  const egoSource = readFileSync(join(SCRIPT_DIR, "web-smoke-ego.mjs"), "utf8");
  const scriptText = `const CONFIG = ${JSON.stringify(config)};\n${egoSource}`;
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
  const timeoutMs = 300_000;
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
  const marker = "__WEB_SMOKE_RESULT__";
  // `ego-browser nodejs` writes script console output to stderr; check both.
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

let egoRun = null;
let gatewayHealth = null;
let devHeaders = null;
let devBodyMeta = null;
let serverMeta = null;
let gatewaySpawnError = null;
let devSpawnError = null;
let packageDurationMs = 0;
let packageStdout = "";
let screenshotInfo = {};
let screenshotPublished = false;

try {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  // Stage screenshots in lab-artifacts; docs/qa/screens is only updated after
  // every capture succeeds so a failed run never destroys prior evidence.
  rmSync(STAGE_SCREENSHOTS_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_SCREENSHOTS_DIR, { recursive: true });

  // 1. Package the web build.
  log("==> packaging lab/App.tsx for web (nsh package --target web)");
  const reusePackage = process.env.WEB_SMOKE_REUSE_PACKAGE === "1";
  if (!reusePackage) {
    rmSync(PACKAGE_OUT, { recursive: true, force: true });
    const packageStart = Date.now();
    const pkg = spawnSync(
      "nsh",
      ["package", "lab/App.tsx", "--target", "web", "--out", PACKAGE_OUT],
      { cwd: ROOT, encoding: "utf8", timeout: 240_000 },
    );
    packageDurationMs = Date.now() - packageStart;
    packageStdout = `${pkg.stdout || ""}${pkg.stderr || ""}`;
    if (pkg.status !== 0) {
      throw new Error(`nsh package failed (status ${pkg.status}):\n${packageStdout.slice(-2000)}`);
    }
  } else {
    packageStdout = "(reused existing package via WEB_SMOKE_REUSE_PACKAGE=1)";
  }
  const siteDir = resolvePackagedSiteDir(PACKAGE_OUT, APP_NAME);
  if (!existsSync(join(siteDir, "index.html"))) {
    throw new Error(`Packaged site index.html not found under ${PACKAGE_OUT}`);
  }
  log(`    packaged in ${packageDurationMs}ms -> ${siteDir}`);

  // 2. Strict CSP static server.
  serverHandle = await startWebSmokeServer({
    root: siteDir,
    port: 0,
    gatewayPorts: [DEFAULT_GATEWAY_PORT, GATEWAY_PORT],
  });
  const packagedUrl = serverHandle.url;
  const packagedOrigin = new URL(packagedUrl).origin;
  serverMeta = {
    root: serverHandle.root,
    url: packagedUrl,
    port: serverHandle.port,
    csp: serverHandle.csp,
    inlineHashes: serverHandle.inlineHashes,
    inlineScripts: serverHandle.inlineScripts,
    gatewayPorts: [DEFAULT_GATEWAY_PORT, GATEWAY_PORT],
  };
  const scriptSrcDirective = (serverHandle.csp.match(/script-src ([^;]+)/) || ["", ""])[1];
  const connectSrcDirective = (serverHandle.csp.match(/connect-src ([^;]+)/) || ["", ""])[1];
  metaCheck(
    "strict CSP: computed inline script hashes",
    serverHandle.inlineHashes.length >= 1 &&
      serverHandle.inlineScripts.every((block) => block.hash.startsWith("'sha256-")),
    { hashes: serverHandle.inlineHashes.length, blocks: serverHandle.inlineScripts },
  );
  metaCheck(
    "strict CSP: script-src has wasm-unsafe-eval, no unsafe-eval/unsafe-inline",
    scriptSrcDirective.includes("'wasm-unsafe-eval'") &&
      !scriptSrcDirective.includes("'unsafe-eval'") &&
      !scriptSrcDirective.includes("'unsafe-inline'"),
    scriptSrcDirective,
  );
  metaCheck(
    "strict CSP: connect-src limited to self + loopback gateway ports",
    connectSrcDirective.includes("'self'") &&
      !connectSrcDirective.includes("*") &&
      connectSrcDirective.includes(`http://127.0.0.1:${GATEWAY_PORT}`) &&
      connectSrcDirective.includes(`http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`),
    connectSrcDirective,
  );
  log(`    strict CSP static server ${packagedUrl} (${serverHandle.inlineHashes.length} inline script hashes)`);

  // 3. Local gateway on dedicated port 8798, cwd = worktree (Bun loads .env.local).
  log(`==> starting gateway on 127.0.0.1:${GATEWAY_PORT} (cwd worktree, .env.local auto-loaded)`);
  const gatewayStarted = Date.now();
  try {
    gatewayChild = spawnManaged("gateway", "bun", ["server/gateway.ts"], {
      cwd: ROOT,
      env: {
        ...process.env,
        GATEWAY_PORT: String(GATEWAY_PORT),
        GATEWAY_TRACE_DIR: join(ARTIFACTS_DIR, "traces"),
        HONEY_LOG_PATH: join(ARTIFACTS_DIR, "honey.log"),
      },
    });
    const healthRes = await waitForHttp(`http://127.0.0.1:${GATEWAY_PORT}/health`, 15_000);
    gatewayHealth = await healthRes.json();
  } catch (error) {
    gatewaySpawnError = String(error);
    metaCheck("gateway: health endpoint reachable on 127.0.0.1:8798", false, gatewaySpawnError);
  }
  if (gatewayHealth) {
    metaCheck(
      "gateway: health ok on 127.0.0.1:8798",
      gatewayHealth.ok === true && gatewayHealth.protocol === "iui/1",
      gatewayHealth,
    );
  }
  log(`    gateway ${gatewayHealth ? "healthy" : "FAILED"} in ${Date.now() - gatewayStarted}ms`);

  // 3b. The lab's default Gateway URL is http://127.0.0.1:8788 and it fetches
  // /models at boot. Reuse an existing loopback gateway there if present;
  // otherwise start our own (from worktree cwd, .env.local auto-loaded) so
  // the packaged boot has zero failed network requests. Only our own child is
  // stopped in finally.
  const defaultGatewayUrl = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`;
  const probeExistingGateway = async () => {
    try {
      const res = await fetch(`${defaultGatewayUrl}/health`, { signal: AbortSignal.timeout(900) });
      if (!res.ok) return null;
      const json = await res.json();
      return json && json.ok === true ? json : null;
    } catch {
      return null;
    }
  };
  const existingDefault = await probeExistingGateway();
  if (existingDefault) {
    defaultGatewayInfo = {
      port: DEFAULT_GATEWAY_PORT,
      url: defaultGatewayUrl,
      source: "existing",
      health: existingDefault,
    };
    log(`==> reusing existing gateway on 127.0.0.1:${DEFAULT_GATEWAY_PORT} for default lab URL`);
  } else {
    log(`==> starting gateway on default lab port 127.0.0.1:${DEFAULT_GATEWAY_PORT} (cwd worktree, .env.local auto-loaded)`);
    try {
      defaultGatewayChild = spawnManaged("gateway-default", "bun", ["server/gateway.ts"], {
        cwd: ROOT,
        env: {
          ...process.env,
          GATEWAY_PORT: String(DEFAULT_GATEWAY_PORT),
          GATEWAY_TRACE_DIR: join(ARTIFACTS_DIR, "traces-8788"),
          HONEY_LOG_PATH: join(ARTIFACTS_DIR, "honey-8788.log"),
        },
      });
      const healthRes = await waitForHttp(`${defaultGatewayUrl}/health`, 12_000);
      const health = await healthRes.json();
      defaultGatewayInfo = {
        port: DEFAULT_GATEWAY_PORT,
        url: defaultGatewayUrl,
        source: "spawned",
        health,
      };
    } catch (error) {
      defaultGatewayInfo = {
        port: DEFAULT_GATEWAY_PORT,
        url: defaultGatewayUrl,
        source: "failed",
        error: String(error),
      };
    }
  }
  metaCheck(
    "gateway: default lab URL 127.0.0.1:8788 reachable (existing or spawned)",
    !!defaultGatewayInfo && defaultGatewayInfo.source !== "failed" && !!defaultGatewayInfo.health,
    defaultGatewayInfo,
  );

  // 4. Dev server (`nsh run lab --target web --port 8811`).
  log(`==> starting dev web host (nsh run lab --target web --port ${DEV_PORT})`);
  const devStarted = Date.now();
  const devUrl = `http://127.0.0.1:${DEV_PORT}/`;
  try {
    devChild = spawnManaged("dev", "nsh", ["run", "lab", "--target", "web", "--port", String(DEV_PORT)], {
      cwd: ROOT,
      env: process.env,
    });
    const devRes = await waitForHttp(devUrl, 45_000);
    devHeaders = Object.fromEntries(devRes.headers.entries());
    const devHtml = await devRes.text();
    devBodyMeta = {
      bytes: Buffer.byteLength(devHtml, "utf8"),
      title: (/<title>([^<]*)<\/title>/i.exec(devHtml) || ["", ""])[1],
      hasInlineModuleScript: /<script[^>]*type=["']module["'][^>]*>[\s\S]*?<\/script>/i.test(devHtml),
      hasCspMeta: /http-equiv=["']Content-Security-Policy["']/i.test(devHtml),
    };
    metaCheck(
      "dev server: responds 200 at 127.0.0.1:8811",
      devRes.ok && devBodyMeta.bytes > 100,
      { status: devRes.status, headers: devHeaders, meta: devBodyMeta },
    );
  } catch (error) {
    devSpawnError = String(error);
    metaCheck("dev server: responds 200 at 127.0.0.1:8811", false, devSpawnError);
  }
  log(`    dev server ${devHeaders ? "ready" : "FAILED"} in ${Date.now() - devStarted}ms`);

  // 5. Run Ego Lite script.
  const spaceName = `iui-web-smoke-${process.pid}`;
  const config = {
    taskSpaceName: spaceName,
    appName: APP_NAME,
    protocolLabel: PROTOCOL_LABEL,
    packagedUrl,
    devUrl,
    gatewayUrl: `http://127.0.0.1:${GATEWAY_PORT}`,
    evilHost: EVIL_HOST,
    desktopViewport: DESKTOP_VIEWPORT,
    phoneViewport: PHONE_VIEWPORT,
    screenshotsDir: STAGE_SCREENSHOTS_DIR,
    screenshots: SCREENSHOTS,
    scenario: SCENARIO,
    expected: EXPECTED,
    allowedOrigins: [
      packagedOrigin,
      `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`,
      `http://127.0.0.1:${GATEWAY_PORT}`,
    ],
  };
  // Bring the Ego Lite window to the front so Chrome produces compositor
  // frames for Page.captureScreenshot (an occluded window can defer frames
  // indefinitely, which also stalls native input after a CDP timeout).
  const activation = spawnSync(
    "osascript",
    ["-e", 'tell application "ego lite" to activate'],
    { encoding: "utf8", timeout: 10_000 },
  );
  metaCheck(
    "ego: Ego Lite window activated for visual capture",
    activation.status === 0,
    { status: activation.status, stderr: (activation.stderr || "").slice(0, 200) },
  );
  log("==> running Ego Lite browser suite");
  egoRun = await runEgoScript(config);
  if (!egoRun.result) {
    await cleanupEgoSpaceBestEffort(spaceName);
  }
  metaCheck(
    "ego: script exited 0 with parsed result",
    egoRun.exitCode === 0 && !!egoRun.result && !egoRun.timedOut,
    {
      exitCode: egoRun.exitCode,
      signal: egoRun.signal,
      timedOut: egoRun.timedOut,
      parseError: egoRun.parseError,
      stdoutTail: egoRun.stdout.slice(-600),
      stderrTail: egoRun.stderr.slice(-600),
    },
  );
  log(`    Ego suite finished in ${egoRun.durationMs}ms`);

  // 6. Screenshot PNG verification.
  const expectedDims = {
    [SCREENSHOTS.desktopLight]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
    [SCREENSHOTS.desktopDark]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
    [SCREENSHOTS.phoneLight]: [PHONE_VIEWPORT.width, PHONE_VIEWPORT.height],
    [SCREENSHOTS.phoneDark]: [PHONE_VIEWPORT.width, PHONE_VIEWPORT.height],
    [SCREENSHOTS.canvasLogic]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
    [SCREENSHOTS.focus]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
    [SCREENSHOTS.budgetDebug]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
    [SCREENSHOTS.devServer]: [DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height],
  };
  screenshotInfo = {};
  for (const [name, [expectedWidth, expectedHeight]] of Object.entries(expectedDims)) {
    const stagePath = join(STAGE_SCREENSHOTS_DIR, name);
    const finalPath = join(SCREENSHOTS_DIR, name);
    if (!existsSync(stagePath)) {
      screenshotInfo[name] = { exists: false, stagePath, path: finalPath };
      metaCheck(`screenshot: ${name} valid PNG < 250KB`, false, { exists: false });
      continue;
    }
    let info = readPngInfo(stagePath);
    const rawWidth = info.width;
    const rawHeight = info.height;
    let cropped = false;
    if (
      info.signatureOk &&
      info.width >= expectedWidth &&
      info.height >= expectedHeight &&
      info.width - expectedWidth <= 2 &&
      info.height - expectedHeight <= 2 &&
      (info.width !== expectedWidth || info.height !== expectedHeight)
    ) {
      // Ego's 2/3 page zoom can make the captured viewport 1px larger than
      // requested (1281x861 desktop, 390x845 phone); crop the extra 1px
      // row/column with macOS sips (no npm deps).
      const tmpPath = `${stagePath}.crop.png`;
      const crop = spawnSync(
        "sips",
        ["-c", String(expectedHeight), String(expectedWidth), "--cropOffset", "0", "0", stagePath, "--out", tmpPath],
        { encoding: "utf8" },
      );
      if (crop.status === 0 && existsSync(tmpPath)) {
        renameSync(tmpPath, stagePath);
        info = readPngInfo(stagePath);
        cropped = true;
      } else {
        try {
          unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }
    const stat = statSync(stagePath);
    const ok =
      info.signatureOk &&
      info.width === expectedWidth &&
      info.height === expectedHeight &&
      stat.size < 250 * 1024 &&
      stat.size > 5000;
    screenshotInfo[name] = { ...info, stagePath, path: finalPath, ok, cropped, rawWidth, rawHeight };
    metaCheck(`screenshot: ${name} valid PNG < 250KB`, ok, {
      width: info.width,
      height: info.height,
      rawWidth,
      rawHeight,
      bytes: stat.size,
      expected: [expectedWidth, expectedHeight],
      cropped,
    });
  }
  const allScreenshotsOk = Object.values(screenshotInfo).every((entry) => entry.ok === true);
  if (allScreenshotsOk) {
    // Replace stale curated web-*.png only after every capture succeeded.
    for (const existing of readdirSync(SCREENSHOTS_DIR)) {
      if (existing.startsWith("web-") && existing.endsWith(".png")) {
        try {
          unlinkSync(join(SCREENSHOTS_DIR, existing));
        } catch {
          // ignore
        }
      }
    }
    for (const name of Object.keys(expectedDims)) {
      copyFileSync(join(STAGE_SCREENSHOTS_DIR, name), join(SCREENSHOTS_DIR, name));
    }
    screenshotPublished = true;
    metaCheck("screenshots: published to docs/qa/screens after all captures succeeded", true, {
      count: Object.keys(expectedDims).length,
    });
    const hashes = Object.keys(expectedDims).map((name) =>
      createHash("sha256").update(readFileSync(join(SCREENSHOTS_DIR, name))).digest("hex"),
    );
    metaCheck("screenshots: all curated PNGs are visually distinct", new Set(hashes).size === hashes.length, {
      count: hashes.length,
      unique: new Set(hashes).size,
    });
  } else {
    metaCheck(
      "screenshots: published to docs/qa/screens after all captures succeeded",
      false,
      { detail: "capture verification failed; existing docs/qa/screens/web-*.png left untouched" },
    );
  }
} catch (error) {
  metaCheck("suite setup completed", false, String(error && error.stack ? error.stack : error));
} finally {
  // Stop child processes we started (only our own process groups).
  await stopManaged(devChild);
  await stopManaged(defaultGatewayChild);
  await stopManaged(gatewayChild);
  for (const child of children) {
    await stopManaged(child);
  }
  if (serverHandle) {
    try {
      await serverHandle.close();
    } catch {
      // ignore
    }
  }
}

const egoChecks = egoRun && egoRun.result && Array.isArray(egoRun.result.checks) ? egoRun.result.checks : [];
const allChecks = [...metaChecks, ...egoChecks];
const failures = allChecks.filter((entry) => !entry.pass);
const ok = failures.length === 0 && !!egoRun && !!egoRun.result && egoRun.result.ok === true;
const durationMs = Date.now() - startedAt;

const summary = {
  ok,
  generatedAt: new Date().toISOString(),
  durationMs,
  mode: "normal-mode Ego Lite browser (packaged static CSP server + dev server + gateway)",
  package: {
    outDir: PACKAGE_OUT,
    siteDir: existsSync(PACKAGE_OUT) ? resolvePackagedSiteDir(PACKAGE_OUT, APP_NAME) : null,
    durationMs: packageDurationMs,
    stdoutTail: packageStdout.slice(-1200),
  },
  server: serverMeta,
  gateway: {
    port: GATEWAY_PORT,
    url: `http://127.0.0.1:${GATEWAY_PORT}`,
    health: gatewayHealth,
    spawnError: gatewaySpawnError,
    cwd: ROOT,
    envLocalAutoLoaded: existsSync(join(ROOT, ".env.local")),
    note: "Started from worktree cwd with Bun auto-loading .env.local; only GATEWAY_PORT/GATEWAY_TRACE_DIR/HONEY_LOG_PATH were set; no MAGPIE_* override.",
  },
  defaultGateway: defaultGatewayInfo,
  devServer: {
    port: DEV_PORT,
    url: `http://127.0.0.1:${DEV_PORT}/`,
    headers: devHeaders,
    cspHeader: devHeaders ? devHeaders["content-security-policy"] ?? null : null,
    bodyMeta: devBodyMeta,
    spawnError: devSpawnError,
  },
  screenshots: {
    published: screenshotPublished,
    dir: SCREENSHOTS_DIR,
    stageDir: STAGE_SCREENSHOTS_DIR,
    files: screenshotInfo,
  },
  ego: {
    exitCode: egoRun ? egoRun.exitCode : null,
    signal: egoRun ? egoRun.signal : null,
    timedOut: egoRun ? egoRun.timedOut : false,
    durationMs: egoRun ? egoRun.durationMs : 0,
    stderrTail: egoRun ? egoRun.stderr.slice(-800) : "",
    result: egoRun ? egoRun.result : null,
  },
  checks: allChecks,
  failures,
};

mkdirSync(dirname(RESULTS_PATH), { recursive: true });
writeFileSync(RESULTS_PATH, `${JSON.stringify(summary, null, 2)}\n`);

// Concise console summary.
log("");
log(`web-smoke: ${ok ? "PASS" : "FAIL"} (${allChecks.length} checks, ${failures.length} failures) in ${durationMs}ms`);
if (serverMeta) {
  log(`  packaged: ${serverMeta.url}  CSP hashes=${serverMeta.inlineHashes.length}  inline scripts=${serverMeta.inlineScripts.map((b) => `${b.type}${b.id ? `#${b.id}` : ""}:${b.bytes}B`).join(", ")}`);
  log(`  CSP: ${serverMeta.csp}`);
}
if (devHeaders) {
  log(`  dev server headers: content-type=${devHeaders["content-type"] || ""} csp=${devHeaders["content-security-policy"] ?? "(none)"}`);
}
if (gatewayHealth) {
  log(`  gateway: ${JSON.stringify(gatewayHealth)}`);
}
const result = egoRun ? egoRun.result : null;
if (result) {
  if (result.boot) {
    log(`  boot: title=${JSON.stringify(result.boot.title)} wasm=${JSON.stringify(result.boot.wasmEntries)}`);
  }
  if (result.theme) {
    log(`  theme: dark=${result.theme.dark.rootBg}/${result.theme.dark.titleColor} light=${result.theme.light.rootBg}/${result.theme.light.titleColor}`);
  }
  if (result.bagel) {
    log(`  bagel slider: before=${result.bagel.before.value} (streaming=${result.bagel.before.streaming}) mid=${result.bagel.mid.value} (streaming=${result.bagel.mid.streaming}, click=${result.bagel.clickMs}ms) after=${result.bagel.after.value} flour=${result.bagel.expectedFlour}g water=${result.bagel.expectedWater}g`);
  }
  if (result.canvas) {
    log(`  canvas: rect=${result.canvas.before.rect.w}x${result.canvas.before.rect.h} internal=${result.canvas.before.width}x${result.canvas.before.height} text=${JSON.stringify(result.canvas.after.text.slice(0, 60))}`);
  }
  if (result.budget) {
    log(`  budget: click=${result.budget.loopClickMs}ms eval=${result.budget.evalMs}ms diagnostic=${result.budget.diagnosticFound} rollback=${JSON.stringify(result.budget.answerText.slice(0, 60))}`);
  }
  if (result.gateway) {
    log(`  gateway mode: models=${result.gateway.modelCount} outcome=${result.gateway.outcome} answerRequests=${result.gateway.answerRequests.length}`);
  }
  if (result.cspBlocking) {
    const v = result.cspBlocking.vectors;
    log(`  CSP vectors: img=${JSON.stringify(v.image.result)} fetchRejected=${v.fetch.result.rejected} iframeContentDoc=${v.iframe.result.contentDocument} inlineEvilType=${v.inlineScript.evilType}`);
  }
  if (result.network) {
    log(`  origins: ${JSON.stringify(result.network.packagedObservedOrigins)} (allowed ${JSON.stringify(result.network.allowedOrigins)})`);
  }
  if (result.keyboard) {
    log(`  keyboard: ${result.keyboard.tabOrder.map((t) => t.aria || t.tag).join(" -> ")}`);
    log(`  focus ring count: ${result.keyboard.ringCount}`);
  }
  if (result.devServer) {
    log(`  dev boot: title=${JSON.stringify(result.devServer.title)} inlineScripts=${JSON.stringify(result.devServer.inlineScripts)}`);
  }
}
for (const failure of failures) {
  log(`  FAIL: ${failure.name} :: ${JSON.stringify(failure.detail).slice(0, 900)}`);
}
log(`  results: ${RESULTS_PATH}`);

process.exitCode = ok ? 0 : 1;
