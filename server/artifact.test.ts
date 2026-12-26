import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_SOURCE_BYTES,
  compileTsxArtifact,
  isValidArtifactId,
  packageTsxArtifact,
  sanitizeArtifactError,
} from "./artifact-compiler.ts";
import {
  buildArtifactCsp,
  computeInlineScriptHashes,
  createArtifactServer,
  type ArtifactServer,
} from "./artifact-server.ts";
import { SAMPLE_ARTIFACT_TSX } from "../examples/tsx-artifact/sample-artifact.ts";
import {
  createDataMessage,
  createInitMessage,
  isTrustedArtifactMessage,
  normalizeLoopbackArtifactServer,
  parseArtifactMessage,
} from "../examples/tsx-artifact/bridge.ts";

const COMPILER_SOURCE = readFileSync(
  new URL("./artifact-compiler.ts", import.meta.url),
  "utf8",
);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("artifact compiler", () => {
  test("source never references bytecode output", () => {
    expect(COMPILER_SOURCE.includes("bundle.nshc")).toBe(false);
    expect(COMPILER_SOURCE.includes(".nshc")).toBe(false);
    expect(/readFileSync\([^)]*nshc/i.test(COMPILER_SOURCE)).toBe(false);
  });

  test("compiles TSX to bundle.js only", async () => {
    const result = await compileTsxArtifact(SAMPLE_ARTIFACT_TSX);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.bundleJs).toContain("TSX Artifact");
    expect(result.bundleBytes).toBeGreaterThan(1000);
    expect(result.bundleJsBytes).toBe(result.bundleBytes);
    expect(result.bundleBytes).toBe(Buffer.byteLength(result.bundleJs, "utf8"));
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(Object.keys(result).some((key) => /nshc|bytecode/i.test(key))).toBe(false);
    expect((result as Record<string, unknown>).bundleNshc).toBeUndefined();
  }, 180_000);

  test("invalid TSX returns a bounded error with no temp path", async () => {
    const result = await compileTsxArtifact("not tsx {{{");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
    expect(result.error.length).toBeLessThanOrEqual(401);
    expect(result.error).not.toContain(tmpdir());
    expect(result.error).not.toContain("iui-artifact-src-");
    expect(result.error).not.toMatch(/\/tmp\/|\/var\/folders\//);
  }, 180_000);

  test("invalid TSX error filters code-frame source lines", async () => {
    const source = [
      'import { mount, Text } from "nsh";',
      "const SECRET_SOURCE_LINE_DO_NOT_ECHO = ;",
      "function App() { return <Text>ok</Text>; }",
      "mount(App);",
    ].join("\n");
    const result = await compileTsxArtifact(source);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).not.toContain("SECRET_SOURCE_LINE_DO_NOT_ECHO");
    expect(result.error.toLowerCase()).toContain("error");
    expect(result.error.toLowerCase()).toContain("unexpected token");
    expect(result.error.length).toBeLessThanOrEqual(401);
  }, 180_000);

  test("oversized and empty sources are rejected", async () => {
    const oversized = await compileTsxArtifact("x".repeat(DEFAULT_MAX_SOURCE_BYTES + 1));
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.error).toBe("Artifact source too large");

    const empty = await compileTsxArtifact("   ");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toBe("Artifact source is empty");

    const nonString = await compileTsxArtifact(null as unknown as string);
    expect(nonString.ok).toBe(false);
    if (!nonString.ok) expect(nonString.error).toBe("Artifact source is empty");
  });

  test("sanitizeArtifactError strips temp and absolute paths", () => {
    const tempDir = join(tmpdir(), "iui-artifact-src-secret");
    const cleaned = sanitizeArtifactError(
      `error at ${tempDir}/App.tsx:3:5 and /Users/someone/secret/file.ts`,
      tempDir,
    );
    expect(cleaned).toContain("App.tsx:3:5");
    expect(cleaned).not.toContain(tempDir);
    expect(cleaned).not.toContain("/Users/someone");
    expect(cleaned).not.toMatch(/\/tmp\/|\/var\/folders\//);
    expect(sanitizeArtifactError("x".repeat(1000), null, 80).length).toBeLessThanOrEqual(80);
  });

  test("packages a Web site and lists no bytecode files", async () => {
    const result = await packageTsxArtifact(SAMPLE_ARTIFACT_TSX);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      expect(result.files).toContain("index.html");
      expect(result.files.some((file) => file.endsWith(".wasm"))).toBe(true);
      expect(result.files.some((file) => file.endsWith(".js"))).toBe(true);
      expect(result.files.some((file) => /\.nshc$/i.test(file))).toBe(false);
      expect(existsSync(join(result.webDir, "index.html"))).toBe(true);
    } finally {
      rmSync(result.tempDir, { recursive: true, force: true });
    }
  }, 180_000);

  test("timeout kills the process group and drains pipes within a deadline", async () => {
    const shimDir = mkdtempSync(join(tmpdir(), "iui-fake-nsh-"));
    const parentPidFile = join(shimDir, "parent.pid");
    const childPidFile = join(shimDir, "child.pid");
    let parentPid = 0;
    let childPid = 0;
    try {
      const shim = [
        "#!/bin/sh",
        `echo $$ > "${parentPidFile}"`,
        "(sleep 60) &",
        `echo $! > "${childPidFile}"`,
        "sleep 60",
        "",
      ].join("\n");
      const shimPath = join(shimDir, "nsh");
      writeFileSync(shimPath, shim, "utf8");
      chmodSync(shimPath, 0o755);
      const started = Date.now();
      // Inject the shim by absolute path rather than mutating the process-wide
      // PATH: Bun caches executable resolution per process, so a PATH edit can
      // be bypassed once a real "nsh" spawn happened earlier in the same run.
      // Give the fresh shim script enough time to start and write its PID files
      // (macOS first-exec of a new script can take ~350ms) before the timeout
      // kills the process group.
      const result = await compileTsxArtifact(SAMPLE_ARTIFACT_TSX, {
        timeoutMs: 2000,
        nshCommand: shimPath,
      });
      const elapsed = Date.now() - started;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toBe("Artifact compile timed out");
      expect(elapsed).toBeLessThan(5000);
      parentPid = Number(readFileSync(parentPidFile, "utf8").trim());
      childPid = Number(readFileSync(childPidFile, "utf8").trim());
      expect(parentPid).toBeGreaterThan(0);
      expect(childPid).toBeGreaterThan(0);
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline && (isProcessAlive(parentPid) || isProcessAlive(childPid))) {
        await sleep(50);
      }
      expect(isProcessAlive(parentPid)).toBe(false);
      expect(isProcessAlive(childPid)).toBe(false);
    } finally {
      for (const pid of [parentPid, childPid]) {
        if (isProcessAlive(pid)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Best-effort cleanup.
          }
        }
      }
      rmSync(shimDir, { recursive: true, force: true });
    }
  }, 30_000);

  test("artifact id validation", () => {
    expect(isValidArtifactId("a".repeat(16))).toBe(true);
    expect(isValidArtifactId("0123456789abcdef".repeat(2))).toBe(true);
    expect(isValidArtifactId("A".repeat(32))).toBe(false);
    expect(isValidArtifactId("abc")).toBe(false);
    expect(isValidArtifactId("z".repeat(32))).toBe(false);
    expect(isValidArtifactId(null)).toBe(false);
    expect(isValidArtifactId("../etc/passwd")).toBe(false);
  });
});

describe("artifact bridge helpers", () => {
  const origin = "http://127.0.0.1:8792";
  const source = { postMessage() {} };

  test("isTrustedArtifactMessage requires exact origin and source", () => {
    expect(isTrustedArtifactMessage({ origin, source }, origin, source)).toBe(true);
    expect(isTrustedArtifactMessage({ origin: "http://127.0.0.1:8791", source }, origin, source)).toBe(false);
    expect(isTrustedArtifactMessage({ origin, source: {} }, origin, source)).toBe(false);
    expect(isTrustedArtifactMessage({ origin: "*", source }, "*", source)).toBe(false);
    expect(isTrustedArtifactMessage({ origin: "null", source }, "null", source)).toBe(false);
    expect(isTrustedArtifactMessage({ origin, source }, origin, null)).toBe(false);
    expect(isTrustedArtifactMessage(null, origin, source)).toBe(false);
    expect(isTrustedArtifactMessage({ origin, source }, "", source)).toBe(false);
  });

  test("message builders and parser narrow the protocol", () => {
    expect(createInitMessage({ artifactId: "a".repeat(32) })).toEqual({
      type: "iui:init",
      payload: { artifactId: "a".repeat(32) },
    });
    expect(createDataMessage({ step: 1, text: "chunk 1" })).toEqual({
      type: "iui:data",
      payload: { step: 1, text: "chunk 1" },
    });
    expect(parseArtifactMessage({ type: "iui:ready", loadId: "load-1" })).toEqual({
      type: "iui:ready",
      loadId: "load-1",
    });
    expect(parseArtifactMessage({ type: "iui:ready", loadId: "load-1", artifactId: "abc" })).toEqual({
      type: "iui:ready",
      loadId: "load-1",
      artifactId: "abc",
    });
    expect(parseArtifactMessage({ type: "iui:ack", count: 5, chars: 35, preview: "chunk 5" })).toEqual({
      type: "iui:ack",
      count: 5,
      chars: 35,
      preview: "chunk 5",
    });
    expect(parseArtifactMessage({ type: "iui:error", message: "boom" })).toEqual({
      type: "iui:error",
      message: "boom",
    });
    expect(parseArtifactMessage({ type: "iui:ready" })).toBeNull();
    expect(parseArtifactMessage({ type: "iui:ack", count: "5", chars: 1 })).toBeNull();
    expect(parseArtifactMessage({ type: "iui:error", message: 42 })).toBeNull();
    expect(parseArtifactMessage({ type: "other" })).toBeNull();
    expect(parseArtifactMessage(null)).toBeNull();
  });

  test("normalizeLoopbackArtifactServer allows loopback only", () => {
    expect(normalizeLoopbackArtifactServer("http://127.0.0.1:8792/")).toBe("http://127.0.0.1:8792");
    expect(normalizeLoopbackArtifactServer("http://localhost:8792/path")).toBe("http://localhost:8792");
    expect(normalizeLoopbackArtifactServer("https://127.0.0.1:9443")).toBe("https://127.0.0.1:9443");
    expect(normalizeLoopbackArtifactServer("http://example.com:8792")).toBeNull();
    expect(normalizeLoopbackArtifactServer("javascript:alert(1)")).toBeNull();
    expect(normalizeLoopbackArtifactServer("http://user:pw@127.0.0.1:8792")).toBeNull();
    expect(normalizeLoopbackArtifactServer("")).toBeNull();
  });
});

describe("artifact server", () => {
  const parentOrigin = "http://127.0.0.1:8791";
  const testRoot = mkdtempSync(join(tmpdir(), "iui-artifact-test-root-"));
  let server: ArtifactServer;
  let base = "";
  let artifactId = "";
  let artifactTempDir = "";
  let firstStatus = 0;
  let firstHeaders: Headers | null = null;
  let firstBody: Record<string, any> = {};
  let secondBody: Record<string, any> = {};

  beforeAll(async () => {
    server = await createArtifactServer({
      port: 0,
      host: "127.0.0.1",
      artifactDir: testRoot,
      parentOrigin,
    });
    base = server.url;
    const payload = JSON.stringify({ tsx: SAMPLE_ARTIFACT_TSX });
    const first = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: payload,
    });
    firstStatus = first.status;
    firstHeaders = first.headers;
    firstBody = (await first.json()) as Record<string, any>;
    artifactId = String(firstBody.id ?? "");
    const record = server.artifacts.get(artifactId);
    artifactTempDir = record ? record.tempDir : "";
    const second = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: payload,
    });
    secondBody = (await second.json()) as Record<string, any>;
  }, 180_000);

  afterAll(async () => {
    if (server) await server.close();
    rmSync(testRoot, { recursive: true, force: true });
  });

  test("health endpoint", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("POST /api/artifacts compiles once and caches by source hash", () => {
    expect(server.parentOrigin).toBe(parentOrigin);
    expect(firstStatus).toBe(200);
    expect(firstBody.ok).toBe(true);
    expect(firstBody.id).toMatch(/^[a-f0-9]{32}$/);
    expect(firstBody.cached).toBe(false);
    expect(firstBody.bundleBytes).toBeGreaterThan(1000);
    expect(firstBody.bundleJsBytes).toBe(firstBody.bundleBytes);
    expect(Array.isArray(firstBody.warnings)).toBe(true);
    expect(firstHeaders?.get("set-cookie")).toBeNull();
    expect(firstHeaders?.get("access-control-allow-origin")).toBe(parentOrigin);
    expect(firstHeaders?.get("access-control-allow-origin")).not.toBe("*");
    expect(secondBody.ok).toBe(true);
    expect(secondBody.id).toBe(firstBody.id);
    expect(secondBody.cached).toBe(true);
    expect(server.stats.compileCalls).toBe(1);
    expect(server.stats.packageCalls).toBe(1);
    expect(server.stats.cacheHits).toBe(1);
  });

  test("GET /api/artifacts/:id metadata and errors", async () => {
    const res = await fetch(`${base}/api/artifacts/${artifactId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.ok).toBe(true);
    expect(body.id).toBe(artifactId);
    expect(body.bundleBytes).toBe(firstBody.bundleBytes);
    expect(typeof body.createdAt).toBe("number");
    expect(res.headers.get("set-cookie")).toBeNull();

    const invalid = await fetch(`${base}/api/artifacts/not-an-id`);
    expect(invalid.status).toBe(400);
    const uppercase = await fetch(`${base}/api/artifacts/${"A".repeat(32)}`);
    expect(uppercase.status).toBe(400);
    const unknown = await fetch(`${base}/api/artifacts/${"0".repeat(32)}`);
    expect(unknown.status).toBe(404);
  });

  test("POST validation: bad JSON, empty source, oversized source, oversized body", async () => {
    const badJson = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: "{not json",
    });
    expect(badJson.status).toBe(400);

    const empty = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: JSON.stringify({ tsx: "   " }),
    });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as Record<string, any>).error).toBe("Artifact source is empty");

    const tooLargeSource = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: JSON.stringify({ tsx: "x".repeat(DEFAULT_MAX_SOURCE_BYTES + 1) }),
    });
    expect(tooLargeSource.status).toBe(400);
    expect(((await tooLargeSource.json()) as Record<string, any>).error).toBe(
      "Artifact source too large",
    );

    const tooLargeBody = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: parentOrigin },
      body: JSON.stringify({ tsx: "x".repeat(256 * 1024 + 100) }),
    });
    expect(tooLargeBody.status).toBe(413);
    expect(tooLargeBody.headers.get("set-cookie")).toBeNull();
  });

  test("POST /api/artifacts enforces JSON Content-Type and parent Origin", async () => {
    const compilesBefore = server.stats.compileCalls;
    const packagesBefore = server.stats.packageCalls;
    const evil = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ tsx: SAMPLE_ARTIFACT_TSX }),
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    expect(((await evil.json()) as Record<string, any>).ok).toBe(false);

    const textPlain = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { "content-type": "text/plain", origin: parentOrigin },
      body: JSON.stringify({ tsx: SAMPLE_ARTIFACT_TSX }),
    });
    expect(textPlain.status).toBe(415);
    expect(textPlain.headers.get("access-control-allow-origin")).toBe(parentOrigin);
    expect(((await textPlain.json()) as Record<string, any>).ok).toBe(false);

    const missingType = await fetch(`${base}/api/artifacts`, {
      method: "POST",
      headers: { origin: parentOrigin },
      body: JSON.stringify({ tsx: SAMPLE_ARTIFACT_TSX }),
    });
    expect(missingType.status).toBe(415);

    expect(server.stats.compileCalls).toBe(compilesBefore);
    expect(server.stats.packageCalls).toBe(packagesBefore);

    const evilMeta = await fetch(`${base}/api/artifacts/${artifactId}`, {
      headers: { origin: "http://evil.example" },
    });
    expect(evilMeta.status).toBe(403);
    expect(evilMeta.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("OPTIONS preflight allows configured parent origin without credentials", async () => {
    const res = await fetch(`${base}/api/artifacts`, {
      method: "OPTIONS",
      headers: { origin: parentOrigin },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(parentOrigin);
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("Content-Type");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();

    const evil = await fetch(`${base}/api/artifacts`, {
      method: "OPTIONS",
      headers: { origin: "http://evil.example" },
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("default parentOrigin is loopback host; wildcard requires explicit opt-in", async () => {
    expect(server.parentOrigin).toBe("http://127.0.0.1:8791");
    const localRoot = mkdtempSync(join(tmpdir(), "iui-artifact-origin-root-"));
    try {
      await expect(
        createArtifactServer({ port: 0, artifactDir: localRoot, parentOrigin: "*" }),
      ).rejects.toThrow(/allowWildcardOrigin/);
      const defaultServer = await createArtifactServer({ port: 0, artifactDir: localRoot });
      try {
        expect(defaultServer.parentOrigin).toBe("http://127.0.0.1:8791");
        const allowed = await fetch(`${defaultServer.url}/health`, {
          headers: { origin: "http://127.0.0.1:8791" },
        });
        expect(allowed.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:8791");
        const evil = await fetch(`${defaultServer.url}/health`, {
          headers: { origin: "http://evil.example" },
        });
        expect(evil.headers.get("access-control-allow-origin")).toBeNull();
      } finally {
        await defaultServer.close();
      }
      const wildcard = await createArtifactServer({
        port: 0,
        artifactDir: localRoot,
        parentOrigin: "*",
        allowWildcardOrigin: true,
      });
      try {
        expect(wildcard.parentOrigin).toBe("*");
        const res = await fetch(`${wildcard.url}/health`, {
          headers: { origin: "http://evil.example" },
        });
        expect(res.headers.get("access-control-allow-origin")).toBe("*");
      } finally {
        await wildcard.close();
      }
    } finally {
      rmSync(localRoot, { recursive: true, force: true });
    }
  });

  test("GET /artifact/:id/ serves index.html with strict CSP and no cookies", async () => {
    const res = await fetch(`${base}/artifact/${artifactId}/`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("'sha256-");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors *");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'none'");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    const record = server.artifacts.get(artifactId);
    expect(record).toBeDefined();
    expect(record!.inlineScriptHashes.length).toBeGreaterThanOrEqual(2);
    for (const hash of record!.inlineScriptHashes) {
      expect(csp).toContain(hash);
    }
    const html = await res.text();
    expect(html).toContain('<div id="app">');
    expect(html).not.toContain("Set-Cookie");
  });

  test("GET /artifact/:id redirects to trailing slash and serves assets with MIME types", async () => {
    const redirect = await fetch(`${base}/artifact/${artifactId}`, { redirect: "manual" });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe(`/artifact/${artifactId}/`);
    expect(redirect.headers.get("set-cookie")).toBeNull();

    const record = server.artifacts.get(artifactId)!;
    const appJs = record.files.find((file) => /^app\.[a-f0-9]+\.js$/.test(file));
    const wasm = record.files.find((file) => file.endsWith(".wasm"));
    const hostJs = record.files.find((file) => /^host\.[a-f0-9]+\.js$/.test(file));
    expect(appJs).toBeDefined();
    expect(wasm).toBeDefined();
    expect(hostJs).toBeDefined();

    const jsRes = await fetch(`${base}/artifact/${artifactId}/${appJs}`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("text/javascript");
    expect(jsRes.headers.get("content-security-policy")).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(jsRes.headers.get("set-cookie")).toBeNull();

    const wasmRes = await fetch(`${base}/artifact/${artifactId}/${wasm}`);
    expect(wasmRes.status).toBe(200);
    expect(wasmRes.headers.get("content-type")).toBe("application/wasm");
    expect(wasmRes.headers.get("set-cookie")).toBeNull();
    await wasmRes.arrayBuffer();

    const hostRes = await fetch(`${base}/artifact/${artifactId}/${hostJs}`);
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get("content-type")).toContain("text/javascript");
    const hostBody = await hostRes.text();
    expect(hostBody).toContain("createHost");
    expect(hostBody).toContain("window.parent.postMessage");
  });

  test("/artifact/* error responses carry strict default CSP", async () => {
    const cases = [
      { url: `${base}/artifact/not-an-id/`, init: undefined, status: 400 },
      { url: `${base}/artifact/${"0".repeat(32)}/`, init: undefined, status: 404 },
      { url: `${base}/artifact/${artifactId}/index.html`, init: { method: "POST" }, status: 405 },
    ];
    for (const item of cases) {
      const res = await fetch(item.url, item.init);
      expect(res.status).toBe(item.status);
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors *");
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(res.headers.get("set-cookie")).toBeNull();
      await res.text();
    }
    const optionsRes = await fetch(`${base}/artifact/${artifactId}/`, {
      method: "OPTIONS",
      headers: { origin: parentOrigin },
    });
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  test("path traversal, backslash, NUL and bytecode paths are rejected", async () => {
    const cases = [
      `${base}/artifact/${artifactId}/..%2f..%2fetc%2fpasswd`,
      `${base}/artifact/${artifactId}/%2e%2e/%2e%2e/etc/passwd`,
      `${base}/artifact/${artifactId}/%2e%2e%5c%2e%2e%5cetc%5cpasswd`,
      `${base}/artifact/${artifactId}/foo%00bar`,
      `${base}/artifact/${artifactId}/../../etc/passwd`,
      `${base}/artifact/${artifactId}/bundle.nshc`,
      `${base}/artifact/${artifactId}/app.nshc`,
    ];
    for (const url of cases) {
      const res = await fetch(url);
      expect([400, 404]).toContain(res.status);
      const body = await res.text();
      expect(body).not.toContain("root:");
      expect(body).not.toContain("root:x:");
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(res.headers.get("content-security-policy") ?? "").toContain("default-src 'none'");
    }
  });

  test("CSP builder hashes inline scripts and keeps frame-ancestors open", () => {
    const html = `<script type="application/json" id="a">{"x":1}</script><script src="x.js"></script><script>window.x=1</script>`;
    const hashes = computeInlineScriptHashes(html);
    expect(hashes.length).toBe(2);
    expect(hashes.every((hash) => hash.startsWith("'sha256-"))).toBe(true);
    const csp = buildArtifactCsp(hashes);
    expect(csp).toContain(hashes[0]);
    expect(csp).toContain("frame-ancestors *");
  });

  test("concurrent identical sources coalesce compile/package", async () => {
    const localRoot = mkdtempSync(join(tmpdir(), "iui-artifact-concurrent-root-"));
    const local = await createArtifactServer({ port: 0, artifactDir: localRoot, parentOrigin });
    try {
      const [first, second] = await Promise.all([
        local.compile({ tsx: SAMPLE_ARTIFACT_TSX }),
        local.compile({ tsx: SAMPLE_ARTIFACT_TSX }),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.json.ok).toBe(true);
      expect(second.json.ok).toBe(true);
      expect(first.json.id).toBe(second.json.id);
      expect([first.json.cached, second.json.cached].sort()).toEqual([false, true]);
      expect(local.stats.compileCalls).toBe(1);
      expect(local.stats.packageCalls).toBe(1);
      expect(local.stats.cacheHits).toBe(1);
      const serverRoots = readdirSync(localRoot).filter((name) => name.startsWith("iui-artifacts-"));
      expect(serverRoots.length).toBe(1);
      const sourceDirs = readdirSync(join(localRoot, serverRoots[0])).filter((name) =>
        name.startsWith("iui-artifact-src-"),
      );
      expect(sourceDirs.length).toBe(1);
      const record = local.artifacts.get(String(first.json.id));
      expect(record).toBeDefined();
      expect(existsSync(record!.tempDir)).toBe(true);
    } finally {
      await local.close();
      rmSync(localRoot, { recursive: true, force: true });
    }
  }, 180_000);

  test("close removes artifact temp directories", async () => {
    const localRoot = mkdtempSync(join(tmpdir(), "iui-artifact-close-root-"));
    const local = await createArtifactServer({ port: 0, artifactDir: localRoot });
    try {
      const res = await fetch(`${local.url}/api/artifacts`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: parentOrigin },
        body: JSON.stringify({ tsx: SAMPLE_ARTIFACT_TSX }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      const record = local.artifacts.get(String(body.id));
      expect(record).toBeDefined();
      expect(existsSync(record!.tempDir)).toBe(true);
      await local.close();
      expect(existsSync(record!.tempDir)).toBe(false);
    } finally {
      await local.close();
      rmSync(localRoot, { recursive: true, force: true });
    }
  }, 180_000);

  test("artifact temp dir existed before server close", () => {
    expect(artifactTempDir.length).toBeGreaterThan(0);
    expect(existsSync(artifactTempDir)).toBe(true);
  });
});
