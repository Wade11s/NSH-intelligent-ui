# Real Scenario Verification Log

This document records the real-scenario verification evidence for the P0
acceptance scenarios in [SPEC §8.3](SPEC.md). Each scenario section is
self-contained so additional scenarios can be appended without rewriting the
others.

## Overview

- **Scenario 6 — Image search early trigger** is documented in full below
  (IU-035). It covers the dedicated lab scenario panel, gateway early-trigger
  timing, no-gateway client tool fallback, absent-tool diagnostics, blocked URL
  and tool-error placeholders, the recorded real TinyFish + Magpie trace, and
  replay.
- **Scenarios 1–5 and 7** are documented in their own sections by IU-034
  (#21). Append them below without changing the Scenario 6 section.

## Scenario 6: Image search early trigger (IU-035)

### Scope and acceptance (SPEC §8.3 scenario 6)

A model request with an image source component — for example:

```tsx
<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />
```

must trigger the gateway `image.search` tool as soon as the tag closes, and the
resulting `answer.patch` must arrive before `answer.done` so the image is shown
while the rest of the answer is still streaming. The same scenario must also
work without a gateway (client tools), degrade cleanly when the tool is absent,
and show stable placeholders for blocked URLs or tool errors.

### Dedicated lab scenario page

Selecting **Image search early trigger** in the lab sidebar renders a dedicated
`ImageScenarioPanel` in the center pane above the conversation list:

- **Controls**: `Image query` text field, `Eiffel Tower` and `Seattle skyline`
  preset buttons, `Run Image Search`, `Stop search`, `Open debug`, and
  `Details` (raw answer + target metadata). The gateway URL and model picker
  remain in the shared lab header.
- **Live timeline strip**: `Tag closed: t=? ms`, `Patch arrived: t=? ms
  (key=...)`, `Answer done: t=? ms`, `Lead time: ... ms (patch before done:
  yes/no)`, and `Image state` (`Waiting for tag` / `Skeleton (loading
  placeholder)` / `Image (allowed URL)` / `Placeholder (blocked URL)` /
  `Placeholder (tool error)`).
- **Validation summary**: server `checkAnswer` stats (`valid`, `chars`, `tags`,
  `nodes`, `plans`, `logicBlocks`, `logicFunctions`), server diagnostic counts
  by severity (`E=... W=... I=...`), server diagnostic codes/messages, and
  local store diagnostic counts/codes.
- **Rendered answer**: the normal conversation row renders the answer through
  the shared `AnswerStore` / `IntelligentAnswer` path (no duplicated gateway
  streaming logic). While `answer.patch` is missing after the tag closes, the
  built-in `Image` shows `Loading image…`; after the patch it renders the
  allowlisted image (or a placeholder on pixel-load failure/blocked URL/error).
- **Debug drawer**: the `Gateway trace` section now shows the full validation
  summary (`Server validation: valid=... chars=... tags=... nodes=...
  plans=... logicBlocks=... logicFunctions=...`), diagnostic severity counts,
  and the list of server diagnostic codes/messages fetched from
  `GET /traces/:id`.

### Prompt guidance

`lab/app/scenarios.ts` scenario `image-search`, `lab/app/prompt.ts`
`LAB_PROMPT_TOOLS`, and `server/tools/image-search.ts` tool metadata all tell
the model:

- Start with a **one-line heading**, then **immediately** emit the self-closing
  `<Image id="..." source="image.search" args={{ query: "..." }} alt="..."
  aspect={16 / 9} fit="cover" />` tag on its own line with **no paragraph
  before it**.
- Use a simple `query` string in `args` (`query`, not `q` or a nested object),
  an explicit `id`, and an `alt` description. The tool returns `{ src, url,
  alt, results }` where `src`/`url` is an allowlisted https image URL.
- Write **12–14 detailed sentences (~200+ words) of trailing analysis after the
  tag** so the tool has time to return its patch before `answer.done`. The
  lab's default `Run Image Search` button builds this longer trailing-analysis
  prompt from the current query (presets: `Eiffel Tower`, `Seattle skyline`).

Measured caveat: the original short 5–8 sentence prompt made the local
`group/ds4.1f-1214` model produce only 1,240 characters in about 1.3 s after the
tag closed, while real TinyFish took 2.8–5.6 s; the server scheduler aborted the
in-flight tool at `answer.done` (`cancelled=1`) and correctly emitted no late
patch. The default `Run Image Search` prompt therefore asks for 12–14 detailed
sentences (~200+ words) after the tag. For the recorded real run below we used
an even longer 16–20 sentence variant (~4,400 characters) so the stream
remained open long enough for the real tool to complete before `answer.done`.

### Path A — With gateway (server early trigger)

The lab L2 harness `lab/image-gateway.tsx` uses an injected `fetchImpl` that
streams timed SSE frames on the manual clock:

- t=0: `answer.meta` + `answer.delta` with heading and the complete Image tag
  (tag closes; no patch yet).
- t=120 ms: `answer.patch` `{ key: "eiffel", data: { src, url, alt } }`.
- t=240 ms: trailing prose delta.
- t=360 ms: `answer.done`.
- `/traces/:id` returns matching timed entries and validation stats.

`lab/image-search.test.tsx` asserts:

1. Before the patch timer fires, `Loading image…` is visible and the panel
   shows `Image state: Skeleton (loading placeholder)` and `Patch arrived:
   waiting`.
2. Advancing the clock 120 ms replaces the skeleton (`Loading image…` is gone),
   the panel shows `Image state: Image (allowed URL)` / `state=image`, the
   timeline shows `Patch arrived: t=120 ms (key=eiffel)`, and **no
   `W_URL_BLOCKED`** is recorded. URL-allowlist acceptance is asserted
   separately from pixel network load (headless web has no real network, so a
   pixel load may show the component's error placeholder without any
   `W_URL_BLOCKED`).
3. After `answer.done` + trace fetch, the panel and debug drawer show
   `Server validation: valid=true chars=476 tags=1 nodes=1 plans=1
   logicBlocks=0 logicFunctions=0`, `Server diagnostics: E=0 W=1 I=0`,
   `Server diagnostic codes: W_UNKNOWN_PROP`, and `Lead time: 240 ms (patch
   before done: yes)`.

Server-side scheduling with an injected fake tool is also covered by the
existing gateway/scheduler suites (`bun test server`).

### Path B — Without gateway (client tools) and absent-tool behavior

- **Client `image.search` tool present (Direct mode)** — harness
  `lab/image-direct.tsx`. `ClientSourceScheduler` calls the lab client
  `image.search`, which returns `{ src: "http://127.0.0.1:8788/lab/sample-image.png",
  url, alt: "Eiffel Tower", query, mode: "client-sample" }`, and patches the
  data slot. The panel shows `Image state: Image (allowed URL)` and `Patch
  arrived: t=... ms`, with no `W_UNKNOWN_TOOL`, no `W_URL_BLOCKED`, and no
  crash. The loopback http URL is allowed for local development by the host
  image allowlist.
- **Client tool absent (Direct mode)** — harness `lab/image-no-tool.tsx`
  constructs a `SessionManager` with an empty client tool map. When the source
  tag closes, `ClientSourceScheduler` records **`W_UNKNOWN_TOOL`** (`Unknown
  source tool "image.search"`) and calls `store.patchError("eiffel", "Unknown
  tool: image.search")`. The data slot becomes `{ error: "Unknown tool:
  image.search" }`, the `Image` renders `Image unavailable: Eiffel Tower`, and
  the panel shows `Local diagnostic codes: W_UNKNOWN_TOOL` and `Image state:
  Placeholder (tool error)`. The store is not disposed and no component throws.
- **`call('image.search', ...)` action with no tool** — L1 test executes
  `call('image.search', { query: 'Eiffel Tower' }, 'out')` on a store with no
  tools. `executeAction` returns `status: "failed"`, records `W_UNKNOWN_TOOL`,
  and does not write the target state key.
- **Gateway mode with an unregistered server tool** — `ServerSourceScheduler`
  intentionally skips unregistered tools with **no** `answer.patch`
  (`skippedUnknownTool`), leaving the slot unpatched so it does not mark the
  slot server-managed (SPEC §3.6 / §7.3); the client fallback rules in SPEC
  §3.6 remain available after timeout.

| Situation | Diagnostic | Slot / UI behavior |
|---|---|---|
| Direct mode, `image.search` tool registered | none | Patched with `{ src, url, alt, query, mode }`; image state `image` |
| Direct mode, `image.search` absent (source node) | `W_UNKNOWN_TOOL` | Error slot `"Unknown tool: image.search"`; `Image unavailable: <alt>` placeholder |
| Direct mode, `call('image.search', ...)` action | `W_UNKNOWN_TOOL` | Action fails; `into` state key not written |
| Gateway mode, server tool unregistered | none (scheduler skips) | No patch; slot stays unpatched (client fallback allowed by SPEC §3.6) |

### Path C — Blocked URL, unsafe scheme and tool error

Harness `lab/image-blocked.tsx` streams three Image source nodes patched with:

- `https://evil-unlisted.example.org/pixel.png` (unlisted host),
- `javascript:alert(1)` (unsafe scheme),
- `data:image/png;base64,AAAA` (data scheme).

All three render `Image unavailable: <alt>` placeholders, the panel shows
`Image state: Placeholder (blocked URL)` and `Local diagnostic codes:
W_URL_BLOCKED` (one diagnostic per node), and `app.requests()` contains no
request for `evil-unlisted.example.org`, `javascript:`, or `data:image`. The
host allowlist is `lab/app/image-hosts.ts` (`LAB_ALLOWED_IMAGE_HOSTS`), mirrored
in `lab/nsh.json` `capabilities.network.hosts`: exact hosts only (no wildcard
`*`, no `fs`, no keys), including `commons.wikimedia.org`,
`upload.wikimedia.org`, and `thumb.wikimedia.org`.

Harness `lab/image-tool-error.tsx` streams the server-sanitized error patch
`{ key: "eiffel", error: "Source request failed" }`. `store.ingest` writes an
error slot (`getDataError("eiffel") === "Source request failed"`,
`getData("eiffel") === { error: "Source request failed" }`), the `Image` shows
`Image unavailable: Eiffel Tower` (the error placeholder), the panel shows
`Image state: Placeholder (tool error)`, no `W_URL_BLOCKED` is emitted, and the
rest of the answer renders normally.

### Real TinyFish + Magpie run (measured)

- **Environment**: standalone gateway started from this worktree on
  `127.0.0.1:8795` with `GATEWAY_TRACE_DIR=/tmp/iui-iu22-traces` and default
  real server tools (`weather.forecast`, `image.search`). Magpie gateway at
  `127.0.0.1:3425`; model `group/ds4.1f-1214`; `max_tokens: 4000`; system
  prompt from `buildSystemPrompt({ specs: builtinSpecs(), tools:
  buildPromptTools(serverTools), locale: "en" })` plus the scenario hint.
- **Prompt**: extended-prose variant of the Scenario 6 prompt (one-line
  heading, immediate `<Image id="eiffel" source="image.search"
  args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9}
  fit="cover" />`, then 16–20 detailed sentences to keep the stream open for
  real TinyFish latency).
- **Trace id**: `0d7a44adb1b842d4a8ed94f7c73985d6` (saved, sanitized, under
  `tests/traces/image-search-early-trigger.jsonl`, 48 KB, no API keys or auth
  headers).
- **Measured frame timings** (from trace entries):
  - `answer.meta`: t=0 ms
  - first `answer.delta`: t=4117 ms
  - Image tag closed (delta containing complete `<Image ...>`): t=4222 ms
  - `answer.patch` (`key: "eiffel"`): **t=7066 ms**
  - `answer.done` (`finishReason: "stop"`): **t=8804 ms**
  - **Lead time = 8804 − 7066 = 1738 ms**, `patchBeforeDone = true`
  - Scheduler summary: `triggered=1 completed=1 failed=0 cancelled=0
    timedOut=0`; tool latency `patchT − startT = 2843 ms`.
- **Returned image**: `src = https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower_(21711295373).jpg?width=1200`
  (host `commons.wikimedia.org`, allowlisted), `alt = "Eiffel Tower"`; usage
  `inputTokens=6810 outputTokens=1516`.
- **Server `checkAnswer` stats in trace**: `valid=true chars=4394 tags=1 nodes=1
  plans=1 logicBlocks=0 logicFunctions=0`; diagnostics total 0 (E=0 W=0 I=0).
- **Replay**: `GET /replay/0d7a44adb1b842d4a8ed94f7c73985d6?speed=3` returned
  HTTP 200 with 901 frames; `answer.patch` at frame index 585 precedes
  `answer.done` at frame index 900.
- **Default 5–8 sentence prompt observation**: trace
  `cf2272cf73d54dadad3a6321c2dc3d19` produced 1,240 characters; the tag closed
  around t=742 ms, but the model finished at t=2060 ms while TinyFish was still
  running, so the scheduler cancelled the tool at finish (`cancelled=1`) and
  emitted no late patch. This matches SPEC §7.3 (no patches after
  `answer.done`).

### Replay fixture and automated coverage

- `tests/traces/image-search-early-trigger.jsonl`: recorded trace (format v1)
  for trace `0d7a44adb1b842d4a8ed94f7c73985d6`.
- `lab/image-replay-fixture.ts`: the same timed entries exported as a typed
  module (`IMAGE_TRACE_REPLAY`) for `nsh test` bundling.
- `lab/image-replay.tsx` + `lab/image-search.test.tsx` L2 replay test: replays
  the recorded frames through `store.ingest` on the manual clock, observes the
  `Loading image…` skeleton after tag close (t=4250 ms) and before the patch
  (t=7066 ms), verifies the image resolves to the allowlisted state with no
  `W_URL_BLOCKED` and no diagnostics, and asserts the computed metrics
  `patchBeforeDone=true leadMs=1738 imageState=image`.

Test commands and counts (IU-035):

- `( cd lab && nsh test image-search.test.tsx )` — 12 tests passed (L1 + L2,
  hardened headless).
- `( cd lab && nsh test image-search.test.tsx --target web --headless )` — 12
  tests passed (Web target).
- `( cd lab && nsh test )` — full lab suite (includes existing `lab-host.test.tsx`).
- `bun test server` — full server suite.
- `bash scripts/dev-check.sh` — audit-no-eval, `nsh check`, `nsh build`, lab
  tests, server tests.

### Screenshots

Saved to `/tmp/iui-screenshots/` (not committed):

- `iu22-skeleton-light.png`, `iu22-skeleton-dark.png` — skeleton state before
  `answer.patch` (timeline `Patch arrived: waiting`, `Image state: Skeleton`).
- `iu22-image-light.png`, `iu22-image-dark.png` — patch arrived, timeline lead
  time, validation summary and the rendered image.
- `iu22-blocked-light.png`, `iu22-blocked-dark.png` — blocked URL placeholder
  with `W_URL_BLOCKED` diagnostics and `Image state: Placeholder (blocked URL)`.

## Scenarios 1–5 and 7

Documented separately by IU-034 (#21). Append sections here without rewriting
the Scenario 6 section above.
