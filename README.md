# NSH-intelligent-ui

A **Generative UI protocol and runtime** for Native Shell (NSH): render a model's streaming text answer as native-feeling, interactive, themeable, safely embeddable UI.

- **Protocol**: `iui/1` (Markdown + PascalCase controlled components + restricted expressions/actions; bounded IU-Logic blocks; no arbitrary JS/`eval` in P0)
- **Form**: pure TSX nshm (`nsh-intelligent-ui`, installable with `nsh add`, zero Rust/npm dependencies) + an optional Bun reference server + a real test host (`lab/`)
- **Core idea**: reuse `nsh/base`'s `TextView` typography and `nsh/base` / `nsh/base/plot` controls; low-level primitives (`Box`/`Text`/`Canvas`) + bounded `logic` blocks let the model compose unanticipated layouts/diagrams/calculations; built-ins consume theme tokens with zero config; hosts can override implementations and register domain components/tools; streaming state is owned by `AnswerStore`.

## Scope (confirmed)

- Platforms: **macOS desktop + Web browser** for the initial release
- NSH version: **0.10.x** major line (manifest range `>=0.10, <0.11`)
- Language: **pure TSX only; no Rust crates/nshm in the initial release**
- Web is part of the P0 gate; `Diff` is a P0 component; `allowInlineExpressions` defaults to true
- P0 primitives: `Box`, `Text`, `Canvas` (token-only drawing); P0 logic: bounded `logic` fenced blocks (`allowLogic` default true); no arbitrary JS, no Rust
- All documentation in English

## Docs

- [docs/SPEC.md](docs/SPEC.md) — full protocol, architecture, security model, component list, host API, real test environment, definition of done
- [docs/THEMES.md](docs/THEMES.md) — theme ecosystem adapter contract (token mapping, `defineAnswerTheme`, `resolveAnswerTheme`, component overrides)
- [GLOSSARY.md](GLOSSARY.md) — domain glossary
- [GitHub Issues](https://github.com/Wade11s/NSH-intelligent-ui/issues) — milestones and 31 executable sub-issues with acceptance criteria and dependencies
- [GitHub Milestones](https://github.com/Wade11s/NSH-intelligent-ui/milestones) — M0 Foundation through M5 Future

## Status

P0 complete (v0.1.0): all M0–M4 issues are closed and verified — protocol/runtime, 16 built-in components, `Box`/`Text`/`Canvas` primitives and bounded IU-Logic, local gateway/tools, the real `lab/` host, all seven real scenarios, security red-team, multi-model evaluation, and macOS/Web verification. M5 future items (Html escape hatch, QuickJS sandbox, TSX artifact, ecosystem, mobile verification) are implemented with documented limitations.

Evidence lives in `docs/SPEC.md` §8.4, `docs/SCENARIOS.md`, `docs/SECURITY-REPORT.md`, `docs/EVAL-REPORT.md`, and `docs/qa/`. Known follow-ups: manual VoiceOver sign-off, the packaged-Web streaming repaint finding in `docs/qa/web.md`, and the M5 limitations documented in `docs/QUICKJS-SANDBOX.md`, `docs/TSX-ARTIFACT.md`, and `docs/html-escape.md`.

## Architecture at a glance

~~~text
model stream (Markdown + <Slider> / <Card> / <Chart> / <Diff> / <Box> / <Text> / <Canvas> ...)
   + logic fenced blocks (bounded JS-like functions -> AST interpreter, budgets, transactions)
   -> client StreamLexer (hold back partial tags, rewrite to internal markers, virtual closure)
   -> <TextView mdx renderCustom> + answer-ui primitives/widgets
   -> AnswerStore (state cells / data slots / diagnostics)
~~~

Design rationale and trade-offs: SPEC §8.5. Real test environment baseline (local Magpie 21 models, Open-Meteo/TinyFish, nsh 0.10.1): SPEC §8.1.

## Quick start (default built-ins)

All 16 built-in components are registered by default — no `components` map is
required:

~~~tsx
import { IntelligentAnswer } from "nsh-intelligent-ui";

export function App() {
  return (
    <IntelligentAnswer
      source={'<Card title="Hi"><Slider bind="v" min={0} max={10} label="V" /></Card>'}
    />
  );
}
~~~

Hosts can still override or extend built-ins via `components`:

- `components={{ Button: MyButton }}` replaces the implementation while keeping
  the built-in `Button` spec (prop allowlist, types and required props still
  apply).
- `components={{ Card: { spec: myCardSpec, impl: MyCard } }}` replaces both spec
  and implementation; new custom components are registered the same way.

The built-in UI layer is also exported from `nsh-intelligent-ui/ui`
(`builtinComponents()`, implementations, per-group maps and Canvas recorder
helpers). See `lab/DESIGN.md` for tokens, motion inventory and the design QA
checklist in `docs/qa/checklist.md`.

## Ecosystem

- [skills/nsh-intelligent-ui/SKILL.md](skills/nsh-intelligent-ui/SKILL.md) — agent skill for building NSH hosts with `nsh-intelligent-ui` (default built-ins, host components/tools, prompt builder, `checkAnswer`, gateway, MCP)
- [server/mcp.ts](server/mcp.ts) — zero-dependency stdio MCP server (`get_protocol_spec`, `check_answer`, `render_preview`); configuration and usage in [docs/ecosystem.md](docs/ecosystem.md)
- [examples/host-demo/](examples/host-demo/) — self-contained NSH host app with a custom theme, host domain component (`StockQuote`), local host tool, logic block, Canvas, and tests
- [website/](website/) — shadcn-nsh-style component documentation, multi-turn Chat Playground (`/chat/`) and live NSH Web player showcase (`bun website/scripts/build.ts && bun website/serve.ts` → `http://127.0.0.1:4321/`)
- [docs/ecosystem.md](docs/ecosystem.md) — skill install, MCP client config, example walkthrough, validator CLI (`bun server/check.ts`) and protocol links
- [docs/THEMES.md](docs/THEMES.md) — theme ecosystem adapter: token contract, `nsh-intelligent-ui/theme` API, shadcn-nsh/longbridge/custom theme integration and component overrides

## Development (scaffold)

- `bash scripts/dev-check.sh` — static no-eval audit + `nsh check` + `nsh build` + hardened `nsh test` (headless, primary gate).
- `nsh run lab` — macOS AppKit host; `nsh test --attach` drives a running window.
- `nsh run lab --target web` — Web host (after `nsh component add web`).
- `bun server/gateway.ts` — local gateway (`127.0.0.1:8788` by default); copy `.env.example` to `.env.local` first (gitignored, never committed).
- Test order: `nsh test` first, then e2e. Web pages are verified with **Ego Lite** (`ego-browser` skill), not `agent-browser`.
- Agent rules live in `AGENTS.md`; task tracking is GitHub Issues only (no local `ISSUES.md`).
