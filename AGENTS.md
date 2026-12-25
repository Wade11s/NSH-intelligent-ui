# AGENTS.md — NSH-intelligent-ui

This file is the project-level guide for coding agents working in this repository. It supplements (does not replace) any user-level AGENTS rules.

## Source of truth

- Protocol, scope, security, and acceptance criteria live in [docs/SPEC.md](docs/SPEC.md) (currently v0.3, protocol `iui/1`).
- Task tracking lives **only on GitHub Issues**: https://github.com/Wade11s/NSH-intelligent-ui/issues (milestones M0–M5; titles `[IU-xxx] ...`; labels `P0`, `future`, `deferred`). **Do not create or maintain a local `ISSUES.md`.**
- For implementation details, read the matching Issue plus its linked SPEC sections. For NSH APIs, read the generated `lab/.nsh/types` (or run a minimal experiment) before writing code; never invent APIs.

## Scope (confirmed, do not drift)

- **Platforms**: macOS desktop + Web browser only. iOS / Android / Linux / Windows / TUI are out of scope.
- **NSH**: local major line `nsh 0.10.x` (manifest `>=0.10, <0.11`).
- **Language**: pure TSX. No Rust crates/nshm in the initial version. No npm dependencies in the client (`src/` only imports NSH modules and standard JS); `server/` may use Bun built-ins only.
- **P0 required**: Web in the completion gate; `Diff`; `allowInlineExpressions` default true; low-level primitives `Box`/`Text`/`Canvas`; bounded IU-Logic `logic` blocks (`allowLogic` default true); `Image` component; all seven real scenarios.
- **Deferred (not P0)**: `<Html>`/WebView escape hatch, full JS sandbox, mobile, Rust, HTML/CSS passthrough.
- **Docs / issues / commits / PRs**: English. (Conversation with the user may be Chinese.)

## Hard constraints (security/non-negotiables)

- **No dynamic code**: `src/` and `server/` MUST NOT use `eval`, `new Function`, `AsyncFunction`, `GeneratorFunction`, string-form `setTimeout`, or arbitrary JS execution. Model-authored behavior runs only through the AST interpreters: IU-Expr, IU-Logic (§3.5.1), and the Canvas command recorder (§5.0). Run `bash scripts/audit-no-eval.sh` before every commit/PR.
- **Prop allowlists**: model-supplied `class`/`style`/raw hex/CSS never reach an NSH view. Primitives accept token/enum props only; Canvas colors are theme token names only.
- **Logic/Canvas budgets**: honor `maxLogicBlockBytes`, `maxLogicFuncs`, `maxLogicFuncNodes`, `maxLogicSteps`, `maxLogicCallDepth`, `maxCanvasOps` and transactional state rollback. Read-only expression/Canvas-draw modes must reject state writes/actions.
- **No arbitrary network from model output**: `source` only names host tools; links/images go through scheme/host allowlists; gateway is loopback-only by default and secrets stay server-side.
- **Rendering isolation**: per-node `ErrorBoundary`; unknown components/props degrade per SPEC §3.8, never blank-screen.
- **NSH upstream**: do not fork NSH. If an NSH defect blocks work, report/reproduce per the `nsh` skill's "When NSH Itself Is Wrong" rules.

## Skills and local tools

- Read the `nsh` skill first; this repo is **TSX mode** (read `references/tsx.md` and `references/tooling.md`).
- For any UI work read `nsh-design-guides` and follow its checklist + motion inventory (`lab/DESIGN.md`).
- Web pages are verified with **Ego Lite** (read the `ego-browser` skill; use `ego-browser nodejs`). **Do not use `agent-browser` for Web pages.**
- External web research (if needed): TinyFish skill (`tinyfish search/fetch`); do not use `curl`/`wget` for web search. `curl` to localhost health endpoints is fine.
- Reviews: use the `open-code-review-delegate` skill when performing review tasks (mandatory for the reviewer subagent; see "Agent roles and delegation").

## Canonical commands

Run from the repository root unless noted:

~~~sh
bash scripts/dev-check.sh                 # audit-no-eval + nsh check + nsh build + hardened nsh test
bash scripts/audit-no-eval.sh

# Individual checks
( cd lab && nsh check --format json . )
nsh build lab/App.tsx
( cd lab && nsh test )

# Local run / interactive driving
nsh run lab                               # macOS AppKit window
echo 'console.log(await app.texts())' | nsh test --attach   # drive a running window
nsh run lab --target web                  # requires: nsh component add web

# Local gateway (reads .env.local + shell env; loopback only by default)
bun server/gateway.ts
curl -s http://127.0.0.1:8788/health

# Validator CLI (once implemented in IU-014)
bun server/check.ts --spec ... file.md
~~~

## Testing order

1. **`nsh test` first** (L1 pure logic + L2 headless UI, hardened, manual clock). This is the primary gate.
2. Then e2e (L3 macOS live window/packaged, L4 Web via Ego Lite, L5 real model/tools).
3. `nsh run` is a dev mode: never use it as proof of security/hardening or limits. Security acceptance requires hardened `nsh test` or packaged builds.
4. Never commit tests that rely on `eval`/`Function`. Useful trace/replay data goes under `tests/traces/` only after review (no keys or personal data).

## Development workflow (confirmed)

- **Issue-driven**: pick the next open GitHub Issue in milestone order whose dependencies are closed. Read `gh issue view <n>`; comment on the issue if something is unclear.
- **Branch**: `iu-<issue-number>-<slug>` from `main`. **Never push to `main` directly; never force-push.**
- **One issue per PR**; PR title follows Conventional Commits; PR body uses the template and ends with `Closes #<n>`. Conventional commit types: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`.
- **Verification before PR ready**: `bash scripts/dev-check.sh`, `nsh build` zero warnings, UI screenshots (light/dark) inspected, security audit, updated tests. Commit at most a few key screenshots under `docs/qa/screens/` (full matrix stays in ignored `lab-artifacts/qa/`).
- **Merge policy (option B)**: every PR is reviewed by the reviewer subagent (see "Agent roles and delegation"), the orchestrator confirms the findings are resolved, waits for CI check `dev-check` to pass, then auto **squash-merges** the PR, deletes the branch, and confirms the linked Issue closed. No human approval is required for routine P0 issues.
- **Pause and ask the user** (via GitHub Issue comment) ONLY when:
  1. a change would alter the public protocol/schema/security boundary or SPEC acceptance criteria;
  2. a new dependency (npm/Rust/nshm), new secret/key, or unapproved install/download is needed;
  3. the work is blocked by missing environment/approval;
  4. the Issue or PR is labeled `needs-human-review` or `blocked` (never auto-merge then).
- Otherwise **continue automatically** to the next dependency-satisfied Issue in milestone order. Report to the user at the end of each milestone (M0, M1, M2, M3, M4).
- **SPEC "to verify" items**: if a minimal experiment contradicts a "to verify" assumption (e.g., `TextView` nesting, `fetch` streaming body, exports path compatibility, NSH CLI behavior), choose the minimal alternative within SPEC constraints and document it in the PR/Issue; only stop if public protocol/security/acceptance changes.
- **GitHub permissions**: may push branches, open/edit PRs, comment/edit Issues, add existing labels, and merge per policy for `Wade11s/NSH-intelligent-ui`. Must NOT delete the repo, change visibility, force-push, delete `main`, or create/move tags without confirmation.

## Agent roles and delegation

- **Orchestrator** (main Pi session, implementation lead): plans the work, chooses the thinking level per task, creates branches and PRs, spawns worker/reviewer subagents via `rex-subagent`, verifies their results, runs local checks, watches CI, and squash-merges per option B.
- **Worker** (`magpie/group/ds4.1f-1214`): implements the assigned Issue on the assigned branch. Must not commit, push, or merge unless the orchestrator explicitly asks. Reports files changed, verification commands, and blockers.
- **Reviewer** (`magpie/auto/kimi-k3.2-flash`): every PR review is delegated to this reviewer subagent. It MUST read and follow the `open-code-review-delegate` skill, is read-only (no edits), reviews the full PR diff against the base branch, and returns findings with file/line/severity/category. The orchestrator confirms findings are resolved before merging.
- **Thinking level**: chosen dynamically by the orchestrator per Issue/PR based on complexity and risk (no fixed default).
- **Delegation mechanics**: use the `rex-subagent` tools; after reading and verifying a child's result, stop it with `remove: true`; if a spawn fails, do the task in the main session.

## Repo conventions

- Layout: `src/` (protocol, expr, logic, stream, store, ui, prompt), `server/` (Bun gateway/scheduler/tools/eval/check), `lab/` (real test host app), `tests/` (fixtures, curated traces), `scripts/`, `docs/`.
- Built-in components live in `src/ui/` and wrap `nsh/base` / `nsh/base/plot` or primitives; use semantic theme tokens only (no raw hex/RGBA/palette classes).
- High-level widgets are presets over primitives; low-level primitives (`Box`/`Text`/`Canvas`) must stay first-class in registry specs, prompt, and tests.
- Update `lab/DESIGN.md` motion inventory before/with UI changes; keep docs in English.

## Secrets and local data

- `.env.local` is user-managed and gitignored. Never read, print, log, or commit its values. Copy names from `.env.example` only when the user asks.
- Magpie (`http://127.0.0.1:3425`) and TinyFish keys are server-side only (`server/gateway.ts` and server tools); never send them to the client bundle.
- Do not commit `.nsh/`, `lab-artifacts/`, `server/honey.log`, logs, or local traces that may contain secrets.
- Do not install/upgrade NSH components, modify `~/.nsh`, global git config, or user-level agent config without approval. Approved now: `nsh component add web`, `nsh component add macos-linker`, first-time `nsh check` TS7 compiler download.
