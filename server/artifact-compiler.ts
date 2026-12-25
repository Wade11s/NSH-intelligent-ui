/**
 * TSX artifact compiler (Issue #27 / IU-052, SPEC §4.2 rule 4).
 *
 * A model-authored full TSX artifact is compiled with the local NSH CLI:
 *  - `nsh build App.tsx --out <dir>` -> we read ONLY `bundle.js` (the ES module
 *    bundle). The compiler never reads or copies NSH bytecode output.
 *  - `nsh package App.tsx --target web --out <dir>` -> a static site for the
 *    cookie-less cross-origin iframe branch. The server serves that directory
 *    with a dynamic strict CSP and never serves bytecode files.
 *
 * Every invocation runs in a fresh temp directory with a minimal manifest and
 * is cleaned up in `finally`. Errors are sanitized and bounded so absolute
 * temp paths never reach clients.
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_MAX_SOURCE_BYTES = 64 * 1024;
export const DEFAULT_COMPILE_TIMEOUT_MS = 30_000;
export const DEFAULT_PACKAGE_TIMEOUT_MS = 60_000;
export const ARTIFACT_APP_NAME = "IUI Artifact";
export const ARTIFACT_APP_ID = "io.github.wade11s.iui-artifact";
export const ARTIFACT_APP_VERSION = "0.1.0";

const MAX_TOOL_OUTPUT_BYTES = 64 * 1024;
const MAX_ERROR_LENGTH = 400;
const MAX_WARNINGS = 20;
const MAX_WARNING_LENGTH = 200;

export interface ArtifactCompilerOptions {
  /** Parent directory for the unique temp source/build dir (default os.tmpdir()). */
  outRoot?: string;
  /** Timeout for `nsh build` / `nsh package` (default 30s / 60s). */
  timeoutMs?: number;
  /** Maximum artifact source bytes (default 64 KiB). */
  maxSourceBytes?: number;
  /**
   * Command used to invoke the NSH CLI (default "nsh"). Tests may pass an
   * absolute shim path so they never depend on PATH resolution.
   */
  nshCommand?: string;
}

export type CompileResult =
  | {
      ok: true;
      /** Contents of `bundle.js` only (never bytecode). */
      bundleJs: string;
      /** UTF-8 byte length of `bundle.js`. */
      bundleBytes: number;
      /** Explicit JS byte count (same as bundleBytes). */
      bundleJsBytes: number;
      warnings: string[];
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      warnings: string[];
      durationMs: number;
    };

export type PackageResult =
  | {
      ok: true;
      /** Directory containing the packaged `index.html` and assets. */
      webDir: string;
      /** Temp source directory that owns webDir; caller removes it when done. */
      tempDir: string;
      /** Sorted relative file paths inside webDir. */
      files: string[];
      warnings: string[];
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      warnings: string[];
      durationMs: number;
    };

interface ToolRunResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const MINIMAL_MANIFEST = {
  name: ARTIFACT_APP_NAME,
  id: ARTIFACT_APP_ID,
  version: ARTIFACT_APP_VERSION,
  build: 1,
};

const PACKAGE_MANIFEST = {
  ...MINIMAL_MANIFEST,
  web: { host: "./bridge-host.js" },
  capabilities: { host: ["bridge.*"] },
};

/**
 * Host bridge shipped with every packaged artifact. It runs in the visible
 * artifact page (the iframe document), validates parent messages by source and
 * origin, forwards `iui:*` events to the NSH app through `hostEvent`, and lets
 * the app send `iui:*` messages back to the parent via `host.call("bridge.send")`.
 * The app itself never receives raw postMessage data from unknown origins.
 */
export const ARTIFACT_BRIDGE_HOST_JS = `export function createHost(player) {
  let parentOrigin = null;
  let artifactId = "";
  let initSeen = false;
  const maxOutboundBytes = 16 * 1024;

  const postToParent = (message) => {
    if (!parentOrigin) return { ok: false, error: "Parent origin unknown" };
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return { ok: false, error: "Invalid bridge message" };
    }
    if (!message.type.startsWith("iui:")) {
      return { ok: false, error: "Bridge only forwards iui:* messages" };
    }
    let serialized;
    try {
      serialized = JSON.stringify(message);
    } catch {
      return { ok: false, error: "Bridge message is not JSON-serializable" };
    }
    if (typeof serialized !== "string" || serialized.length > maxOutboundBytes) {
      return { ok: false, error: "Bridge message too large" };
    }
    try {
      window.parent.postMessage(message, parentOrigin);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    }
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;
    if (data.type === "iui:init") {
      if (initSeen) return;
      initSeen = true;
      parentOrigin = event.origin;
      if (data.payload && typeof data.payload.artifactId === "string") {
        artifactId = data.payload.artifactId;
      }
      const payload = data.payload === undefined ? null : data.payload;
      try {
        player.hostEvent("iui:message", {
          type: "iui:init",
          payload,
          origin: event.origin,
          artifactId,
        });
      } catch {
        // Host event delivery is best-effort; the app may not have started yet.
      }
      return;
    }
    if (data.type === "iui:data") {
      if (!parentOrigin || event.origin !== parentOrigin) return;
      const payload = data.payload === undefined ? null : data.payload;
      try {
        player.hostEvent("iui:message", { type: "iui:data", payload });
      } catch {
        // Ignore delivery failures from a disposed app.
      }
    }
  });

  return {
    call(name, args) {
      if (name === "bridge.send") return Promise.resolve(postToParent(args || {}));
      if (name === "bridge.state") {
        return Promise.resolve({ ok: true, parentOrigin, artifactId });
      }
      return Promise.reject(new Error("Unknown artifact host function: " + String(name)));
    },
    post(name, args) {
      if (name === "bridge.send") postToParent(args || {});
    },
  };
}
`;

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function validateSource(
  tsxSource: unknown,
  maxSourceBytes: number,
): { ok: true } | { ok: false; error: string } {
  if (typeof tsxSource !== "string" || tsxSource.trim().length === 0) {
    return { ok: false, error: "Artifact source is empty" };
  }
  if (byteLength(tsxSource) > maxSourceBytes) {
    return { ok: false, error: "Artifact source too large" };
  }
  return { ok: true };
}

/** Remove ANSI, absolute temp paths, control characters and excess length. */
export function sanitizeArtifactError(
  input: unknown,
  tempDir?: string | null,
  maxLength = MAX_ERROR_LENGTH,
): string {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else if (input instanceof Error) {
    text = input.message || input.name || "Error";
  } else if (input === undefined || input === null) {
    text = "";
  } else {
    try {
      text = String(input);
    } catch {
      text = "unknown error";
    }
  }
  // Strip ANSI color sequences.
  text = text.replace(/\u001b\[[0-9;]*m/g, "");
  // Drop diagnostic code-frame lines (they echo the offending source line).
  text = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*\d+\s*\|/.test(line) && !/^\s*\|/.test(line))
    .join("\n");
  if (typeof tempDir === "string" && tempDir.length > 0) {
    const candidates = [tempDir, resolve(tempDir)];
    for (const candidate of candidates) {
      if (!candidate) continue;
      text = text.split(candidate + "/").join("");
      text = text.split(candidate + "\\").join("");
      text = text.split(candidate).join("");
    }
  }
  // Remove remaining absolute filesystem paths (keep relative filenames).
  text = text.replace(/\/(?:private|var|tmp|Users|home|opt|usr|etc|Volumes)\/[^\s"'`)]+/g, "<path>");
  let cleaned = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 9 || code === 10 || code === 13) {
      cleaned += " ";
    } else if (code < 0x20 || code === 0x7f) {
      continue;
    } else {
      cleaned += text.charAt(index);
    }
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return "Artifact compilation failed";
  if (cleaned.length > maxLength) {
    return cleaned.slice(0, Math.max(0, maxLength - 1)) + "…";
  }
  return cleaned;
}

function createSourceDir(
  tsxSource: string,
  outRoot: string | undefined,
  includeBridgeHost: boolean,
): string {
  const base = outRoot ? resolve(outRoot) : tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "iui-artifact-src-"));
  writeFileSync(
    join(dir, "nsh.json"),
    JSON.stringify(includeBridgeHost ? PACKAGE_MANIFEST : MINIMAL_MANIFEST, null, 2) + "\n",
    "utf8",
  );
  writeFileSync(join(dir, "App.tsx"), tsxSource, "utf8");
  if (includeBridgeHost) {
    writeFileSync(join(dir, "bridge-host.js"), ARTIFACT_BRIDGE_HOST_JS, "utf8");
  }
  return dir;
}

const POST_KILL_DRAIN_MS = 2000;

interface BoundedRead {
  promise: Promise<string>;
  cancel: () => void;
}

function startBoundedRead(
  stream: ReadableStream<Uint8Array> | undefined,
  limit: number,
): BoundedRead {
  if (!stream) {
    return { promise: Promise.resolve(""), cancel: () => {} };
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  const promise = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const value = chunk.value;
        if (!value || value.length === 0) continue;
        if (bytes < limit) {
          const remaining = limit - bytes;
          const slice = value.length > remaining ? value.subarray(0, remaining) : value;
          text += decoder.decode(slice, { stream: true });
          bytes += slice.length;
        }
        // Keep draining past the cap so the child never blocks on a full pipe.
      }
      text += decoder.decode();
    } catch {
      // A killed child can close the stream mid-read; return what we captured.
    }
    return text;
  })();
  return {
    promise,
    cancel: () => {
      try {
        void reader.cancel();
      } catch {
        // Ignore cancel races.
      }
    },
  };
}

function killProcessGroup(proc: ReturnType<typeof Bun.spawn>): void {
  if (typeof proc.pid === "number" && proc.pid > 0) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      // Fall back to the direct child when the group is already gone.
    }
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    // Ignore kill races.
  }
}

async function runNsh(
  args: string[],
  cwd: string,
  timeoutMs: number,
  nshCommand = "nsh",
): Promise<ToolRunResult> {
  const started = Date.now();
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([nshCommand, ...args], {
      cwd,
      // Snapshot the current environment (including .env.local values loaded by
      // Bun); the child only receives the server's own environment, never client
      // input. Tests inject a shim path via options.nshCommand.
      env: { ...process.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Own process group so a timeout can kill grandchildren holding pipes.
      detached: true,
    });
  } catch (error) {
    return {
      ok: false,
      exitCode: null,
      timedOut: false,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  }

  const stdoutRead = startBoundedRead(
    proc.stdout as ReadableStream<Uint8Array> | undefined,
    MAX_TOOL_OUTPUT_BYTES,
  );
  const stderrRead = startBoundedRead(
    proc.stderr as ReadableStream<Uint8Array> | undefined,
    MAX_TOOL_OUTPUT_BYTES,
  );

  let timedOut = false;
  let hardTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveHardDeadline: () => void = () => {};
  const hardDeadline = new Promise<"deadline">((resolve) => {
    resolveHardDeadline = () => resolve("deadline");
  });

  const timer = setTimeout(() => {
    timedOut = true;
    killProcessGroup(proc);
    hardTimer = setTimeout(() => {
      stdoutRead.cancel();
      stderrRead.cancel();
      resolveHardDeadline();
    }, POST_KILL_DRAIN_MS);
  }, timeoutMs);

  try {
    const drain = Promise.all([stdoutRead.promise, stderrRead.promise, proc.exited]).then(
      ([stdout, stderr, exitCode]) => ({ kind: "done" as const, stdout, stderr, exitCode }),
    );
    const winner = await Promise.race([
      drain,
      hardDeadline.then(() => ({ kind: "deadline" as const })),
    ]);
    if (winner.kind === "deadline") {
      stdoutRead.cancel();
      stderrRead.cancel();
      return {
        ok: false,
        exitCode: null,
        timedOut: true,
        stdout: "",
        stderr: "",
        durationMs: Date.now() - started,
      };
    }
    return {
      ok: !timedOut && winner.exitCode === 0,
      exitCode: winner.exitCode,
      timedOut,
      stdout: winner.stdout,
      stderr: winner.stderr,
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    if (hardTimer !== null) clearTimeout(hardTimer);
  }
}

function parseWarnings(stdout: string, stderr: string, tempDir: string): string[] {
  const warnings: string[] = [];
  const seen = new Set<string>();
  const combined = `${stdout}\n${stderr}`;
  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (!/(?:^|\b)warning\b/i.test(line) && !/⚠/.test(line)) continue;
    const cleaned = sanitizeArtifactError(line, tempDir, MAX_WARNING_LENGTH);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    warnings.push(cleaned);
    if (warnings.length >= MAX_WARNINGS) break;
  }
  return warnings;
}

function resolvePackagedSiteDir(outDir: string): string {
  const named = join(outDir, ARTIFACT_APP_NAME);
  if (existsSync(join(named, "index.html"))) return named;
  if (existsSync(join(outDir, "index.html"))) return outDir;
  return named;
}

function listFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  };
  walk(root, "");
  files.sort();
  return files;
}

function removeDirBestEffort(dir: string | null): void {
  if (!dir) return;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort cleanup; temp dirs live under os.tmpdir().
  }
}

/**
 * Compile a TSX artifact to its ES module bundle (`bundle.js` only).
 * Never reads NSH bytecode output; the temp source dir is removed in finally.
 */
export async function compileTsxArtifact(
  tsxSource: string,
  options: ArtifactCompilerOptions = {},
): Promise<CompileResult> {
  const started = Date.now();
  const maxSourceBytes = options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const validation = validateSource(tsxSource, maxSourceBytes);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error,
      warnings: [],
      durationMs: Date.now() - started,
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPILE_TIMEOUT_MS;
  let tempDir: string | null = null;
  try {
    tempDir = createSourceDir(tsxSource, options.outRoot, false);
    const buildOut = join(tempDir, "build-out");
    const run = await runNsh(
      ["build", "App.tsx", "--out", buildOut],
      tempDir,
      timeoutMs,
      options.nshCommand ?? "nsh",
    );
    const warnings = parseWarnings(run.stdout, run.stderr, tempDir);
    if (run.timedOut) {
      return {
        ok: false,
        error: "Artifact compile timed out",
        warnings,
        durationMs: Date.now() - started,
      };
    }
    if (!run.ok) {
      const detail = `${run.stderr}\n${run.stdout}`.trim();
      return {
        ok: false,
        error: sanitizeArtifactError(
          detail || `nsh build failed (exit ${run.exitCode === null ? "unknown" : run.exitCode})`,
          tempDir,
        ),
        warnings,
        durationMs: Date.now() - started,
      };
    }
    const bundlePath = join(buildOut, "bundle.js");
    let bundleJs = "";
    try {
      const stat = statSync(bundlePath);
      if (!stat.isFile() || stat.size === 0) {
        throw new Error("bundle.js is missing or empty");
      }
      bundleJs = readFileSync(bundlePath, "utf8");
    } catch {
      return {
        ok: false,
        error: "Artifact build produced no bundle.js",
        warnings,
        durationMs: Date.now() - started,
      };
    }
    if (bundleJs.length === 0) {
      return {
        ok: false,
        error: "Artifact build produced an empty bundle.js",
        warnings,
        durationMs: Date.now() - started,
      };
    }
    const bundleBytes = byteLength(bundleJs);
    return {
      ok: true,
      bundleJs,
      bundleBytes,
      bundleJsBytes: bundleBytes,
      warnings,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false,
      error: sanitizeArtifactError(error, tempDir),
      warnings: [],
      durationMs: Date.now() - started,
    };
  } finally {
    removeDirBestEffort(tempDir);
  }
}

/**
 * Package a TSX artifact as a static Web site for the cross-origin iframe.
 * The returned `webDir` stays on disk until the caller removes `tempDir`.
 */
export async function packageTsxArtifact(
  tsxSource: string,
  options: ArtifactCompilerOptions = {},
): Promise<PackageResult> {
  const started = Date.now();
  const maxSourceBytes = options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const validation = validateSource(tsxSource, maxSourceBytes);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error,
      warnings: [],
      durationMs: Date.now() - started,
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_PACKAGE_TIMEOUT_MS;
  let tempDir: string | null = null;
  try {
    tempDir = createSourceDir(tsxSource, options.outRoot, true);
    const webOut = join(tempDir, "web-out");
    const run = await runNsh(
      ["package", "App.tsx", "--target", "web", "--out", webOut],
      tempDir,
      timeoutMs,
      options.nshCommand ?? "nsh",
    );
    const warnings = parseWarnings(run.stdout, run.stderr, tempDir);
    if (run.timedOut) {
      removeDirBestEffort(tempDir);
      return {
        ok: false,
        error: "Artifact package timed out",
        warnings,
        durationMs: Date.now() - started,
      };
    }
    if (!run.ok) {
      const detail = `${run.stderr}\n${run.stdout}`.trim();
      const error = sanitizeArtifactError(
        detail || `nsh package failed (exit ${run.exitCode === null ? "unknown" : run.exitCode})`,
        tempDir,
      );
      removeDirBestEffort(tempDir);
      return { ok: false, error, warnings, durationMs: Date.now() - started };
    }
    const webDir = resolvePackagedSiteDir(webOut);
    if (!existsSync(join(webDir, "index.html"))) {
      removeDirBestEffort(tempDir);
      return {
        ok: false,
        error: "Artifact package produced no index.html",
        warnings,
        durationMs: Date.now() - started,
      };
    }
    const files = listFiles(webDir);
    return {
      ok: true,
      webDir,
      tempDir,
      files,
      warnings,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    removeDirBestEffort(tempDir);
    return {
      ok: false,
      error: sanitizeArtifactError(error, tempDir),
      warnings: [],
      durationMs: Date.now() - started,
    };
  }
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Stable artifact id: first 32 hex chars of SHA-256(tsx source). */
export function artifactIdForSource(tsxSource: string): string {
  return sha256Hex(tsxSource).slice(0, 32);
}

/** Valid artifact ids are 16-64 lowercase hex characters. */
export function isValidArtifactId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{16,64}$/.test(id);
}
