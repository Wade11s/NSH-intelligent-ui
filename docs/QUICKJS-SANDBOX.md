# Isolated QuickJS Sandbox (`ext/iui-sandbox`)

Opt-in Rust nshm crate that runs model-authored JavaScript in a fresh isolated
QuickJS runtime and exchanges only JSON with TSX.

## Purpose and scope

- This is the **Future escape hatch** tracked by SPEC §2.2 (the planned
  `future/` sandbox nshm), §8.4 (M5 future items do not block P0), and §8.5
  (initial release pure TSX; full sandbox/artifact escape hatch deferred). §9
  confirms the initial release is pure TSX with no Rust crates/nshm; the
  bounded IU-Logic subset (§3.5.1) remains the P0 mechanism, and this crate is
  an opt-in way to run a wider JS subset in a true sandbox.
- The main NSH-intelligent-ui VM stays **pure TSX and hardened** (`src/` still
  has zero `eval` / dynamic code). Nothing in the root library, `lab/`, or the
  existing examples depends on Rust or on this crate.
- `ext/iui-sandbox` is an opt-in nshm crate. An app that wants it lists it in
  `nsh.json` `"dependencies"` by path and imports `Sandbox` from `"iui-sandbox"`.
  The root `nsh.json` is unchanged and remains pure TSX.
- The crate exposes **no host I/O**: no filesystem, network, process, env,
  timers, or host callbacks. Only the JavaScript string `code`, an optional
  JSON `input`, and an optional JSON `options` object cross into QuickJS; only
  a JSON result envelope comes back.

## Architecture

```text
TSX (examples/quickjs-sandbox/App.tsx)
  └─ Sandbox.run(code, inputJson?, optionsJson?)   (nshm module, sync)
       └─ ext/iui-sandbox (Rust)
            ├─ parse options JSON + size caps
            ├─ fresh rquickjs::Runtime + Context per call
            │    ├─ set_memory_limit(bytes)
            │    ├─ set_max_stack_size(256 KiB)
            │    ├─ set_interrupt_handler(time + op quota)
            │    ├─ global `input` = JSON.parse(inputJson) or null
            │    ├─ eval(code) -> completion value
            │    └─ JSON.stringify(completion) -> valueJson
            └─ destroy context + runtime; return JSON envelope
```

- **Fresh runtime per call.** No globals, prototypes, or state survive between
  calls. `globalThis.__leak = 42` in one call is `undefined` in the next.
- **JSON channel only.** `input` is parsed with QuickJS `JSON.parse` and
  assigned as a global; the result is serialized inside QuickJS with
  `JSON.stringify`. `undefined` becomes `null`. Functions, symbols, BigInt and
  circular structures return the runtime error `Result is not JSON-serializable`.
- **No host surface.** No Rust functions or objects are registered into the
  QuickJS context. `fetch`, `require`, `process`, `Deno`, `Bun`, `setTimeout`,
  `setInterval`, `console`, filesystem and network APIs are absent (`typeof` is
  `"undefined"`, asserted by the `host_globals_absent` test).
- **Panic containment.** The whole call runs inside
  `std::panic::catch_unwind(AssertUnwindSafe(..))` and reports `internal`
  `Sandbox execution failed` instead of unwinding across the nshm boundary.
- **Concurrency.** There is no global mutable state; each call owns its runtime
  and can run independently on its own thread.
- **QuickJS binding.** The crate uses the rquickjs 0.15 API through NSH's
  `quickjs-jit` package (`rquickjs = { package = "quickjs-jit", version =
  "=0.15.1", default-features = false, features = ["std"] }`). NSH 0.10.1 links
  `quickjs-jit-sys`, so sharing the same package and version avoids linking a
  second QuickJS C library (and duplicate `JS_*` linker symbols) into the host.
  `std` is the only feature needed; its sys crate ships pre-generated bindings
  and builds the bundled QuickJS C source with `cc`, so bindgen/libclang are not
  required.

## API contract

### TSX signature

```ts
import { Sandbox } from "iui-sandbox";

const raw: string = Sandbox.run(code, inputJson, optionsJson);
```

```ts
Sandbox.run(code: string, inputJson?: string | null, optionsJson?: string | null): string
```

- `inputJson` omitted, `null`, empty, or `"null"` exposes global `input = null`.
- `optionsJson` omitted, `null`, or empty uses the defaults below.
- The call is synchronous and returns a JSON string. It never throws for bad
  model input; failures are encoded in the envelope.

### Return envelope

Deterministic key order:

```json
{
  "ok": true,
  "value": {"doubled": [2, 4, 6], "sum": 12},
  "valueJson": "{\"doubled\":[2,4,6],\"sum\":12}",
  "error": null,
  "stats": {
    "elapsedMs": 0.42,
    "ops": 1,
    "memoryLimitBytes": 8388608,
    "maxOps": 200000,
    "timeLimitMs": 200,
    "outputBytes": 39
  }
}
```

Failure:

```json
{
  "ok": false,
  "value": null,
  "valueJson": "null",
  "error": {"kind": "budget", "message": "Execution budget exceeded"},
  "stats": {
    "elapsedMs": 50.125,
    "ops": 2043,
    "memoryLimitBytes": 8388608,
    "maxOps": 200000,
    "timeLimitMs": 50,
    "outputBytes": 4
  }
}
```

- `value` is the parsed JSON value; `valueJson` is its exact JSON text.
- `outputBytes` is `valueJson.length` in bytes (4 for the error value `"null"`).
- `elapsedMs` is wall time for the whole call (rounded to 3 decimals).
- `ops` is the number of QuickJS interrupt-handler polls (one poll roughly
  every 10,000 bytecode operations), not a bytecode count.
- `error.kind` is one of:
  - `syntax` — JS parse error (`SyntaxError`)
  - `runtime` — uncaught JS exception, invalid input JSON, or non-JSON result
  - `budget` — time/op quota or stack overflow
  - `memory` — QuickJS heap limit / allocation failure
  - `output-too-large` — serialized result exceeds `maxOutputBytes`
  - `input-too-large` — code or input JSON exceeds `maxInputBytes`
  - `invalid-options` — options JSON is not a JSON object or has a non-numeric limit
  - `internal` — unexpected host-side failure (including caught panics)
- `error.message` is sanitized: whitespace collapsed, no JS stack, no Rust
  backtrace, no host paths, trimmed to at most 300 characters.
- Invalid input JSON returns `kind: "runtime"` with
  `message: "Input is not valid JSON"`.

### Options, defaults and clamps

| Option | Default | Clamp |
| --- | --- | --- |
| `timeMs` | `200` ms | `10`..`2000` |
| `maxOps` | `200000` interrupt polls | `1000`..`10000000` |
| `memoryBytes` | `8388608` (8 MiB) | `1048576`..`67108864` (1..64 MiB) |
| `maxOutputBytes` | `65536` (64 KiB) | `1024`..`1048576` |
| `maxInputBytes` | `65536` (64 KiB, applies to code and input JSON) | `1024`..`1048576` |

- Stack limit is fixed at 256 KiB.
- Numeric values are rounded and clamped into range; unknown option keys are
  ignored. Numeric overflow such as `1e400` (parsed as `+Infinity`) clamps to
  the option's maximum, and `-1e400` clamps to its minimum; `NaN` cannot appear
  in valid JSON. Non-numeric values for known keys, non-object options, or
  malformed JSON return `invalid-options`. Options JSON itself is capped at
  64 KiB.
- Values are applied before running any JavaScript.

## What is enforced

- **Heap limit**: `Runtime::set_memory_limit(memoryBytes)`. QuickJS allocation
  failure terminates the script and is classified as `memory`. When the OOM is
  so severe that QuickJS cannot even allocate its error object (the exception is
  bare `null`), the crate inspects QuickJS memory usage and classifies it as
  `memory` when usage is within 15% of the limit.
- **Stack limit**: `Runtime::set_max_stack_size(256 KiB)`. Deep recursion raises
  QuickJS's `RangeError: Maximum call stack size exceeded`, classified as
  `budget` (`Maximum call stack size exceeded`); the
  `deep_recursion_hits_stack_budget` test pins this exact kind and message.
- **Time quota**: the interrupt handler aborts when `elapsed >= timeMs`, raising
  QuickJS's uncatchable interrupted exception, classified as `budget`
  (`Execution budget exceeded`). The check runs at interrupt polls, so the
  overshoot is small (measured ~0.1 ms at 50 ms).
- **Op quota**: the interrupt handler increments an `AtomicU64` on each poll and
  aborts after `maxOps` polls, also classified as `budget`.
- **Input/output caps**: code and input JSON are rejected before evaluation when
  over `maxInputBytes` (`input-too-large`); serialized output over
  `maxOutputBytes` is rejected (`output-too-large`). Output is checked first by
  its QuickJS UTF-16 length before copying it into a host `String` (UTF-8 bytes
  are always >= UTF-16 code units), then by exact UTF-8 byte length after
  conversion.
- **No host access**: no host functions are registered; QuickJS has no
  filesystem, network, process, or timer APIs. Verified in Rust tests:
  `typeof fetch/require/process/Deno/Bun/setTimeout/setInterval/console` are
  all `"undefined"`.
- **Fresh isolation**: each call creates and drops its own `Runtime` and
  `Context`. The interrupt handler is wrapped in a `Drop` guard that marks it
  inactive after the runtime is dropped.
- **JSON-only boundary**: `input` is parsed by QuickJS; results are serialized
  by QuickJS; non-serializable results are rejected.

### What "node quota" maps to

QuickJS does not expose a per-object/node allocation counter. Here, object and
node creation is bounded by:

1. the heap memory limit (`memoryBytes`), which counts QuickJS object, array,
   string and property allocations and aborts on exhaustion;
2. the time and op quotas, which interrupt allocation loops and runaway code;
3. the output cap (`maxOutputBytes`), which bounds the serialized result.

A dedicated node-count quota would require a custom QuickJS allocator or
instrumented runtime and is left as future work.

## Example app

`examples/quickjs-sandbox/` is a small opt-in NSH app that imports `Sandbox`
from `"iui-sandbox"`:

- multiline code input prefilled with
  `({ doubled: [1, 2, 3].map(n => n * 2), sum: 12 })`
- input JSON field prefilled with `{"city":"Seattle"}`
- options JSON field prefilled with `{"timeMs":200}`
- buttons: **Run**, **Run infinite loop preset**, **Run memory preset**
- result panel showing `ok`/error kind, message, `valueJson`, and stats
  (`elapsedMs`, `ops`, `memoryLimitBytes`, `maxOps`, `timeLimitMs`,
  `outputBytes`)

### Commands and measured results

From the repository root:

```sh
# Rust unit tests (22 tests), from the repository root
(cd ext/iui-sandbox && cargo test)

# Example app: cargo check + tsc, bundle, cargo test + headless TSX tests
(cd examples/quickjs-sandbox && nsh check --format json . && nsh build App.tsx && nsh test)

# Root/library regression gate (must stay pure TSX), from the repository root
bash scripts/dev-check.sh
```

Measured on this machine (macOS, Rust 1.99.1, NSH 0.10.1):

- `(cd ext/iui-sandbox && cargo test)`: **22 passed, 0 failed** (0.05 s).
- `examples/quickjs-sandbox`:
  - `nsh check --format json .`: `ok: true`, 0 errors, 0 warnings.
  - `nsh build App.tsx`: built `.nsh/out` (8.3 KB JS, 22.0 KB bytecode).
  - `nsh test`: **3 tests passed, 0 failed** (initial object run, infinite-loop
    budget + responsive retry, memory limit + input JSON demo).
- Timings from a temporary benchmark (not committed; ops varies per run):
  - Fresh runtime + context + `1 + 1` per call: **~0.38 ms** debug,
    **~0.14 ms** release (200 calls averaged).
  - `while (true) {}` with `timeMs: 50`: elapsed **~50.1 ms**, ops 1944
    (debug) / 1318 (release), error `budget`.
  - Memory bomb with `memoryBytes: 1048576`, `timeMs: 2000`: error `memory` in
    **~2.50 ms** debug / **~1.49 ms** release.
  - `while (true) {}` with `timeMs: 2000, maxOps: 1000`: error `budget` after
    `ops >= 1000`, well under the time limit (pinned by
    `max_ops_quota_is_enforced`).
  - 1 MB ASCII result with `maxOutputBytes: 1024`: error `output-too-large`
    in < 100 ms (pinned by `output_cap_rejects_large_ascii_string_quickly`).
- `bash scripts/dev-check.sh`: exit 0 (root `nsh.json`, `lab/`, `scripts/`,
  `src/`, `.github/`, `docs/SPEC.md` unchanged).

## Limitations and future work

- **Synchronous execution.** `Sandbox.run` blocks the calling thread until the
  script finishes or hits `timeMs`. The UI stays usable after the call returns
  (bounded by `timeMs`), but a long budget stalls a synchronous caller. Hosts
  that need non-blocking execution can call it from an `async` nshm wrapper or a
  worker in future work.
- **No event loop.** `eval` runs synchronously and returns the completion
  value. Promise jobs / microtasks are not drained; an `async` expression
  returns a Promise object (serialized as `{}`). Timers and host event sources
  do not exist.
- **No separate node quota.** See above; bounded by heap + time/op + output cap.
- **OOM classification heuristic.** QuickJS can fail to allocate its own error
  object under extreme memory pressure, leaving a bare `null` exception. The
  crate detects near-limit memory usage in that case; a custom allocator would
  make this exact.
- **Time/op granularity.** The interrupt handler is polled by QuickJS roughly
  every 10,000 bytecode operations, so very short budgets are approximate.
- **Per-call overhead.** Creating and destroying a fresh runtime costs
  ~0.1 ms in release (measured), plus QuickJS context initialization. This is
  intentional for isolation; pooling contexts would trade isolation for speed.
- **Opt-in Rust requirement.** The crate needs the Rust toolchain to build. It
  is not part of the root pure-TSX library or `lab/`; the web target for this
  nshm was not verified here (only native/headless via NSH 0.10.1).
- **Inside-sandbox `eval`/`Function`.** The isolated QuickJS context includes
  the standard ECMAScript library, including `eval`/`Function`. This is safe
  only because the context has no host capabilities, heap/stack/time limits, and
  no persistence; it does not weaken the root library's zero-`eval` rule.
