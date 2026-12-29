/**
 * Local loopback static server for the showcase site and its NSH web player.
 *
 * Serves precompressed `.br` / `.gz` siblings when the browser accepts them.
 * Usage: bun website/serve.ts   (PORT env overrides default 4321)
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
export const DEFAULT_SITE_DIR = path.join(ROOT, "lab-artifacts/showcase-site");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};

export function acceptsEncoding(header: string, coding: string): boolean {
  for (const part of header.split(",")) {
    const segments = part.trim().toLowerCase().split(";");
    if (segments[0].trim() !== coding) continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param);
      if (match) q = Number(match[1]);
    }
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

export function safeResolve(baseDir: string, relUrlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relUrlPath);
  } catch {
    return null; // malformed percent-encoding
  }
  if (decoded.includes("\0")) return null;
  const clean = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.join(baseDir, clean);
  const resolved = path.resolve(full);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) return null;
  if (fs.existsSync(resolved)) {
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(resolved);
    if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) return null;
  }
  return resolved;
}

function fileResponse(filePath: string, acceptEncoding: string, extraHeaders?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    "Content-Type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
    Vary: "Accept-Encoding",
    ...(extraHeaders ?? {}),
  };
  // Prefer precompressed assets when present and accepted (respecting q=0).
  if (acceptsEncoding(acceptEncoding, "br") && fs.existsSync(filePath + ".br")) {
    headers["Content-Encoding"] = "br";
    return new Response(Bun.file(filePath + ".br"), { headers });
  }
  if (acceptsEncoding(acceptEncoding, "gzip") && fs.existsSync(filePath + ".gz")) {
    headers["Content-Encoding"] = "gzip";
    return new Response(Bun.file(filePath + ".gz"), { headers });
  }
  return new Response(Bun.file(filePath), { headers });
}

export function createSiteServer(options?: { port?: number; directory?: string }) {
  const baseDir = path.resolve(options?.directory ?? DEFAULT_SITE_DIR);
  const port = options?.port ?? Number(process.env.PORT ?? 4321);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req) {
      const url = new URL(req.url);
      const rel = url.pathname;
      if (rel === "/player") {
        return Response.redirect("/player/" + url.search, 301);
      }
      let target = safeResolve(baseDir, rel);
      if (target === null) return new Response("Forbidden", { status: 403 });
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        const idx = path.join(target, "index.html");
        if (fs.existsSync(idx)) {
          return fileResponse(idx, req.headers.get("accept-encoding") ?? "", {
            "Content-Security-Policy": "frame-ancestors 'self'",
          });
        }
      }
      if (!fs.existsSync(target)) {
        if (!path.extname(rel) && fs.existsSync(target + ".html")) target = target + ".html";
        else if (!rel.endsWith("/") && fs.existsSync(path.join(target, "index.html"))) {
          return Response.redirect(rel + "/" + url.search, 301);
        }
      }
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        const extra: Record<string, string> = {};
        if (target.endsWith("index.html")) {
          // Allow same-origin framing for the player iframe; player's own
          // connect-src meta CSP from nsh.json remains active.
          extra["Content-Security-Policy"] = "frame-ancestors 'self'";
        }
        return fileResponse(target, req.headers.get("accept-encoding") ?? "", extra);
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return server;
}

if (import.meta.main) {
  const server = createSiteServer();
  console.log(`nsh-intelligent-ui showcase: ${server.url.href} (player at /player/)`);
}
