#!/usr/bin/env node
/**
 * Static server for the packaged NSH web build with a strict Content-Security-Policy.
 *
 * Zero npm dependencies. Works under Bun and Node (node:http + node:crypto).
 *
 * The CSP is computed from the packaged `index.html`: every inline `<script>`
 * block (for example NSH's JSON data blocks; any inline import map or boot
 * script would be handled the same way) is hashed with SHA-256 and listed in
 * `script-src`. No `'unsafe-eval'` and no `'unsafe-inline'` for scripts.
 * `'wasm-unsafe-eval'` is required because the NSH runtime compiles its
 * WebAssembly engine (`nsh.<hash>.wasm`) in the browser.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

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

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const SRC_ATTR_RE = /(?:^|\s)src\s*=/i;

/** Find the packaged site directory inside `outDir` (NSH writes `<name>/`). */
export function resolvePackagedSiteDir(outDir, appName = "Intelligent UI Lab") {
  const named = join(outDir, appName);
  if (existsSync(join(named, "index.html"))) return named;
  if (existsSync(join(outDir, "index.html"))) return outDir;
  return named;
}

/**
 * Compute SHA-256 base64 hashes for every inline `<script>` block in an HTML
 * document. Returns `{ hashes, blocks }` where each block records attributes
 * and a short preview for reporting (never the full inline payload).
 */
export function computeInlineScriptHashes(html) {
  const hashes = [];
  const blocks = [];
  SCRIPT_TAG_RE.lastIndex = 0;
  let match;
  while ((match = SCRIPT_TAG_RE.exec(html)) !== null) {
    const attrs = match[1] ?? "";
    const text = match[2] ?? "";
    if (SRC_ATTR_RE.test(attrs)) continue;
    const digest = createHash("sha256").update(text, "utf8").digest("base64");
    const hash = `'sha256-${digest}'`;
    hashes.push(hash);
    const typeMatch = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    const idMatch = /\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    blocks.push({
      type: typeMatch ? typeMatch[1] : "classic",
      id: idMatch ? idMatch[1] : null,
      bytes: Buffer.byteLength(text, "utf8"),
      hash,
      preview: text.replace(/\s+/g, " ").trim().slice(0, 80),
    });
  }
  return { hashes, blocks };
}

/**
 * Build the strict CSP header for a packaged site.
 *
 * - `default-src 'none'` denies everything not explicitly allowed.
 * - `script-src 'self' 'wasm-unsafe-eval' <inline sha256 hashes>`: only local
 *   scripts, inline data blocks by exact hash, and WASM compilation.
 * - `style-src 'self' 'unsafe-inline'`: NSH injects inline style attributes and
 *   style sheets for token-driven layout; styles cannot execute JavaScript.
 * - `img-src 'self' data: blob:` plus explicit allowlisted image hosts only.
 * - `connect-src 'self' http://127.0.0.1:<gw> ws://127.0.0.1:<gw>`: the static
 *   origin and the loopback lab gateway only.
 */
export function buildStrictCsp({ inlineHashes, gatewayPort = 8798, gatewayPorts, extraImageHosts = [] }) {
  const imageHosts = [
    "https://upload.wikimedia.org",
    "https://commons.wikimedia.org",
    ...extraImageHosts,
  ];
  const ports = Array.isArray(gatewayPorts) && gatewayPorts.length > 0
    ? gatewayPorts
    : [gatewayPort];
  const connectOrigins = [
    "'self'",
    ...ports.flatMap((port) => [
      `http://127.0.0.1:${port}`,
      `ws://127.0.0.1:${port}`,
    ]),
  ].join(" ");
  const scriptSrc = ["'self'", "'wasm-unsafe-eval'", ...inlineHashes].join(" ");
  const directives = [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${imageHosts.join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectOrigins}`,
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  return directives.join("; ");
}

function safePathFor(root, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const normalized = normalize(decoded);
  if (normalized.includes("..")) return null;
  const relative = normalized.replace(/^[/\\]+/, "");
  const absolute = resolve(root, relative);
  const rootResolved = resolve(root);
  if (absolute !== rootResolved && !absolute.startsWith(rootResolved + sep)) {
    return null;
  }
  return absolute;
}

/**
 * Start the static CSP server.
 *
 * @param {object} options
 * @param {string} options.root Directory containing the packaged `index.html`.
 * @param {number} [options.port] 0 picks a free loopback port.
 * @param {number} [options.gatewayPort] Loopback gateway port allowed by CSP.
 * @param {number[]} [options.gatewayPorts] Loopback gateway ports allowed by CSP.
 * @param {string[]} [options.extraImageHosts] Additional explicit image hosts.
 */
export async function startWebSmokeServer(options) {
  const root = resolve(options.root);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(`Packaged index.html not found at ${indexPath}`);
  }
  const html = readFileSync(indexPath, "utf8");
  const { hashes: inlineHashes, blocks: inlineScripts } = computeInlineScriptHashes(html);
  const csp = buildStrictCsp({
    inlineHashes,
    gatewayPort: options.gatewayPort ?? 8798,
    gatewayPorts: options.gatewayPorts,
    extraImageHosts: options.extraImageHosts ?? [],
  });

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
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      res.writeHead(400, textHeaders);
      res.end("Bad Request");
      return;
    }
    if (pathname === "/favicon.ico") {
      // The packaged site declares no icon; answer Chrome's automatic favicon
      // probe with 204 instead of a noisy 404 console error.
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    let filePath = safePathFor(root, pathname);
    if (filePath === null) {
      res.writeHead(400, textHeaders);
      res.end("Bad Request");
      return;
    }
    try {
      const stat = statSync(filePath);
      if (stat.isDirectory()) {
        filePath = join(filePath, "index.html");
        if (!statSync(filePath).isFile()) throw new Error("not a file");
      }
    } catch {
      res.writeHead(404, textHeaders);
      res.end("Not Found");
      return;
    }
    const type = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
    const headers = {
      ...baseHeaders,
      "Content-Type": type,
    };
    let size;
    try {
      size = statSync(filePath).size;
    } catch {
      res.writeHead(404, textHeaders);
      res.end("Not Found");
      return;
    }
    headers["Content-Length"] = String(size);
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
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", rejectPromise);
      resolvePromise();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : options.port ?? 0;

  return {
    root,
    port,
    url: `http://127.0.0.1:${port}/`,
    csp,
    inlineHashes,
    inlineScripts,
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

// Allow direct CLI usage for manual probes: node scripts/web-smoke-server.mjs <root> [port]
if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2];
  const port = process.argv[3] ? Number(process.argv[3]) : 8813;
  if (!root) {
    console.error("usage: web-smoke-server.mjs <packaged-root> [port]");
    process.exit(2);
  }
  const handle = await startWebSmokeServer({ root, port });
  console.log(JSON.stringify({ url: handle.url, csp: handle.csp, inlineHashes: handle.inlineHashes, inlineScripts: handle.inlineScripts }, null, 2));
}
