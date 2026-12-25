# TSX Artifact Escape Hatch (Future / M5, Issue #27 / IU-052)

Status: the **Web cross-origin iframe branch** is implemented and verified with
Ego Lite. The issue accepts either a native Rust `AppView` or a Web cross-origin
iframe; this change implements the Web branch. The native `AppView` route is
documented below but not implemented here.

Scope: a model emits a standalone NSH TSX artifact. It is compiled to
`bundle.js` only (never bytecode), packaged as a static Web site, and loaded in
a separate cookie-less cross-origin iframe under a strict CSP. The outer host
TSX is compiled once by `nsh package`; streaming updates travel over an
origin-validated `postMessage` / `host` bridge and update artifact signals
without reloading the bundle or the iframe.

## Architecture

```text
outer host TSX (examples/tsx-artifact/App.tsx, compiled once by nsh package)
  ├─ host.js (nsh.json web.host) ── POST /api/artifacts ──► artifact server (127.0.0.1:8792)
  │                                                           ├─ compileTsxArtifact  → bundle.js ONLY
  │                                                           ├─ packageTsxArtifact  → static site
  │                                                           └─ /artifact/:id/...   → strict CSP, no cookies
  └─ <iframe sandbox="allow-scripts allow-same-origin"
              src="http://127.0.0.1:8792/artifact/:id/">
        └─ packaged artifact page (artifact origin)
              ├─ bridge-host.js (artifact web.host) validates parent origin/source
              └─ artifact TSX uses host.on("iui:message") / host.call("bridge.send")
```

### Compile pipeline (`server/artifact-compiler.ts`)

- `compileTsxArtifact(tsxSource, { outRoot?, timeoutMs?, maxSourceBytes? })`
  - validates non-empty string and `maxSourceBytes` (default 64 KiB -> sanitized
    error `Artifact source too large`);
  - creates a unique temp directory (`mkdtemp`) with a minimal `nsh.json`
    (`name: "IUI Artifact"`, `id: "io.github.wade11s.iui-artifact"`,
    `version: "0.1.0"`, `build: 1`) and `App.tsx`;
  - runs `nsh build App.tsx --out <tmpBuildOut>` via `Bun.spawn` with an argv
    array (no shell), timeout kill, and bounded 64 KiB stdout/stderr capture;
  - reads **only** `<tmpBuildOut>/bundle.js`, asserts it exists and is
    non-empty, and returns `{ ok: true, bundleJs, bundleBytes, bundleJsBytes,
    warnings, durationMs }`;
  - the compiler source contains **no reference to NSH bytecode output**
    (`bundle.nshc`); it never reads, copies or returns it. A test reads the
    compiler source and asserts that no bytecode filename appears;
  - errors are sanitized and bounded (ANSI stripped, temp directory and
    absolute filesystem paths removed, control characters collapsed, 400-char
    cap) so temp paths never reach clients;
  - the temp source dir is removed in `finally` on every path.
- `packageTsxArtifact(tsxSource, options?)`
  - creates a temp source dir with the same `App.tsx` plus the fixed
    `bridge-host.js` (`web.host`) and `capabilities.host: ["bridge.*"]`;
  - runs `nsh package App.tsx --target web --out <tmpWebOut>`;
  - resolves the packaged site directory (`<out>/IUI Artifact`), returns
    `{ ok, webDir, tempDir, files, warnings, durationMs }` and keeps `webDir`
    for the server to serve. `tempDir` is removed by the server on close or
    eviction (and on package failure).
- `sanitizeArtifactError`, `sha256Hex`, `artifactIdForSource` (first 32 hex
  chars of SHA-256(tsx source)), `isValidArtifactId` (`/^[a-f0-9]{16,64}$/`)
  are exported for the server and tests.

### Artifact server (`server/artifact-server.ts`)

`createArtifactServer({ host?, port?, artifactDir?, maxArtifacts?,
maxBodyBytes?, maxSourceBytes?, timeoutMs?, packageTimeoutMs?, parentOrigin?,
allowWildcardOrigin?, compileTsx?, packageTsx? })` returns
`{ url, host, port, parentOrigin, artifacts, stats, compile(body), close() }`.

Defaults: binds `127.0.0.1` (loopback only), port `0` for the library (CLI
default `8792`), max artifacts `16`, POST body cap `256 KiB`, source cap
`64 KiB`, compile timeout `30 s`, package timeout `60 s`, parent origin
`http://127.0.0.1:8791` (the smoke host origin). A wildcard parent origin `*`
is rejected unless `allowWildcardOrigin: true` is passed explicitly (CLI:
`--allow-wildcard-origin`). When the cache is full, the oldest artifact is
evicted and its temp directory removed.

| Endpoint | Behavior |
| --- | --- |
| `POST /api/artifacts` | Requires `Content-Type: application/json` (else `415`). If an `Origin` header is present it must equal the configured parent origin (else `403`, no CORS header). Body JSON `{ tsx: string }`. Compiles `bundle.js` + packages the Web site, assigns `id = sha256(tsx).slice(0, 32)`, caches by source hash, and coalesces concurrent identical in-flight requests (one compile/package; first response `cached: false`, concurrent waiter `cached: true`). Returns `{ ok: true, id, bundleBytes, bundleJsBytes, warnings, cached, createdAt, packageBytes, artifactUrl }`. Same source twice returns `cached: true` without recompiling. Compile errors return `400 { ok: false, error }`. Body > 256 KiB returns `413`. |
| `GET /api/artifacts/:id` | Metadata `{ ok, id, bundleBytes, bundleJsBytes, warnings, createdAt, packageBytes, artifactUrl }`. Invalid id -> `400`; unknown valid id -> `404`; mismatched `Origin` -> `403`. |
| `GET /artifact/:id` | `302` redirect to `/artifact/:id/`. |
| `GET /artifact/:id/` | Packaged `index.html` with the artifact CSP. |
| `GET /artifact/:id/<path>` | Packaged asset with MIME type (`.html`, `.js`, `.wasm`, `.css`, `.json`, `.png`, `.webmanifest`, `.bin`, default `application/octet-stream`). |
| `GET /health` | `{ ok: true }`. |
| `OPTIONS` | `204` preflight with matching CORS origin, methods `GET, POST, OPTIONS`, headers `Content-Type`; mismatched `Origin` -> `403`; never credentials. |

Path validation rejects `..`, absolute paths, backslashes, NUL bytes, and
bytecode-file extensions (`.nshc`) before touching the filesystem; resolved
paths must stay inside that artifact's `webDir`. Every response carries
`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Cache-Control: no-store`. **No response ever sets `Set-Cookie`.**

Every artifact response carries a CSP computed dynamically from that
artifact's packaged `index.html` (every inline `<script>` block is SHA-256
hashed and listed in `script-src`):

```text
default-src 'none';
script-src 'self' 'wasm-unsafe-eval' 'sha256-...' 'sha256-...';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self' data:;
connect-src 'self';
manifest-src 'self';
worker-src 'self' blob:;
frame-src 'none';
frame-ancestors *;
object-src 'none';
base-uri 'self';
form-action 'none'
```

`frame-ancestors *` allows the host to embed the artifact; the artifact itself
cannot embed frames, run network requests beyond its own origin, or load
objects. Every `/artifact/*` response (including `302`, `400`, `404`, `405`
and `OPTIONS`) carries a CSP; error responses use the same strict default
policy with no inline hashes. `Access-Control-Allow-Origin` is emitted only
when the request `Origin` matches the configured parent origin (never a
reflected arbitrary origin; `*` only when explicitly opted in); credentials
are never allowed.

### Bridge protocol and origin checks (`examples/tsx-artifact/bridge.ts`)

Parent -> iframe (sent with `targetOrigin = artifact origin`, never `*`):

- `{ type: "iui:init", payload? }`
- `{ type: "iui:data", payload? }` (streaming updates; e.g. `{ step, text }`)

Iframe -> parent:

- `{ type: "iui:ready", artifactId?, loadId }`
- `{ type: "iui:ack", count, chars, preview? }`
- `{ type: "iui:error", message }`

The host validates incoming messages with
`event.origin === artifactOrigin && event.source === iframe.contentWindow`
(`isTrustedArtifactMessage(event, expectedOrigin, expectedSource)` rejects
wildcard/opaque origins and missing sources). The artifact-side
`bridge-host.js` only accepts messages whose `event.source === window.parent`
and, for `iui:data`, `event.origin === parentOrigin` (learned from the first
`iui:init`); it only forwards `iui:*` messages back to the parent.

**Implementation note (verified experimentally):** NSH's Web runtime runs TSX
app modules in a hidden iframe realm, so a raw `window.addEventListener` in the
artifact TSX would listen on the hidden realm rather than the visible artifact
page. The compiler therefore supplies a fixed `web.host` module
(`bridge-host.js`) that runs in the visible artifact page and bridges
`window.postMessage` to the official NSH host channel. The artifact TSX uses
`host.on("iui:message", ...)` and `host.call("bridge.send", ...)`; the
protocol and signals stay identical, and the artifact template remains a
standalone NSH TSX app.

### Outer host app (`examples/tsx-artifact/`)

- `App.tsx`: NSH TSX host (semantic theme tokens only) with the prefilled
  artifact source editor, **Compile & Run**, status/bundle/warnings, loadId and
  ack logs, **Stream updates** (5 incremental `{ step, text: "chunk N" }`
  messages), and a preview slot. It is compiled **once** by
  `nsh package --target web`.
- `host.js`: the `web.host` module. Reads the loopback artifact server URL
  (default `http://127.0.0.1:8792`, optional `?artifactServer=` override),
  POSTs `/api/artifacts`, creates
  `<iframe sandbox="allow-scripts allow-same-origin" src="...">` over the
  preview slot, sends init/data with `targetOrigin = artifact origin`,
  validates origin/source on incoming messages, and forwards ready/ack/error to
  the TSX app via `player.hostEvent("artifact:message", ...)`.
- `sample-artifact.ts`: standalone TSX artifact template that displays `loadId`,
  update count, last step, chars and preview, sends ready/ack, and updates
  signals reactively.
- `bridge.ts`: pure typed protocol helpers + `isTrustedArtifactMessage` +
  `normalizeLoopbackArtifactServer`.

## Security model

- **No same-origin `createPlayer` for untrusted code.** The artifact runs only
  in a separate origin: host `http://127.0.0.1:8791`, artifact
  `http://127.0.0.1:8792` (different port = different origin; production should
  use a separate hostname). `sandbox="allow-scripts allow-same-origin"` keeps
  the artifact's own origin for module loading and origin validation while the
  cross-origin boundary stays enforced: `iframe.contentDocument === null` and
  `iframe.contentWindow.document` throws `SecurityError`.
- **Cookie-less origin.** The artifact server never sends `Set-Cookie`; the
  parent fetches with `credentials: "omit"`. The artifact CSP sets
  `connect-src 'self'`, so artifact code cannot exfiltrate data over the
  network; `frame-src 'none'` blocks nested frames; `object-src 'none'`.
- **Strict CSP with computed inline hashes.** Only local scripts, the two NSH
  inline JSON data blocks by SHA-256 hash, and `'wasm-unsafe-eval'` for the NSH
  WASM runtime are allowed. No `'unsafe-eval'` and no inline script execution.
  The host page CSP similarly allows only `frame-src`/`connect-src` to the
  artifact origin.
- **Origin/source validated messages.** Both directions validate
  `event.origin` and `event.source`; `targetOrigin` is always the artifact
  origin, never `*`. The artifact bridge rejects non-`iui:*` outbound types and
  caps outbound message size.
- **Bounded, sanitized compile path.** Argv-only spawn (no shell), 64 KiB
  source cap, 256 KiB request body cap, bounded tool output, timeout kills the
  child process group and drains pipes with a hard post-kill deadline,
  sanitized errors with no temp paths (diagnostic code-frame source lines are
  filtered so offending TSX lines are not echoed), only `bundle.js` read from
  build output, no bytecode files served, path-traversal and `.nshc` requests
  rejected. `POST /api/artifacts` requires JSON `Content-Type` and validates a
  present `Origin` header against the configured parent origin.
- **Note on the sandbox warning.** Chrome logs a warning when an iframe has
  both `allow-scripts` and `allow-same-origin`. It is harmless here because the
  iframe is genuinely cross-origin (different port) and the artifact server
  never sets cookies; the smoke test records this warning separately from CSP
  violations.

## Verification

### Commands

```sh
# Headless server + artifact tests (local nsh CLI, no network)
bun test server
bun test server/artifact.test.ts

# Real browser Ego Lite smoke (packaged host + artifact server + screenshots)
bun scripts/artifact-smoke.mjs

# Full repository gate
bash scripts/dev-check.sh

# Outer host app checks
(cd examples/tsx-artifact && nsh check --format json . && nsh build App.tsx)

# Manual artifact server
bun server/artifact-server.ts --port 8792 --host 127.0.0.1 \
  --parent-origin http://127.0.0.1:8791
```

### Results (last run)

- `bun test server`: **218 pass, 3 skip (live opt-in), 0 fail** across 15 files;
  `server/artifact.test.ts` alone: **27 pass, 0 fail**.
- `bash scripts/dev-check.sh`: exit **0** (audit-no-eval, `nsh check/build`,
  hardened `nsh test`, `bun test server`).
- `bun scripts/artifact-smoke.mjs`: **PASS, 22 checks, 0 failures** (~7.2 s).
  - Compile: `Status: Ready`, `bundle.js: 3870 bytes · package: 10911096 bytes
    · cached: no`, `Warnings: none`.
  - `loadId` before = `load-iqp8qoga`, after = `load-iqp8qoga` (unchanged);
    `ready events: 1 · reloads: none`.
  - Streaming: `Updates acknowledged: 5 · last count: 5 · chars: 35`; ack log
    shows `chunk 1` … `chunk 5`; artifact snapshot shows `Updates: 5`,
    `Preview: chunk 5`, same `Load ID`.
  - Isolation: parent `http://127.0.0.1:8791`, artifact
    `http://127.0.0.1:8792`, `contentDocument: null`,
    `contentWindowDocument: "blocked:SecurityError"`.
  - Network: artifact document requested exactly **1** time (no iframe
    reload); 18 artifact responses, **0 Set-Cookie**; WASM loaded `200
    application/wasm`.
  - Artifact CSP observed: `default-src 'none'; script-src 'self'
    'wasm-unsafe-eval' 'sha256-Oh6oJxsUg++2mkYKqQnFffHTabvouVpBIV3Hwc1B5LU='
    'sha256-bR5JNtvDDKA17UqQ82dOXeLbFgK51thsPcBpReiTuBs='; style-src 'self'
    'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;
    connect-src 'self'; manifest-src 'self'; worker-src 'self' blob:;
    frame-src 'none'; frame-ancestors *; object-src 'none'; base-uri 'self';
    form-action 'none'`.
  - 0 CSP violations, 0 console errors, 0 exceptions.
- `examples/tsx-artifact`: `nsh check` 0 errors / 0 warnings; `nsh build` OK.
- `bash scripts/audit-no-eval.sh`: ok.

### Screenshots (curated, 1280x860, all under 250 KiB)

| File | Bytes | Shows |
| --- | --- | --- |
| `docs/qa/screens/artifact-desktop-before.png` | 129,008 | Host after compile, artifact ready (`Updates: 0`) |
| `docs/qa/screens/artifact-desktop-after.png` | 136,607 | Host after 5 updates (`Updates: 5`, `Preview: chunk 5`, same loadId) |
| `docs/qa/screens/artifact-desktop-light.png` | 133,170 | Light color scheme after updates (same loadId, no reload) |

Full machine-readable output is written to
`lab-artifacts/tsx-artifact-results.json` (gitignored).

## Rust `AppView` branch (documented, not implemented here)

The issue accepts either a native `AppView` or a Web cross-origin iframe. A
native Rust host can reuse the same `bundle.js` produced by
`compileTsxArtifact` without bytecode:

```rust
use nsh_platform_macos::{AppView, Bundle};

let view = AppView::new(/* main thread marker, AppOptions::default() */);
view.load(Bundle::source(std::fs::read_to_string("artifact/bundle.js")?).into());
```

Per the upstream NSH embedding documentation
(https://nsh.dev/docs/embedding.md), `AppView` is available in
`nsh-platform-macos` / `nsh-platform-ios`; `asset_base` can point at the
artifact's assets directory. The same bridge protocol can be mapped to
the host channel (`host.call` / `host.on` or `player.hostEvent` equivalents) so
the outer host stays compiled once and streaming updates remain signal-driven.
This branch is intentionally not implemented in this TSX-only repository
change.

## Limitations

- Temp artifact directories live under the OS temp dir and are cleaned on
  server `close()`, LRU eviction, package failure, and CLI `SIGTERM`; there is
  no persistence or artifact database. A hard `SIGKILL` may leave a temp dir
  behind.
- Max cached artifacts is 16 by default; oldest artifacts are evicted with
  their temp dirs.
- `frame-ancestors *` lets any parent embed the loopback artifact page; the
  server binds `127.0.0.1` and the parent CORS origin is configurable, but a
  production deployment should restrict `frame-ancestors` to the host origin.
- The artifact server is a local reference server (loopback, no auth, no TLS);
  production should front it with its own origin, auth and rate limits.
- The artifact TSX template uses the NSH `host` channel via the supplied
  `web.host` bridge rather than raw `window.addEventListener` (see the
  implementation note above).
- Artifact source is capped at 64 KiB and compile/package timeouts are 30 s /
  60 s; packaging each artifact produces a full static site (~11 MB for the
  demo template), which is cached per source hash. On a cold CI/Web toolchain,
  the first `nsh package --target web` may download the Web runtime and take
  longer than a warm run; tests allow up to 180 s per nsh invocation.
- Native `AppView` loading is documented only, not implemented.
