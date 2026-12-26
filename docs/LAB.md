# Intelligent UI Lab (real chat host)

`lab/` is the real-environment test host for `nsh-intelligent-ui` (SPEC §8.2,
§8.3). It is a working desktop chat app built with pure TSX:

- Showcase view (default when opening `lab/App.tsx`): a polished gallery of the
  built-in library rendered through the real `IntelligentAnswer` pipeline, with
  KPI cards, live controls, data display, and Box/Text/Canvas demos;
- workspace sidebar with Showcase / Chat host navigation, scenario search, and
  grouped scenario entries (golden prompts + deterministic failure presets);
- Chat host view with a conversation backed by `nsh` `List` with one host-owned
  `AnswerStore` per message id kept **outside** the list rows;
- gateway mode (SSE frames from `server/gateway.ts`) and Direct mode (offline
  deterministic stream + real client `SourceScheduler` tools);
- model picker (`GET /models`, fallback list), gateway URL config, Stop/Retry,
  collapsible Reasoning panels, semantic-token theme toggle and debug drawer;
- a host domain component, `WeatherCard`, registered on top of the built-ins
  and included in the prompt specs.

## Start the gateway and run the lab

```sh
# 1. Local gateway (loopback 127.0.0.1:8788; talks to Magpie 127.0.0.1:3425)
GATEWAY_TRACE_DIR=/tmp/iui-lab-traces bun server/gateway.ts
curl -s http://127.0.0.1:8788/health
curl -s http://127.0.0.1:8788/models

# 2. Run the lab (macOS desktop) — opens the Showcase view by default
cd lab && nsh run

# Web target (requires `nsh component add web`; verified on this machine)
cd lab && nsh run --target web
```

The app opens on the **Showcase** view. Use the sidebar to switch to **Chat
host** or click any scenario (this switches to the chat host and fills its
prompt). `lab/App.tsx` passes `initialView="showcase"`; the `lab-host-*.tsx`
test harnesses keep the chat host as their initial view. The lab theme
(graphite + citrus-lime accent, light/dark) lives in `lab/nsh.json`.

No model or tool API keys live in the client. `server/gateway.ts` reads any
upstream key from its own process environment; the lab bundle only calls the
configured loopback gateway URL (`http://127.0.0.1:8788` by default).

### Verification commands

```sh
bash scripts/dev-check.sh                       # audit + check + build + hardened test + server tests

cd lab && nsh test lab-host.test.tsx            # L1 + L2 lab host suite (26 tests)
cd lab && nsh test lab-host.test.tsx --filter "captures light/dark screenshots" --target web

# Screenshots (1280x840 desktop, light/dark) saved by the test on the web target:
#   /tmp/iui-screenshots/lab-light.png
#   /tmp/iui-screenshots/lab-dark.png
```

## Gateway mode vs Direct mode

The header toggles `Gateway` and `Direct` per message (the mode at Send time is
used for that answer).

Scenario prompts are **natural user requests** (for example "What's the
weather like in Seattle and Portland right now?" or "Find me an image of the
Eiffel Tower and tell me about it.") — they never teach component tags, props
or placement. Component choice is driven by the shared host system prompt
built from the registered `ComponentSpec`s and tool metadata
(`lab/app/prompt.ts`, one general host rendering guidance block); no
per-scenario syntax guidance is appended. Direct mode still streams each
scenario's deterministic `demoResponse`.

### Gateway mode

`streamAnswerFromGateway` (`lab/app/transport.ts`) posts to
`POST {gatewayUrl}/answer`:

```json
{
  "model": "workbuddy/kimi-k3.2-flash",
  "messages": [
    { "role": "system", "content": "<buildSystemPrompt(...)>" },
    { "role": "user", "content": "..." }
  ],
  "fault": { "abortAt": 120, "abortMode": "clean" }
}
```

- The system prompt is built with `buildSystemPrompt` from
  `nsh-intelligent-ui/prompt`, using `builtinSpecs()` + `weatherCardSpec` and
  tool metadata for `weather.forecast` and `image.search`. The
  `weather.forecast` metadata documents the real Open-Meteo/server schema
  (`city`/`cities` args; returns `temperatureC`, `value`, `windKmh`, `humidity`,
  `weatherCode`, `highC`, `lowC`, `unit`) and notes that a source-bound `Stat`
  without `value` falls back to `data.value`/`data.temperatureC`. The `/prompt`
  subpath bundles cleanly in QuickJS (verified with `nsh build lab/App.tsx`);
  `lab/nsh.lock` did not need changes because the export already exists.
- The standalone gateway (`bun server/gateway.ts`) now registers the real
  server source tools by default (`createDefaultGatewayOptions` /
  `startDefaultGateway`: `weather.forecast` and `image.search`), runs the
  shared early-trigger scheduler, and warms the weather service at startup.
  Source nodes receive `answer.patch` frames before `answer.done` without any
  client-side tool calls.
- Frames are read with the shared `readAnswerFrames` SSE decoder. The client
  only parses `iui/1` frames; it never sends keys or provider headers.
- Reasoning arrives as `reasoning.delta` and is stored via
  `AnswerStore.pushReasoning` (`store.reasoning()`). It never enters
  `store.text()` / the `<IntelligentAnswer>` source; the Reasoning panel shows
  it separately and is collapsed by default.
- Source data is server-managed: the client does not attach the client
  SourceScheduler in gateway mode, so `answer.patch` frames are never
  duplicated. A slot that already has a server patch is also skipped by the
  client scheduler if one were attached.
- After `answer.done`, the lab clears the active stream id immediately and
  fetches `GET {gatewayUrl}/traces/{metaId}` in the background with its own
  `AbortController` and 4 s timeout; it never blocks Send or Retry. The debug
  drawer shows the server `checkAnswer` stats (`valid`, `chars`, `nodes`,
  `plans`) and server diagnostics; fetch/timeout errors are shown as
  `Trace error: ...` or `Trace request timed out` without affecting the answer.
- Gateway URLs are validated with `parseGatewayUrl`: `http://` is allowed only
  for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`), `https://` for any
  host; credentials, queries, fragments and non-http(s) schemes are rejected
  with a clean message shown in the model status (invalid URLs never fetch).
  Edits to the Gateway URL field are debounced (350 ms) and abort any previous
  `/models` request, so typing does not issue overlapping requests.
- The model picker still accepts the `/models` fallback list including
  `workbuddy/kimi-k3.2-flash`; `/models` failures keep the fallback list.

### Direct mode (no gateway)

Direct mode is fully offline and deterministic per selected scenario:

- `streamDirectScenario` (`lab/app/direct.ts`) streams the scenario's
  `demoResponse` as real `iui/1` frames (`answer.meta`, `reasoning.delta`,
  `answer.delta` chunks, `answer.done`) through timers, respecting the abort
  signal and an optional `abortAt` truncation.
- `ClientSourceScheduler` (`lab/app/client-sources.ts`) attaches to the
  `AnswerStore` (`sources` option). It watches `store.text()` with the shared
  `StreamLexer` (`lexStream`), detects completed `source` nodes with a valid
  `id`, evaluates `args` with the store scope (including state-dependent
  args), calls host tools with an `AbortSignal`, dedupes by
  `(id, source, canonical args)`, and patches slots with
  `store.patch(id, data)` / `store.patchError(id, message)`. Argument changes
  abort the previous request; `dispose()`/`reset()` abort and discard late
  results.
- Client tools (`lab/app/client-tools.ts`):
  - `weather.sample` — deterministic offline fixture for Seattle/Portland
    (used by Direct demo answers so everything runs without network);
  - `weather.forecast` — real Open-Meteo geocoding + forecast fetch (no key;
    permissive manifest allows `api.open-meteo.com` and
    `geocoding-api.open-meteo.com`); fetch failures become error data slots;
  - `image.sample` — deterministic loopback sample image descriptor;
  - `image.search` — deterministic local loopback sample in Direct mode
    (`{gatewayUrl}/lab/sample-image.png`, derived from the configured gateway
    URL). The gateway serves a real 96×64 PNG at `GET /lab/sample-image.png`
    (Content-Type `image/png`, `Cache-Control: public, max-age=3600`, local
    CORS), so the sample is not a 404. The real TinyFish image search runs
    server-side in gateway mode; keys never reach the client.
- Client tools are only passed to `<IntelligentAnswer tools={...}>` and the
  `AnswerStore` for Direct-mode messages. Gateway-mode messages receive no
  client tools, so a model-authored `call('image.search', ...)` in gateway mode
  can never silently run the local sample tool.
- Image URL allowlisting: `LAB_ALLOWED_IMAGE_HOSTS` (`lab/app/image-hosts.ts`)
  is passed as `<IntelligentAnswer allowedImageHosts={...}>` and mirrored as
  exact hosts in `lab/nsh.json` `capabilities.network.hosts` (Wikimedia/
  Wikipedia, Unsplash, Pexels, imgur, Flickr, Twitter, Google, Contentful; no
  wildcard `*`). Allowed remote hosts render the `Image` component; unlisted
  hosts degrade to the placeholder with `W_URL_BLOCKED`.

## Scenarios

`lab/app/scenarios.ts` exports 12 scenarios; every one has a deterministic
`demoResponse` that passes `checkAnswer` statically (except the intentional
degradation preset, which checks for warnings/errors without throwing).

| Id | Category | What it exercises |
| --- | --- | --- |
| `weather-compare` | core | SPEC §8.3 two-city comparison: `Row columns={2}`, two `Card`s, `Stat` bound to a source with unique ids |
| `bagel-scaling` | core | `logic` block + `Slider bind="bagels"` + inline expression scaling (3 → 7) |
| `pace-5k` | core | `Chart type="line"` over eight pace samples |
| `draft-diff` | core | `Diff` unified before/after |
| `quiz-form` | form | `Select`/`Input`/`Checkbox`/`Button` + logic submit action |
| `chit-chat` | conversation | plain Markdown only (zero tags, zero diagnostics) |
| `image-search` | core | `<Image id="eiffel" source="image.search" ...>` with prose before/after |
| `custom-primitive` | core | `Box` + `Text` + `Canvas` sunset simulator with token-only draw function and `advanceSunset` logic |
| `domain-weather-card` | domain | host-registered `WeatherCard` domain component |
| `failure-logic-budget` | failure | `Run loop` button hits `E_LOGIC_BUDGET` and rolls back `state.blocked` |
| `failure-abort` | failure | gateway fault `abortAt=120` (clean); Direct stream truncates at 120 chars |
| `failure-degradation` | failure | unknown component, bad prop and bad expression degrade with `W_UNKNOWN_COMPONENT`, `W_UNKNOWN_PROP`, `E_EXPR_PARSE` |

## Capabilities: permissive-dev vs restricted

`lab/nsh.json` is the permissive development manifest:

- `network.hosts`: `127.0.0.1`, `localhost`, `api.open-meteo.com`,
  `geocoding-api.open-meteo.com` (optional Direct Open-Meteo client tool), and
  the exact image hosts in `LAB_ALLOWED_IMAGE_HOSTS` (commons/upload/thumb
  wikimedia, en.wikipedia, images.unsplash.com, images.pexels.com, i.imgur.com,
  live.staticflickr.com, pbs.twimg.com, lh3.googleusercontent.com,
  images.ctfassets.net);
- `openUrl.schemes`: `https`, `mailto`;
- no `fs`, no `process`, no model/tool keys.

`lab/nsh.restricted.json` is the restricted set (SPEC §4.2.5):

- `network.hosts`: only `127.0.0.1`, `localhost` (gateway stays loopback; no
  external Open-Meteo host, so Direct `weather.forecast` fails closed with an
  error slot);
- `openUrl.schemes`: only `https`;
- `host: []` — no host calls/wildcards;
- no model/tool keys, no filesystem or process capabilities.
- The lab's client tool names are fixed in `lab/app/client-tools.ts`
  (`weather.forecast`, `weather.sample`, `image.search`, `image.sample`);
  gateway tools live server-side. NSH `nsh.json` has no tool-name capability
  key, so the restricted boundary is enforced by the narrow loopback-only
  network allowlist plus the fixed client tool map.
- In the restricted manifest, the `image-search` scenario can still pass the
  `allowedImageHosts` URL check, but the native NSH `Image` network fetch to a
  non-loopback host is denied by capabilities and the component degrades to
  its stable "Image unavailable" placeholder (no blank screen, no key egress).
  `weather.forecast` Direct client calls fail closed with an error slot; the
  gateway path still works through loopback with server-side tools.

`nsh 0.10.1` has no `--manifest` flag; the restricted manifest is verified by
swapping it into place and always restoring the permissive one:

```sh
set -e
tmp="$(mktemp)"
trap 'cp "$tmp" lab/nsh.json; rm -f "$tmp"' EXIT INT TERM
cp lab/nsh.json "$tmp"
cp lab/nsh.restricted.json lab/nsh.json
( cd lab && nsh check --format json . )
nsh build lab/App.tsx
```

Verified result on this worktree: `nsh check` reported `ok: true` (0 errors,
0 warnings) and `nsh build lab/App.tsx` reported zero warnings with the
restricted manifest; the trap restored the permissive manifest afterwards and
`nsh check` re-verified `ok: true`.

## Conversation, `AnswerStore` wiring and List recycling

- `SessionManager` (`lab/app/session-manager.ts`) owns the message list signal,
  `Map<messageId, AnswerStore>`, per-stream `AbortController`s, compacted
  snapshots, trace cache and diagnostic version counter.
- `<IntelligentAnswer>` receives `store={store}` and `source={store.text}`
  (the store's reactive raw-text accessor). The component reads `source` for
  the lexer and does **not** feed it back into the store; the host feeds
  frames through `manager.ingestFrame(id, frame)` -> `store.ingest(frame)`.
  There is therefore exactly one copy of streamed text (asserted in L2).
- Reasoning is stored with `store.pushReasoning` and shown from
  `store.reasoning()` in the collapsible `ReasoningPanel`; it is never part of
  `store.text()`.
- `MAX_LIVE_STORES = 24` (exported). When a 25th assistant store is created
  (or after a stream finishes), the oldest **non-streaming** store is
  compacted: its final raw text, reasoning, diagnostics and trace id are
  retained in a cold snapshot, the store is disposed (`store.dispose()`), and
  the row renders a static plain-text fallback. Actively streaming stores are
  never disposed by retention. `disposeAll()` (app `cleanup`) aborts in-flight
  streams and disposes every live store.
- `List` row functions only read the `item()` accessor inside bindings and
  create no persistent local signals. Live assistant rows use a nested keyed
  `Each` on the message id so a recycled cell always mounts the new message's
  store; compacted rows render static text. `lab/lab-host-recycling.tsx` seeds
  50 messages (24 live / 26 disposed, 100 total list rows) and the L2 test
  scrolls top-to-bottom without errors.

## Debug drawer

The drawer shows real data for the selected assistant message (latest answer
by default; `Inspect` on a message or sending a new message selects it):

- **Raw text** — `store.text()` (or compacted snapshot).
- **Normalized markdown** — computed with `lexStream(raw, { specs:
  builtinSpecs() + weatherCardSpec, streaming })`.
- **Plans** — count and `name (key) · kind` from the lexer snapshot.
- **Diagnostics** — bounded `store.diagnostics()` entries (code, severity,
  message).
- **State** — keys and bounded JSON values from `store.state` (reactive).
- **Logic and budgets** — function table (`name(params, AST nodes)`) derived
  with `extractLogicFences` + `compileModule`, a clearly labeled
  `Configured budgets (limits)` line (`maxLogicSteps=5000`,
  `maxLogicCallDepth=32`, `maxCanvasOps=500`, `maxLogicFuncs=100`,
  `maxLogicBlockBytes=32768`, `maxLogicFuncNodes=4000`), and observed runtime
  diagnostics (`E_LOGIC_BUDGET`, `E_CANVAS_BUDGET` counts).
- **Gateway trace** — `GET /traces/{id}` summary (server `valid`/`chars`/
  `nodes`/`plans` and diagnostics) or `Trace error: ...`; the section follows
  each message's recorded mode (`gateway`/`direct`) at creation time, not the
  current header toggle. Direct messages state that no gateway trace exists.

## Keyboard, accessibility, theme and motion

- All actions use `nsh/base` `Button`, `Input` and `Select` wrapped in the
  lab `ui` layer (`lab/app/ui.tsx`) with tokenized `focus-visible:ring-2
  ring-ring` states. Inputs expose `role="textbox"` and `accessibilityLabel`;
  the model picker is a named `combobox`; all buttons have accessible names.
- Tab / Shift-Tab traverses the header, sidebar scenarios, answer controls and
  composer. Scenario buttons activate with Enter/Space; the theme toggle works
  with Space/Enter. Both are covered by L2 tests.
- Theme toggle calls `setColorScheme("light" | "dark")`, switching the real
  token palette; the L2 tests assert the root `viewStyle("id:lab-root")`
  background color changes and screenshots are captured in both appearances.
- Presentation uses semantic tokens only (`bg-background`, `bg-card`,
  `bg-muted`, `text-foreground`, `text-muted-foreground`, `bg-primary`,
  `text-primary-foreground`, `bg-destructive`, `border-border`,
  `rounded-(--radius)`, `ring-ring`, ...); no raw hex/RGB/palette classes.
- Lab shell motion follows the shared library tokens: 150ms ease-out hover /
  press (`active:scale-[0.97]`) and focus rings with
  `motion-reduce:transition-none` / `motion-reduce:active:scale-100`;
  loading placeholders use `animate-pulse motion-reduce:animate-none`.

## Transport streaming verdict

- Inside the NSH QuickJS runtime (`nsh test`, headless) against the real
  loopback gateway, `fetch()` returned Responses whose `body` is a
  `ReadableStream` with both `getReader()` and `Symbol.asyncIterator`
  available, for `/models` and `/answer`. `streamAnswerFromGateway` therefore
  uses `readAnswerFrames(response)` directly; live smoke with
  `workbuddy/kimi-k3.2-flash` received 5 frames (meta, reasoning, deltas,
  done), 67 answer chars, 112 reasoning chars, `finishReason=stop`, and a
  trace (`valid=true, chars=67, nodes=0`).
- On the Web target (`nsh test --target web --headless`), all 26 tests pass,
  including the same streaming path and desktop screenshot capture.
- If a runtime/wrapper returns a Response without a streamable `body`
  (`getReader`/async iterator or iterator), `streamAnswerFromGateway` falls
  back to `response.text()` and feeds the shared incremental `SseDecoder` in
  small chunks (abort-aware). That fallback is covered by an L1 test using a
  Response-shaped object with `body: null` and a split/multibyte SSE payload.
- `readAnswerFrames` itself is tested with SSE bytes split inside UTF-8
  multibyte sequences and JSON tokens, plus keep-alive comments and EOF flush.
