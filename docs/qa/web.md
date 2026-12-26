# Web Real-Browser QA — IU-042 (Issue #29)

Scope: real Ego Lite (Chromium 2.3.1) browser verification of the packaged Web
target under a strict Content-Security-Policy header, the `nsh run --target web`
dev host, Direct mode scenarios, the loopback gateway, CSP exfiltration blocks,
keyboard focus order and desktop/phone screenshots.

- **Mode**: normal-mode Ego Lite browser automation (packaged static CSP server
  + dev web server + loopback gateway). `bash scripts/dev-check.sh` remains the
  headless gate.
- **Commands**:
  - `bun scripts/web-smoke.mjs` — normal-mode Ego Lite browser run (packaged
    strict-CSP server + dev server + gateway); exit `0`.
  - `bash scripts/dev-check.sh` — headless gate (audit-no-eval + nsh check/build
    + hardened nsh test + server tests); exit `0`.
- **Last run**: `PASS`, 67 checks, 0 failures, ~37 s (37,247 ms; packaging +
  servers + Ego suite + PNG verification). Full machine-readable output:
  `lab-artifacts/web-smoke-results.json` (gitignored).
- **Scripts**: `scripts/web-smoke.mjs`, `scripts/web-smoke-server.mjs`,
  `scripts/web-smoke-ego.mjs`, `scripts/web-smoke-fixtures.mjs`.

## Strict CSP policy and inline hashes

The packaged site (`nsh package lab/App.tsx --target web --out …`) is served by
`scripts/web-smoke-server.mjs` with uncompressed files and MIME types `.wasm ->
application/wasm`, `.js -> text/javascript`, `.css -> text/css`, `.bin ->
application/octet-stream`, `.png -> image/png`. Every inline `<script>` block in
`index.html` is SHA-256 hashed (UTF-8 bytes of the exact tag body) and listed in
`script-src`; no `'unsafe-eval'` and no `'unsafe-inline'` for scripts.

Exact header sent on every response (current package):

```
default-src 'none';
script-src 'self' 'wasm-unsafe-eval'
  'sha256-5y58nlMQFzSWmjzqN0gBR4YJe2Xt04j55HOe0AqKQbI='
  'sha256-oxLfh7Y7YhsBVbPGxuExVYib/AHyLVX8tNa95ahVi18=';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https://upload.wikimedia.org https://commons.wikimedia.org;
font-src 'self' data:;
connect-src 'self' http://127.0.0.1:8788 ws://127.0.0.1:8788 http://127.0.0.1:8798 ws://127.0.0.1:8798;
manifest-src 'self';
worker-src 'self' blob:;
frame-src 'none';
frame-ancestors 'none';
object-src 'none';
base-uri 'self';
form-action 'self'
```

Plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
`Cache-Control: no-store` on **every** response class: `200`, `204`
(`/favicon.ico`, so Chrome's automatic favicon probe does not log a 404 console
error), `400`, `404` and `405` (`Allow: GET, HEAD`). Verified with a
programmatic fetch check over those five statuses.

Hashes computed: **2 inline script blocks**, both `application/json` data blocks
emitted by NSH (there is no inline executable script or import map in the current
package; `nsh-start`/`nsh-prefetch` are external files):

| Block | Type / id | Bytes | SHA-256 (base64) |
| --- | --- | --- | --- |
| `nsh-fetch` | `application/json` | 43 | `5y58nlMQFzSWmjzqN0gBR4YJe2Xt04j55HOe0AqKQbI=` |
| `nsh-app` | `application/json` | 1551 | `oxLfh7Y7YhsBVbPGxuExVYib/AHyLVX8tNa95ahVi18=` |

Rationale for each allowance:

- `'wasm-unsafe-eval'` is required by Chrome to compile `nsh.<hash>.wasm`
  (`application/wasm`), which the packaged app loads on boot.
- `style-src 'unsafe-inline'` is required because NSH injects inline style
  attributes/sheets for token-driven layout; styles cannot execute JavaScript.
- `img-src` allows only `'self'`, `data:`, `blob:` and the two explicit Wikimedia
  hosts used by the image scenarios — never `*`.
- `connect-src` allows only the static origin (`'self'`) and loopback gateway
  ports. `8788` is the lab's documented default Gateway URL (it requests
  `/models` on boot); `8798` is the dedicated test gateway port. Both are
  loopback-only. (If nothing listens on 8788, Chrome logs a failed-fetch console
  error; the smoke script therefore reuses an existing gateway on 8788 or starts
  its own from the worktree cwd and stops only its own child.)
- The package's `index.html` also carries a meta `connect-src` policy with a
  broader host list. The HTTP header policy is stricter and intersects with it;
  the deliberate evil fetch below is refused by both policies (two security log
  entries) — see evidence.

## Boot: packaged vs dev server

| Target | Result | Evidence |
| --- | --- | --- |
| Packaged static CSP server | **Pass** | title `Intelligent UI Lab`; `Protocol iui/1` + sidebar visible; `nsh.2f306ff147.wasm` loaded with HTTP 200 and MIME `application/wasm`; **0** CSP violations, **0** console errors/exceptions; CSP header observed on the document response. |
| `nsh run lab --target web --port 8811` dev host | **Pass** | App boots in Ego Lite (`Intelligent UI Lab`, `Protocol iui/1`, `Scenarios`); window title stays `nsh dev` (dev host does not set the app title). The dev check also clicks Direct mode and the Bagel scenario (Prompt updates to `Scale a bagel recipe …`) and switches to light theme before the distinct dev capture. **0** console errors / CSP violations / exceptions. Dev server sends **no** `Content-Security-Policy` header (`content-type: text/html; charset=utf-8`, `cache-control: no-cache`) and serves an inline module boot script (9,659 bytes), so the strict policy applies to the packaged static server, not the dev host. |

Note: `nsh package` itself prints the guidance
`under a Content-Security-Policy it needs script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:`.

## Real browser flows

- **Direct mode scenario switching** (real clicks on sidebar items):
  - Two-city weather scenario loads its prompt (`Compare the current weather in
    Seattle and Portland …`).
  - Last eight 5K paces loads its prompt, streams the answer and renders the
    line chart text (`Your last eight 5K runs are trending faster`, `5K pace`,
    axis labels).
  - Draft diff loads its prompt and renders the unified diff (`Here is what
    changed between the two drafts`, `Thursday`).
- **Composer + reasoning** (real keyboard typing + Send click):
  - Typed `Hello from the composer smoke test` into the Prompt textarea, clicked
    Send; answer rendered `Hello! I'm happy to help. …`.
  - Reasoning is collapsed by default and its marker
    (`No comparison, form, diagram or data visualization is needed`) is not in
    the answer container. Expanding the Reasoning panel shows the marker in the
    page while the answer container still does not contain it; collapsing hides
    it again.
- **Theme toggle** (real click):
  - Dark: root bg `rgb(10, 10, 10)`, header bg `rgb(23, 23, 23)`, title color
    `rgb(250, 250, 250)`.
  - Light: root bg `rgb(255, 255, 255)`, header bg `rgb(255, 255, 255)`, title
    color `rgb(10, 10, 10)`.
  - Toggling back restores the dark colors.
- **Bagel Slider during streaming** (Direct mode, real mouse click on the slider
  track while streaming):
  - Before: value `3`, `Streaming…` true, track width `647 px`.
  - Real mouse click at 75 % of the track while streaming (exact final results
    JSON `bagel.clickMs = 102`): value **`9`**, still `Streaming…` true.
  - After stream completion: value **`9`** (not reset to initial `3`); logic
    inline expressions updated to `Flour needed: 540 g` and `Water: 324 g`.
  - Observation: with the Debug drawer closed, the Web build painted the bagel
    answer only when streaming finished (the Slider appeared at streaming end).
    With the real Debug drawer open (which subscribes to the same raw text
    signal), partial streaming repaint worked and the Slider was interactive
    while streaming. The smoke flow opens the Debug drawer with a real click
    before sending the bagel prompt and records this behavior.
- **Canvas + logic custom diagram** (`Sunset simulator primitives`, Direct mode):
  - `<canvas>` in the answer DOM with rect `949 × 220` CSS px and backing store
    `949 × 220` (dpr 1.0); non-empty pixels (`toDataURL` length 12,906, hash
    2704653381); text `Sunset at 40%`.
  - Clicking `Advance time` updates state/logic text to `Sunset at 55%` and
    redraws the canvas (`toDataURL` length 12,726, hash 3124387641).
- **Logic budget failure** (`Failure: logic budget rollback`):
  - Clicking `Run loop` returns in ~100 ms; evaluation stays responsive (~2 ms).
  - Answer shows `No state write committed yet.` (transactional rollback; the
    answer does not contain `State write escaped (unexpected)`).
  - Debug drawer shows `error E_LOGIC_BUDGET — Logic call exceeded step budget
    5000` and `E_LOGIC_BUDGET=1`.
  - Clicking another scenario afterwards immediately updates the Prompt to the
    chit-chat prompt (page did not hang).
- **Gateway mode** (`http://127.0.0.1:8798`, set through the Gateway URL input):
  - Setting the Gateway URL to `http://127.0.0.1:8798` produced a CDP
    `Network.responseReceived` for `http://127.0.0.1:8798/models` with HTTP
    `200` (`application/json`) and reloaded the list (`Models: 23`, status
    `Gateway models`); the check requires that exact 200 response, not just a
    non-zero model count.
  - Sent `Reply with exactly one word: pong`; browser made CORS preflight +
    `POST http://127.0.0.1:8798/answer`; answer completed with `Done` and
    `pong` (real upstream model via `.env.local`). If the provider rejects the
    account, the suite accepts a settled `Error` state as long as the gateway
    transport/UI settle; the observed run completed with `Done`.

## CSP blocking evidence (CDP Log / Network)

Test harness code ran in `page.evaluate` (simulating hostile browser channels,
not model output) after a clean packaged page load:

| Vector | Result | Security log / network evidence |
| --- | --- | --- |
| (a) `new Image()` → `https://evil-csp-block.example.com/pixel.png` | Blocked: `complete=true`, `naturalWidth=0`, not loaded | `Loading the image 'https://evil-csp-block.example.com/pixel.png' violates … "img-src 'self' data: blob: https://upload.wikimedia.org https://commons.wikimedia.org"`. CDP `Network.loadingFailed`: type `Image`, `blockedReason: "csp"`. |
| (b) `fetch('https://evil-csp-block.example.com/x')` | Rejected: `TypeError: Failed to fetch` | `Connecting to 'https://evil-csp-block.example.com/x' violates … "connect-src 'self' http://127.0.0.1:8788 … http://127.0.0.1:8798 …"` (plus the package meta policy) and `Fetch API cannot load … Refused to connect because it violates the document's Content Security Policy.` |
| (c) appended `<iframe src="https://evil-csp-block.example.com/">` | Blocked: `iframe.contentDocument === null` | `Framing 'https://evil-csp-block.example.com/' violates … "frame-src 'none'". The request has been blocked.` CDP `Network.loadingFailed`: type `Document`, `errorText: "net::ERR_BLOCKED_BY_CSP"`. |
| (d) appended inline `<script>globalThis.__iuiEvil = 1</script>` | Blocked: `typeof globalThis.__iuiEvil === "undefined"` | `Executing inline script violates … 'script-src 'self' 'wasm-unsafe-eval' 'sha256-5y58nl…' 'sha256-oxLfh…''` (Chrome also reports the hash a nonce/hash would need: `sha256-meg6P7zr5CT89AxLk4uUk1JwscSacyEG42iv5P6OLew=`). |

Observed packaged-flow network origins (CDP `Network.requestWillBeSent` across
boot, theme, keyboard, Direct scenarios, bagel, canvas, budget, gateway and the
deliberate probe page):

```
["http://127.0.0.1:<static-server-port>", "http://127.0.0.1:8788", "http://127.0.0.1:8798"]
```

All are in the declared allowlist (`'self'`, default loopback gateway 8788,
test gateway 8798); `unexpectedOrigins` is empty. Performance resource entries
on the packaged page list only the static origin. The deliberate evil probe
produced `https://evil-csp-block.example.com` as a blocked attempt only (not in
the normal-flow origins). Normal packaged flows had **0** CSP violations, **0**
unhandled console errors and **0** exceptions.

## Keyboard / accessibility findings

Tab order from a fresh packaged page (10 real `Tab` presses, 1280×860):

```
1 Toggle scenarios (button)
2 Gateway mode (button)
3 Direct mode (button)
4 Toggle theme (button)
5 Debug drawer (button)
6 Gateway URL (textbox)
7 Model (combobox)
8 Refresh models (button)
9 Scenario: Two-city weather comparison (button)
10 Scenario: Bagel recipe scaling (button)
```

- Order follows the visible header/controls/sidebar order; no focus traps.
- Visible focus indicator: 9 of 10 focused controls expose a computed
  `box-shadow` ring (~2 px, e.g. `rgb(115, 115, 115) 0px 0px 0px 2px` on the
  Model combobox and buttons; some transition samples read ~1.86–1.94 px).
  The Gateway URL text input changes border color (`rgb(250, 250, 250)`) without
  a box-shadow ring.
- No horizontal overflow: desktop layout fits 1280 px (`header`/`main` right
  edge 1281 px, `scrollWidth <= innerWidth + 1`); phone 390×844 has
  `innerWidth = 390`, `scrollWidth = 390`, header/main right edge 390 px and the
  sidebar is hidden at narrow width.

## Screenshot index (`docs/qa/screens/`)

| File | Dimensions | Size | Content |
| --- | --- | --- | --- |
| `web-desktop-light.png` | 1280×860 | 122,491 B | Packaged app, desktop, light theme |
| `web-desktop-dark.png` | 1280×860 | 124,080 B | Packaged app, desktop, dark theme |
| `web-phone-light.png` | 390×844 | 46,503 B | Packaged app, phone width, light theme |
| `web-phone-dark.png` | 390×844 | 46,806 B | Packaged app, phone width, dark theme |
| `web-canvas-logic.png` | 1280×860 | 140,335 B | Sunset Box/Text/Canvas + logic scenario at 55 % |
| `web-focus.png` | 1280×860 | 124,564 B | Keyboard focus ring on the Model combobox |
| `web-budget-debug.png` | 1280×860 | 224,627 B | Logic-budget failure preset + Debug drawer |
| `web-dev-server.png` | 1280×860 | 143,383 B | Dev server (`nsh run --target web`) boot, light theme, Direct mode + Bagel scenario selected (distinct SHA-256 from all packaged shots) |

All files are valid PNGs, verified by signature + IHDR dimensions + size
(`< 250 KB`); all 8 SHA-256 hashes are distinct. Captures are staged under
`lab-artifacts/web-smoke/screens/` and copied into `docs/qa/screens/` only after
every capture succeeds (a failed run leaves prior curated screenshots intact).

> Note (post-IU-042): the lab shell was later refreshed with the Showcase view
> and graphite/citrus theme; see `lab-showcase-light.png` and
> `lab-showcase-dark.png` in `docs/qa/screens/`. The `web-*.png` captures above
> remain the IU-042 packaged-Web QA evidence at the time of that run.

## Harness notes and findings for the lab / NSH (not edited by this worker)

1. **Streaming repaint with Debug drawer**: in the packaged Web build, the
   Direct-mode bagel answer only repainted incrementally while the Debug drawer
   was open; with the drawer closed the Slider appeared at streaming completion.
   This is recorded rather than worked around in app code.
2. **Long gateway streaming console log**: with a long streamed gateway answer
   (chit-chat scenario), the NSH List runtime logged `[nsh] a kept row is gone`
   repeatedly as a `console.error`. The gateway smoke uses a short prompt
   (`Reply with exactly one word: pong`) and asserts zero console errors; the
   long-answer log is reported here for follow-up.
3. **Dev server title**: `nsh run --target web` leaves `document.title` as
   `nsh dev` (packaged sets `Intelligent UI Lab`); the app UI itself boots
   normally.
4. **Ego Lite viewport quirk**: Ego's browser has a 2/3 page zoom. The suite sets
   `Emulation.setDeviceMetricsOverride` with `deviceScaleFactor: 1.5` and
   override `ceil(desired * 2/3)` so CSS layout is 1280×860 / 390×844 at dpr 1.0.
   Raw captures are 1281×861 (desktop) and 390×845 (phone); all 8 are cropped by
   the extra 1 px row/column to exact 1280×860 / 390×844 with macOS `sips`
   (recorded as `cropped: true` with `rawWidth`/`rawHeight` in the meta checks).
   Ego is brought to the front (`osascript … activate`) before
   `Page.captureScreenshot` so the compositor produces a frame; an occluded
   window defers frames and a CDP capture timeout stalls native input.
5. **Gateway port 8788**: the lab's default Gateway URL is `http://127.0.0.1:8788`
   and it fetches `/models` on mount. The smoke script reuses an existing gateway
   there or starts its own from the worktree cwd (`.env.local` auto-loaded) and
   stops only its own child; the dedicated gateway-mode test uses `8798`.
6. **Process management**: gateway children, dev server child process groups and
   the static server are stopped in `finally`; `stopManaged` always signals the
   detached process group (`-pid`) with SIGTERM, waits for the group to exit and
   escalates SIGKILL even when the spawned leader already exited (verified with a
   detached wrapper test). The Ego TaskSpace is closed with `task.finish({ keep: [] })`
   and `task.finish` also runs on script errors.
7. **`.env.local`**: gateway processes are started with cwd `/private/tmp/iui-wt-29`
   so Bun loads the worktree's `.env.local`; only `GATEWAY_PORT`,
   `GATEWAY_TRACE_DIR` and `HONEY_LOG_PATH` are overridden, never `MAGPIE_*` or
   `TINYFISH_API_KEY`. No `.env.local` contents are read or logged.
