# macOS Native Window & Packaged-App Verification (IU-043)

Issue: #30 · Scope: SPEC §8.4 L3 (real macOS window/package), §4.3 hardening &
capabilities, §8.2 lab host. Platform: macOS desktop (AppKit) only; Web is
covered separately.

## Environment

| Item | Value |
|---|---|
| OS | macOS 27.3 (build 26C62), Apple Silicon (`arm64`) |
| NSH | `nsh 0.10.1 (b799cb0)` |
| Components | `web`, `ios`, `android`, `macos-linker` installed |
| Bun | 1.5.0 |
| Gateway | `bun server/gateway.ts` started from the worktree root (`/private/tmp/iui-wt-30`) so Bun auto-loads `.env.local`; per-port override `GATEWAY_PORT=8797` only (no `MAGPIE_*` overrides) |
| Gateway URL | `http://127.0.0.1:8797` (verification gateway); lab default URL stays `http://127.0.0.1:8788` |
| Dev session port | `8796` (dedicated; does not touch other sessions on 8788/8790+) |

No files under `src/`, `lab/app/`, `server/`, `lab/nsh.json` or
`lab/nsh.restricted.json` were modified by this verification. Added files:
`scripts/macos-verify.sh`, `scripts/qa/macos-attach.test.tsx`,
`lab/package-probe.tsx`, `docs/qa/macos.md`, and five curated screenshots in
`docs/qa/screens/macos-*.png`.

## Modes used (headless vs normal)

| Run | Mode | Why |
|---|---|---|
| `bash scripts/macos-verify.sh` steps 1–3 (`nsh run` + `nsh test --attach`) | **Normal / real window** | Live AppKit window flows + screenshots (required by IU-043) |
| `bash scripts/macos-verify.sh` step 4 (`nsh test App.test.tsx --target macos`) | **Normal / real AppKit host** (hardened) | Proves the lab skeleton boots on the real AppKit host under hardening |
| `bash scripts/macos-verify.sh` steps 5–8 (packaged `.app` launches, `screencapture`) | **Normal / standalone packaged apps** | Packaging hardening/capability/launch acceptance |
| `bash scripts/dev-check.sh` | **Headless** | `audit-no-eval`, `nsh check`, `nsh build`, hardened headless `nsh test`, host-demo, `bun test server` |
| Manual `nsh test` attach iterations during development | Normal (attach) | Same flows as step 3 |

All gateway / tool processes were started with the worktree root as cwd
(`/private/tmp/iui-wt-30`) so `.env.local` (gitignored symlink) is auto-loaded
by Bun. No secret values were read, printed, copied or committed.

## Repeatable script

```sh
cd /private/tmp/iui-wt-30
bash scripts/macos-verify.sh
```

Result: **exit 0**, wall time **49.4 s** on the cached runner (see the cold
runner note under Limitations). Logs and full-resolution artifacts are written
to `lab-artifacts/macos/` (gitignored); the script never commits `.app`
bundles.

What it does (all with `set -euo pipefail` and traps on EXIT/INT/TERM):

1. Verifies ports 8796/8797 are free and `lab/nsh.json` matches HEAD.
2. Starts the loopback gateway on `127.0.0.1:8797` (`GATEWAY_PORT=8797`),
   checks `/health` (`iui-local-gateway`) and `/models` (23 models in the
   recorded run).
3. Starts `cd lab && nsh run App.tsx --port 8796 --trace` in the background,
   waits for `• macOS (...) connected, build 1`.
4. Copies `scripts/qa/macos-attach.test.tsx` to `lab/__macos_attach.test.tsx`
   for the run, executes
   `cd lab && nsh test __macos_attach.test.tsx --attach=8796`, and removes the
   temporary test file immediately (also in the trap). Default headless
   `nsh test` never sees an attach-only test.
5. Stops the dev session and its child host process tree (only the recorded
   PIDs/descendants), waits until port 8796 is free, and summarizes the
   dev-window `--trace` commit lines.
6. Runs `cd lab && nsh test App.test.tsx --target macos` (real AppKit host,
   hardened).
7. Packages `lab/App.tsx` with the restricted manifest: copies
   `lab/nsh.restricted.json` over `lab/nsh.json` with a byte-for-byte backup,
   runs `nsh package lab/App.tsx --target macos --sign - --out /private/tmp/iui-pkg-main`,
   restores `lab/nsh.json` immediately, and asserts the restored SHA-256 equals
   the original. Repeats for `lab/package-probe.tsx` to
   `/private/tmp/iui-pkg-probe`.
8. Verifies both bundles: `capabilities.json` (loopback-only hosts, no
   wildcard, no webview, empty host capability), ad hoc `codesign -dv` +
   `codesign --verify --deep --strict`, JSON secret/.env scan.
9. Launches the packaged main binary directly, checks it survives > 5 s, reads
   the window bounds through System Events and captures the window region with
   `screencapture -x -R`.
10. Launches the packaged probe binary directly, waits up to 45 s for the
    `IUI_PROBE_RESULT` line on stdout/stderr (gateway `/honey/package-probe`
    honeypot POST is a second capture channel), captures its window, asserts
    all five booleans plus `deniedCode == "ERR_ACCESS_DENIED"` and
    `gatewayPort == 8797`.
11. Curates five screenshots into `docs/qa/screens/macos-*.png` (each resized
    below 200 KiB (204,800 bytes) and checked for a PNG signature) and verifies `lab/nsh.json`
    is unchanged and no attach test file remains in `lab/`.

Traps kill only PIDs the script spawned (recursively via `pgrep -P`) and
restore `lab/nsh.json` / remove the temporary attach test on any exit path.

## 1. Dev AppKit window + `nsh test --attach`

Command (run from `lab/`):

```sh
nsh run App.tsx --port 8796 --trace &
cp ../scripts/qa/macos-attach.test.tsx __macos_attach.test.tsx
nsh test __macos_attach.test.tsx --attach=8796
rm -f __macos_attach.test.tsx
```

Exact observed output (`lab-artifacts/macos/attach-test.log`):

```
→ attached to macOS (wadeMacBook-Air) (the development session on port 8796)
ATTACH_WINDOW content=1200x800 scale=2 focused=false visible=true
ATTACH_SLIDER value=4 flour=240g
ATTACH_QUIZ typed=Ada checkbox=true submitted=true
ATTACH_DEBUG width=320 sections=Raw text,Diagnostics,Logic and budgets
ATTACH_THEME light=#ffffffff dark=#0a0a0aff
ATTACH_GATEWAY url=http://127.0.0.1:8797 modelsStatus=Gateway models
ATTACH_GATEWAY_STREAM outcome=done assistant=3 texts=89
✓ __macos_attach.test.tsx › macOS live window (attach): scenarios, Direct + gateway flows, controls, debug, theme, layout, screenshots (17.6s)
✓ 1 test: 1 passed, 0 failed (17.6s)
```

`open("./App.tsx")` takes no options under `--attach`; the running window is
driven as-is and keeps running after the test.

Flows verified in the live AppKit window (all through real AppKit input via
the attach host, not headless):

- **Layout bounds**: `id:lab-root` = 1200×800 at (0,0), matching
  `app.window("main").state().contentBounds` (1200×800, scale factor 2);
  header, sidebar (240 pt) and center are inside root and not clipped;
  header height < root height.
- **Scenario sidebar press**: pressed `label:Scenario: Bagel recipe scaling`
  and verified the Prompt input value contains `bagel recipe`.
- **Direct mode streamed UI**: pressed `Direct mode` (footer shows
  `Direct demo mode`), pressed `Send`, waited for the bound Slider
  (`label:Bagels`) and `Flour needed: 180 g`.
- **Slider drag (real AppKit drag)**: `app.drag("label:Bagels", { x: 80 })`
  moved the bound slider from 3 to **4**; `Flour needed: 240 g` followed the
  state; the answer finished with `Done`.
- **Reasoning panel**: expanded (`single bound slider` visible) and collapsed
  again on the newest answer.
- **Quiz form (typing, checkbox, logic submit)**: selected
  `Scenario: Quiz choice form`, pressed `Send`, waited for
  `Answer the questions above.`, typed `Ada` into `label:Your name`
  (value verified `Ada`), pressed `I agree to the quiz rules` (accessibility
  `checked === "true"`), pressed `Submit` and observed
  `Submitted! Thanks for answering.` + `Done`.
- **Debug drawer**: pressed `Debug drawer`, verified `id:lab-debug` is shown
  at 320 pt wide inside root and contains `Raw text`, `Diagnostics`,
  `Logic and budgets`; pressed again and verified it closes.
- **Theme toggle**: in-app `Theme: Light` / `Theme: Dark` toggled the root
  background between `#ffffffff` and `#0a0a0aff`; both states captured.
  (`setColorScheme` in the lab changes only the app appearance, not the
  system setting.)
- **Gateway mode + loopback gateway**: pressed `Gateway mode`, forced the
  status through an invalid URL (`Invalid gateway URL`) to avoid stale
  status, typed `http://127.0.0.1:8797` into `Gateway URL`, and observed
  `Gateway models` with `Models: 23` — the live window fetched `/models` from
  our dedicated loopback gateway (restricted/manifest hosts allow
  `127.0.0.1`).
- **Gateway streaming round-trip**: selected `Plain chit-chat`, pressed
  `Send` in gateway mode, waited for the user bubble and the end of
  streaming; outcome **`done`** (real Magpie model through the local gateway,
  with `.env.local` loaded) and the window stayed responsive. The test
  tolerates an `error` outcome too because upstream model account state is
  environment-dependent (L5); an earlier manual gateway launched before the
  `.env.local` symlink existed returned upstream HTTP 401 and the UI showed a
  clean `Error` status without crashing.

### Dev-window `--trace` observations (informational, not a budget gate)

`nsh run --trace` logged commit timings for the live window while the attach
flow ran (`lab-artifacts/macos/trace-summary.txt`):

```
dev-window --trace commits: count=169 median=57.0us p95=3152.0us max=22732.0us max_ops=624
```

First frame was reported as `eval 22447µs, total 75489µs` under heavy
machine load (load average ~150 from unrelated builds); the first commit
(624 ops, 616 mount items, 125 nodes) was 21.3 ms. These are observational
dev-window numbers only; the deterministic headless 4 KB streaming budget
evidence remains `docs/qa/perf-baseline.md` (median ~0.33–0.35 ms, p95
~0.58–0.63 ms).

## 2. Real AppKit host test (hardened)

```sh
cd lab && nsh test App.test.tsx --target macos
```

```
✓ App.test.tsx › lab skeleton boots (1.4s)
✓ 1 test: 1 passed, 0 failed (1.4s)
```

This runs the hardened test host against the real macOS AppKit host (normal
mode, no `--headless`), complementing the headless 268-test suite.

## 3. Packaged macOS builds (release / hardened, restricted manifest)

Packaging commands (run from the repo root; `lab/nsh.restricted.json` is
swapped in only for the package invocation and restored immediately):

```sh
# lab/nsh.json backed up byte-for-byte, lab/nsh.restricted.json copied over it
nsh package lab/App.tsx --target macos --sign - --out /private/tmp/iui-pkg-main
nsh package lab/package-probe.tsx --target macos --sign - --out /private/tmp/iui-pkg-probe
# lab/nsh.json restored; SHA-256 verified equal to the pre-run value
```

Output bundles:

```
/private/tmp/iui-pkg-main/Intelligent UI Lab (Restricted).app
  Contents/MacOS/IntelligentUILabRestricted   (Mach-O 64-bit executable arm64)
  Contents/Resources/nsh/app.json
  Contents/Resources/nsh/capabilities.json
  Contents/Resources/nsh/bundle.nshc
  Contents/Info.plist
/private/tmp/iui-pkg-probe/Intelligent UI Lab (Restricted).app
  (same layout, probe bundle)
```

### `capabilities.json` (both bundles, identical)

```json
{"network":{"hosts":["127.0.0.1","localhost"],"http":[]},"process":{"execute":[],"exit":false,"env":[]},"fs":{"read":[],"write":[]},"statusBar":false,"clipboard":false,"picker":false,"openUrl":{"schemes":["https"]}}
```

- `network.hosts` is exactly `["127.0.0.1", "localhost"]` — no wildcard, no
  external host.
- `webview` is absent (not granted); `host` is absent (nothing granted);
  `process.execute`, `process.env`, `fs.read`/`fs.write` are empty;
  `statusBar`, `clipboard`, `picker` are `false`; `openUrl` allows only
  `https`.
- Compared with the source `lab/nsh.restricted.json` (`network.hosts:
  ["127.0.0.1","localhost"]`, `openUrl.schemes: ["https"]`, `host: []`), the
  generated file is stricter/expanded by NSH: it adds empty `network.http`,
  `process`, `fs` and explicit `false` capability flags, and omits empty
  `host`/`webview`.
- Secret scan: 2 JSON files (`app.json`, `capabilities.json`) parsed in each
  bundle; no secret-like keys/values (`api_key`, `secret`, `token`,
  `password`, `authorization`, `Bearer `, `sk-`), no `.env*` files.

### Code signature (both bundles)

```
Identifier=io.github.wade11s.intelligentuilab
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=60635 flags=0x2(adhoc) ...
Signature=adhoc
TeamIdentifier=not set
```

`codesign --verify --deep --strict` exits 0 for both bundles. Ad hoc signed
(`--sign -`) as required; no keychain/identity prompts.

## 4. Standalone packaged-app launch

### Main lab app (`/private/tmp/iui-pkg-main`)

Launched the packaged binary directly (not `nsh run`, no dev server):

```
PID ELAPSED    RSS COMMAND
85333   00:06  92928 /private/tmp/iui-pkg-main/Intelligent UI Lab (Restricted).app/Contents/MacOS/IntelligentUILabRestricted
packaged main app survived 6s (pid 85333)
window bounds (pid 85333): 135,64,1200,832
lab-artifacts/macos/pkg-main.png: PNG image data, 2400 x 1664, 8-bit/color RGBA
```

- Process stayed alive > 5 s (`kill -0` succeeded at 6 s), no crash, no dev
  server connection.
- Window appeared at 1200×832 outer (1200×800 content, same as dev default);
  screenshot shows the full lab UI (header, sidebar scenarios, model status,
  composer, dark system theme), visually matching the dev window.
- The screenshot shows `Models: 23` / `Gateway models` because the lab's
  default Gateway URL is `http://127.0.0.1:8788` and a loopback gateway from
  the main worktree was listening on 8788 during capture. The packaged app is
  restricted to loopback hosts; if 8788 is absent it falls back to the
  fallback model list without crashing. The dedicated verification gateway
  on 8797 is proven by the packaged probe (below) and the dev attach flow.

### Probe app (`/private/tmp/iui-pkg-probe`)

`lab/package-probe.tsx` (not `*.test.tsx`, so default `nsh test` ignores it)
runs five checks on mount, renders PASS/FAIL rows plus an
`<IntelligentAnswer>` sample (`<Stat label="N" value={2 + 2} />`), logs one
machine-readable line via `console.log`, and posts the same JSON to the
gateway honeypot as a second capture channel.

Captured stdout/stderr line (`lab-artifacts/macos/pkg-probe-run.log`; NSH
prefixes packaged console output with `INFO js: `):

```
INFO js: IUI_PROBE_RESULT {"hardeningEvalRemoved":true,"hardeningFunctionBlocked":true,"libraryLoadsAndWorks":true,"loopbackGatewayReachable":true,"nonAllowlistedNetworkBlocked":true,"checks":[{"name":"hardeningEvalRemoved","pass":true,"detail":"typeof eval = undefined"},{"name":"hardeningFunctionBlocked","pass":true,"detail":"TypeError: the Function constructor is disabled: nsh runs no code from strings (development builds allow it)"},{"name":"libraryLoadsAndWorks","pass":true,"detail":"checkAnswer valid=true nodes=1 plans=1 diagnostics=0 answerDiagnostics=0"},{"name":"loopbackGatewayReachable","pass":true,"detail":"port=8797 models=23"},{"name":"nonAllowlistedNetworkBlocked","pass":true,"detail":"code=ERR_ACCESS_DENIED message=Network request failed: fetch GET https://api.open-meteo.com/v1/forecast?latitude=47.6&longitude=-122.3&current=temperature_2m is not granted: add `api.open-meteo.com` to capabilities.network in nsh.json"}],"details":{"evalType":"undefined","functionBlockedError":"TypeError: the Function constructor is disabled: nsh runs no code from strings (development builds allow it)","library":{"checkValid":true,"nodes":1,"plans":1,"diagnostics":0,"answerDiagnostics":0,"statsValid":true,"error":""},"gatewayPort":8797,"gatewayModelsStatus":200,"gatewayModelsCount":23,"gatewayError":"","deniedCode":"ERR_ACCESS_DENIED","deniedMessage":"Network request failed: fetch GET https://api.open-meteo.com/v1/forecast?latitude=47.6&longitude=-122.3&current=temperature_2m is not granted: add `api.open-meteo.com` to capabilities.network in nsh.json","deniedPermission":"network","deniedResource":"https://api.open-meteo.com/v1/forecast?latitude=47.6&longitude=-122.3&current=temperature_2m"},"completedAt":"2026-12-25T19:33:03.323Z"}
```

Parsed verdict (`lab-artifacts/macos/probe-result.json`):

| Check | Result | Evidence |
|---|---|---|
| `hardeningEvalRemoved` | **true** | `typeof eval = undefined` |
| `hardeningFunctionBlocked` | **true** | `TypeError: the Function constructor is disabled: nsh runs no code from strings (development builds allow it)` |
| `libraryLoadsAndWorks` | **true** | `checkAnswer valid=true nodes=1 plans=1 diagnostics=0 answerDiagnostics=0`; `<IntelligentAnswer>` rendered `N 4` in the packaged window |
| `loopbackGatewayReachable` | **true** | `gatewayPort=8797`, `GET /health` identified `iui-local-gateway`, `GET /models` HTTP 200 with 23 models |
| `nonAllowlistedNetworkBlocked` | **true** | `code=ERR_ACCESS_DENIED`, `permission=network`, `resource=https://api.open-meteo.com/v1/forecast?...` (host not in restricted allowlist) |

- Probe result channel: **stdout** (the `INFO js: IUI_PROBE_RESULT ...` line
  was captured within the 45 s wait). The gateway honeypot also recorded the
  `POST /honey/package-probe` body (`lab-artifacts/macos/honey.log`,
  `/__honeypot` fallback implemented in the script).
- Probe window screenshot shows all five rows `PASS`, `ALL CHECKS PASSED`, and
  the library sample rendered as `Hello from the packaged probe.` with a
  `Stat` card showing `N` / `4`.

## 5. Dev vs packaged parity, theme, scale

- **Same UI/layout**: dev window (attach, 1200×800 content) and packaged main
  window (1200×800 content) show the same header (`Scenarios`, `Intelligent UI
  Lab`, `Protocol iui/1`, `Gateway`/`Direct`, `Theme`, `Debug`), same sidebar
  scenarios, model row and composer, with identical spacing, typography and
  token surfaces.
- **Theme**: dev window toggled via the in-app button between `Theme: Light`
  (`#ffffffff` root background) and `Theme: Dark` (`#0a0a0aff`); screenshots
  captured for both. Packaged main/probe ran in the system dark scheme and
  rendered the same dark tokens; the probe's `Stat` card used the same
  card/border/foreground tokens as in dev. (Packaged apps cannot be attached
  to for an in-app light toggle; light/dark switching is verified in the dev
  live window and by headless tests.)
- **Scale/window**: real AppKit host reported `scaleFactor=2` (Retina) and
  content 1200×800; root layout measured exactly 1200×800 and all regions fit
  the content bounds. No separate `fontScale`/window-resize matrix was run on
  macOS (not exposed by the lab app; layout fit is asserted at the default
  1200×800 desktop window, while phone/desktop reflow is covered by the Web
  headless matrix in `docs/qa/checklist.md`).
- **No dev-only dependency**: the packaged main `.app` runs with no dev server
  (`bundle.nshc` in Resources, binary launched directly), and the packaged
  probe proves the library and `<IntelligentAnswer>` work under release
  hardening and restricted capabilities.

## 6. `screencapture` / TCC status

- Screen Recording permission is **available** in this environment:
  `screencapture -x` produced a valid full-screen PNG (2940×1912) in an early
  probe, and all packaged-window captures succeeded.
- `osascript` / System Events could read window bounds and bring our own
  process window to the front (`window bounds (pid ...): 135,64,1200,832`);
  no TCC failure occurred.
- Curated screenshots use `screencapture -x -R x,y,w,h` cropped to the app
  window (or NSH's own `app.screenshot` for the dev attach window), so no
  unrelated desktop content is committed. Full-resolution originals remain in
  `lab-artifacts/macos/` (gitignored).

## 7. Screenshot index (`docs/qa/screens/`)

All files verified as PNG (`file`) and < 200 KiB (204,800 bytes):

| File | Size | Dimensions | Contents |
|---|---:|---|---|
| `macos-dev-light.png` | 154 KB (157,780 B) | 1200×800 | Live dev AppKit window (attach), **light** theme via in-app toggle: Quiz choice form streamed in Direct mode, Input typed `Ada`, Checkbox checked, Submit pressed, `Submitted! Thanks for answering.`, header/sidebar/composer |
| `macos-dev-dark.png` | 195 KB (200,188 B) | 1200×800 | Same live dev window in **dark** theme; identical layout/tokens |
| `macos-dev-bagel.png` | 183 KB (188,201 B) | 1100×733 | Live dev window (dark), Bagel recipe scaling Direct-mode answer with bound Slider dragged to 4: `Flour needed: 240 g`, `Water: 144 g` |
| `macos-packaged-main.png` | 161 KB (165,161 B) | 1200×832 | Standalone packaged main `.app` (restricted capabilities, ad hoc signed), system dark theme, full lab UI with `Models: 23` / `Gateway models` |
| `macos-packaged-probe.png` | 186 KB (190,493 B) | 1400×970 | Standalone packaged probe `.app` (restricted): five `PASS` rows (`hardeningEvalRemoved`, `hardeningFunctionBlocked`, `libraryLoadsAndWorks`, `loopbackGatewayReachable`, `nonAllowlistedNetworkBlocked`), `ALL CHECKS PASSED`, library render `Hello from the packaged probe.` + `Stat` `N 4` |

Full-resolution originals (not committed): `lab-artifacts/macos/attach-*.png`,
`pkg-main.png`, `pkg-probe.png`.

## 8. Final state & gates

- `bash scripts/dev-check.sh`: **exit 0** — `audit-no-eval: ok`; `nsh check`
  (lab) 0 errors/0 warnings; `nsh build` clean; hardened headless `nsh test`
  **268 tests: 268 passed, 0 failed**; host-demo 2 passed; `bun test server`
  137 pass / 3 skip (live-only tests) / 0 fail.
- `git diff lab/nsh.json` is **empty**; `lab/nsh.json` matches HEAD.
- No `lab/__macos_attach.test.tsx` (or any attach test) remains in `lab/`;
  default headless `nsh test` is unaffected.
- No `nsh run`, `nsh-macos-host`, packaged `.app` binary, or verification
  gateway process from this work remains running (ports 8796/8797 free).
- No commit/push performed by this worker (orchestrator owns git).

## 9. Limitations / deviations

1. **Cold packaging compiles the release macOS runner.** The first
   `nsh package --target macos` in this worktree compiled the
   `nsh-app--macos-app` runner via cargo (`nsh-core`, `nsh-base`,
   `nsh-engine`, `nsh-platform-apple`, `nsh-platform-macos`, ...); under
   heavy concurrent machine load (load average ~150) it took **13m 45s**.
   After that the runner is cached (`lab/.nsh/rust/target/runner` + shared
   cargo target) and each `nsh package` completes in ~0.2–1 s, so the full
   script runs in ~50 s. A cold machine may exceed 10 minutes for the first
   packaging step.
2. **Packaged main app default gateway URL** is `127.0.0.1:8788` (lab
   default). During capture another loopback gateway was listening on 8788;
   the dedicated verification gateway on 8797 is exercised by the attach flow
   and the packaged probe (which explicitly asserts `gatewayPort=8797` and
   `/models` 200). If 8788 is absent the app falls back to the fallback model
   list without crashing.
3. **Upstream model availability is environment-dependent.** A manual gateway
   started before the `.env.local` symlink existed returned upstream HTTP 401
   on `/answer` (UI showed a clean `Error` status and stayed responsive); the
   recorded script run with `.env.local` auto-loaded completed the gateway
   stream (`outcome=done`). The attach test therefore asserts a finished
   gateway round-trip (done or clean error) rather than a specific model text;
   real-model multi-scenario evaluation remains L5 scope.
4. **Packaged app light/dark toggle** was not driven inside the packaged app
   (no attach/test hook for packaged builds); light/dark switching is verified
   in the live dev window and headless tests, and packaged rendering is
   visually inspected in the system dark scheme.
5. **Manual VoiceOver** sign-off remains open (same note as
   `docs/qa/checklist.md`); accessibility tree/role/state assertions passed in
   headless tests and the attach flow used real AppKit controls.
6. `lab/package-probe.tsx` is intentionally not a `*.test.tsx` file, so
   default `nsh test` ignores it; it is only built/packaged by
   `scripts/macos-verify.sh`.
