# Performance & State-Preservation Baseline (IU-012)

Measured: 2026-12-25 (UTC) on branch `iu-7-state-perf`.

Environment:

- NSH: `nsh 0.10.1 (b799cb0)`
- Machine: Apple M2, macOS 27.3 (arm64)
- Test mode: hardened headless `nsh test` with manual clock (`open(entry, { clock: {} })`)
- Answer size: 4,064 bytes (target: <= 4 KB / 4,096 bytes)

Targets from SPEC §8.4 (local machine):

| Budget | Target | Result |
|---|---|---|
| 4 KB steady-state streaming commit median | <= 2 ms | **~0.33–0.35 ms** (pass) |
| 4 KB steady-state streaming commit p95 | <= 5 ms | **~0.58–0.64 ms** (pass) |
| Completed blocks mount growth as deltas arrive | none | **1 mount, no growth** (pass) |
| First interactive control usable before stream end | yes | **chunk 2 / 10 while streaming=true** (pass) |

No budget misses. No optimization follow-up is needed.

## Methodology

### Deterministic timed replay

`lab/perf-replay.ts` is the lab replay helper:

- `splitIntoChunks(text, count)` splits an answer deterministically (Unicode-safe).
- `timedChunksFromText(text, { chunkCount, delayMs })` / `timedChunks(parts, delayMs)` build `{ text, delayMs }` chunks.
- `startTimedReplay(chunks, onState)` applies chunk 0 synchronously, then schedules each later chunk with `setTimeout` on the app clock, emitting `{ raw, chunkIndex, totalChunks, streaming, done }`.

Under `nsh test` the manual clock drives those timers: tests call `app.clock.fastForward(delayMs)` once per chunk. No wall-clock sleeps are involved, so chunk boundaries and state checks are repeatable.

Full gateway Trace JSONL replay (`trace.header` + `{t, type, ...}` frames with adjacent `t` deltas) is **not** implemented here; it remains IU-013 / IU-031. This helper covers deterministic timed chunk replay for L2 regression and baseline measurements.

### Commit timing measurement

The 4 KB benchmark is `lab/perf-bench.tsx` + `lab/perf-bench.test.tsx`. It streams the 4,064-byte answer in 64 chunks (`BENCH_CHUNK_COUNT = 64`, `BENCH_DELAY_MS = 10` simulated ms). The answer contains Markdown headings, paragraphs, a table, a list, a `chart` fenced block, inline expressions, one closed leaf host component, and one bound `Slider`. A single minimal status line (`chunk=N/64 streaming=... done=...`) is rendered above the answer so the test can observe completion while the tail is offscreen; it adds one text binding update per chunk.

Run:

```sh
cd lab
nsh test perf-bench.test.tsx --trace
```

`--trace` prints one `perf commit: <ops> ops, <µs>µs (list js <µs>µs), <mount items> mount items, <nodes> nodes` line per commit. The first commit is `open` (chunk 0). Each `clock.fastForward(10)` produces one chunk commit (63 more commits = 64 chunks total).

Commit timing definitions used below:

- **Steady-state**: chunk commits 5..62 (0-based chunk indices 5..62), i.e. after 4 warm-up chunks and excluding the final chunk commit. The final chunk both closes the `chart` fence (raw code block -> parsed chart summary) and flips `streaming` to `false`, so it is reported separately as a finalization outlier.
- **All chunk commits**: chunks 1..63 (all commits after `open`).
- **Percentile**: linear interpolation between sorted samples; median is the 50th percentile.

The trace was captured with a one-off local parse of the `perf commit:` lines (no committed dependency). Example parser:

```sh
cd lab
nsh test perf-bench.test.tsx --trace > /tmp/perf-bench.txt
grep 'perf commit:' /tmp/perf-bench.txt
```

### How mount counts are measured

NSH component bodies run once per instance; later updates are prop/child bindings and do **not** re-run the body. Therefore each host component body invocation is exactly one mount.

`lab/perf-fixtures.tsx` increments `mount.<id>` in `AnswerStore` state via the injected `props.state` (`state.get`/`state.set`) from the component body — no local component signals. The harness reads those store cells reactively into visible status text (for example `mount.bagels=1`, `mount.closed=1`) and the component also renders its own `#<mounts>` suffix. A remount would increment the store counter and change the visible text.

## State-preservation regression results (L2, hardened)

Run:

```sh
cd lab
nsh test perf.test.tsx
```

All four tests pass. `--trace` evidence below is from `nsh test perf.test.tsx --trace`.

| Test | Coverage | Result |
|---|---|---|
| `slider survives stream: drag mid-stream, later chunks keep value and one mount` | 10 timed chunks; Slider tag completes in chunk 2; replay to 3/10 (30%); `app.drag` changes value; replay remaining 7 chunks; assert final value and mount count | Value `3 -> 5` via drag while `streaming=true` at chunk 3/10; remains `5` after chunk 10/10; `mount.bagels=1` throughout; `Bagels #1: 5` visible |
| `typing during stream: value, caret and focus survive later chunks` | 10 timed chunks; `app.type` `"Ada"` into Input at chunk 3/10; replay remaining chunks; assert value/focus/caret/mount | `app.value("label:Name") === "Ada"`, `name=Ada`, `focus=true`, `sel=3:3`, `mount.name=1` at chunk 3/10 and unchanged at chunk 10/10 (`streaming=false done=true`) |
| `closed blocks do not remount as later deltas arrive` | Leaf `TrackedBlock` and container `PerfCard` complete before tail; advance one chunk at a time; assert store counters and visible text after every delta | `mount.closed=1`, `mount.card=1`, `Closed #1`, `Card #1` after every chunk 3..10; tail renders without growth |
| `first interactive control is usable before the stream ends` | Slider exists/operable while `streaming=true` and later chunks pending | At chunk 2/10 `streaming=true done=false`; slider shown + enabled; drag changes value `3 -> 5`; stream later finishes at chunk 10/10 with value preserved and `mount.bagels=1` |

### Representative `--trace` commit stats (small streamed answer)

`perf-slider.tsx` (10 chunks, 1,000 simulated ms apart):

| Step | Commit cost | Mount items | Notes |
|---|---:|---:|---|
| `open` (chunk 1/10, heading only) | 389 µs | 34 | No control yet |
| chunk 2/10 (Slider tag closes) | 465 µs | 61 | Slider mounts once (`mount.bagels=1`) |
| chunk 3/10 (paragraph) | 103 µs | 19 | Slider not recreated |
| `drag(label:Bagels, 80pt)` (4 commits) | 5 / 250 / 69 / 142 µs | 1 / 5 / 5 / 2 | Value updates only; no Slider remount |
| chunks 4/10..9/10 (6 commits) | 71–111 µs each | 13 each | Text tail only |
| chunk 10/10 (final) | 182 µs | 14 | `streaming=false`; Slider still mounted once |

`perf-input.tsx` (10 chunks):

| Step | Commit cost | Mount items |
|---|---:|---:|
| `open` (chunk 1/10) | 176 µs | 34 |
| chunk 2/10 (Input tag closes) | 196 µs | 37 |
| chunk 3/10 | 62 µs | 17 |
| `type(label:Name, "Ada")` | 18 µs | 3 |
| chunks 4/10..10/10 | 52–165 µs each | 12–14 each |

`perf-closed.tsx` (10 chunks): `open` 181 µs / 34 items; chunk 2/10 (leaf) 164 µs / 30 items; chunk 3/10 (container) 1,220 µs / 43 items; chunks 4/10..10/10 62–391 µs / 12–25 items each. Both `Closed #1` and `Card #1` stay mounted once.

## 4 KB steady-state commit baseline

Three consecutive runs of `cd lab && nsh test perf-bench.test.tsx --trace`:

| Run | Steady-state median (chunks 5..62) | Steady-state p95 | Steady-state max | All chunk median | All chunk p95 | All chunk max | Final chunk commit |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 333 µs | 577 µs | 679 µs | 327 µs | 603 µs | 2,427 µs | 2,427 µs (929 mount items) |
| 2 | 353 µs | 614 µs | 691 µs | 349 µs | 627 µs | 2,475 µs | 2,475 µs (929 mount items) |
| 3 | 350 µs | 627 µs | 738 µs | 335 µs | 640 µs | 2,558 µs | 2,558 µs (929 mount items) |

Conclusions:

- Steady-state median (~0.33–0.35 ms) is well below the 2 ms target.
- Steady-state p95 (~0.58–0.63 ms) is well below the 5 ms target.
- The largest commit in the whole run is the final chunk (~2.4–2.6 ms), which completes the `chart` fenced block (raw code block replaced by the parsed chart summary) and flips `streaming` to `false`; it is still within the 5 ms p95/max budget and did not remount the closed host component (`Bench #1` remained `#1`).

### 4 KB `--trace` mount items / commit stats

From the three benchmark runs (64 commits total each: 1 `open` + 63 chunk commits):

| Metric | Value |
|---|---|
| Total chunk commits | 63 |
| Total chunk mount items | 2,764 |
| Steady-state mount items (chunks 5..62) | min 7, median 16, max 67 |
| First 8 chunk mount items | 30, 66, 83, 80, 67, 21, 7, 36 |
| Final chunk mount items | 929 (chart fence completion + `streaming=false`) |
| Closed block mount growth | none (`Bench #1` visible, never `Bench #2`) |

### First interactive control position (before done)

- Small streamed answer (`perf-slider.tsx`, 10 chunks @ 1,000 simulated ms):
  - Slider tag completes in chunk 2/10 (20% of chunks; simulated t ≈ 1,000 ms of a 9,000 ms stream).
  - Test 4 confirms the slider is shown, enabled, and draggable while `streaming=true done=false` with 8 chunks still pending (and test 1 drags at chunk 3/10 with 7 chunks pending).
- 4 KB benchmark (64 chunks @ 10 simulated ms):
  - `Bench #1` mounts after fastForward step 1 (`bench chunk=2/64`, 0-based chunk index 1); `Bagels #1: 3` (the bound Slider) mounts after step 2 (`bench chunk=3/64`, 0-based index 2, simulated t ≈ 20 ms of a 630 ms stream), long before `streaming=false` at the last chunk.
  - Trace shows `Bagels #1: 3` from that point onward with no `#2` remount.
