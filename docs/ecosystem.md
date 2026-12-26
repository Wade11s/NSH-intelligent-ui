# Ecosystem Guide — Skill, MCP, Example Host, and CLI

This guide covers the coding-agent and host-developer surface around
`nsh-intelligent-ui` (`iui/1`):

| Path | What it is |
|---|---|
| [`skills/nsh-intelligent-ui/SKILL.md`](../skills/nsh-intelligent-ui/SKILL.md) | Agent skill for building NSH apps and tools with `nsh-intelligent-ui` |
| [`server/mcp.ts`](../server/mcp.ts) | Zero-dependency stdio MCP server exposing the protocol spec, `checkAnswer`, and a static render preview |
| [`examples/host-demo/`](../examples/host-demo/) | Self-contained NSH host app: custom theme, host domain component, host tool, logic block, Canvas, and tests |
| [`server/check.ts`](../server/check.ts) | Offline validator CLI over `checkAnswer` |
| [`docs/SPEC.md`](SPEC.md) | Normative protocol, security model, component list, host API |
| [`docs/THEMES.md`](THEMES.md) | Theme ecosystem adapter contract for shadcn-nsh, nsh-longbridge and custom NSH themes |
| [`GLOSSARY.md`](../GLOSSARY.md) | Domain terms |

Every tool and example here is **static or local**: no network requests, no
model calls, no secrets, no GUI required. Visual verification uses the NSH
host app (`nsh run` / `nsh test`) with `<IntelligentAnswer>`.

Commands that run repository scripts assume a local clone. Set once:

```sh
export IUI_CHECKOUT=/absolute/path/to/NSH-intelligent-ui
```

`<PATH_TO_IUI_CHECKOUT>` in JSON/TOML snippets means the same real absolute
path (config files cannot expand shell variables). Host-app commands (`nsh
check`, `nsh build`, `nsh test`, `nsh run`) run from the host app directory.

---

## 1. Skill (`skills/nsh-intelligent-ui/SKILL.md`)

The skill tells a coding agent when and how to build with the package:
rendering `<IntelligentAnswer>` with the 16 default built-ins, overriding or
adding host components via `ComponentSpec`, wiring tools and the gateway,
building the model prompt with `buildSystemPrompt`, validating answers with
`checkAnswer`, and using the MCP server.

`SKILL.md` is self-contained when copied alone: repository scripts are
referenced through `$IUI_CHECKOUT` / `<PATH_TO_IUI_CHECKOUT>`, and docs and
examples use full GitHub URLs, so it works standalone from any host project.
Copying or symlinking the skill directory both work (a symlink stays in sync
with the checkout):

```sh
# User-wide skills directory used by Pi / compatible agents
mkdir -p ~/.agents/skills/nsh-intelligent-ui
cp "$IUI_CHECKOUT/skills/nsh-intelligent-ui/SKILL.md" \
  ~/.agents/skills/nsh-intelligent-ui/SKILL.md

# Or symlink the directory from the checkout
ln -s "$IUI_CHECKOUT/skills/nsh-intelligent-ui" ~/.agents/skills/nsh-intelligent-ui
```

Project-local agent directories (for example `.agents/skills/` or
`.claude/skills/`) work the same way: place the `nsh-intelligent-ui/` skill
directory under them. The skill frontmatter `name` is `nsh-intelligent-ui`;
its description triggers on `IntelligentAnswer`, `iui/1`, `nsh-intelligent-ui`,
`AnswerStore`, IU-Expr/IU-Logic/Canvas, `buildSystemPrompt`, `checkAnswer`,
and the MCP server.

---

## 2. MCP server (`server/mcp.ts`)

A stdio MCP server implemented with Bun built-ins only (no npm packages, no
`@modelcontextprotocol/sdk`). Start it with:

```sh
bun "$IUI_CHECKOUT/server/mcp.ts"
```

In normal use an MCP client spawns it and speaks JSON-RPC 2.0 over stdin/stdout.
The transport is newline-delimited JSON (current MCP stdio framing) and also
accepts `Content-Length` header frames on input for older clients (bounded
header/body sizes; malformed frames return a parse error and resync); all
output is single-line JSON-RPC on stdout. Diagnostics go to stderr only.

Example stdio configuration — replace `<PATH_TO_IUI_CHECKOUT>` with the real
absolute path to your local checkout (JSON/TOML configs cannot expand shell
variables):

```json
{
  "mcpServers": {
    "nsh-intelligent-ui": {
      "command": "bun",
      "args": ["<PATH_TO_IUI_CHECKOUT>/server/mcp.ts"]
    }
  }
}
```

For a TOML-based client (for example Codex):

```toml
[mcp_servers.nsh-intelligent-ui]
command = "bun"
args = ["<PATH_TO_IUI_CHECKOUT>/server/mcp.ts"]
```

Cursor uses the same `mcpServers` JSON shape in `.cursor/mcp.json`; Claude
Code accepts the same snippet in `.mcp.json` / its MCP settings. Consult your
client's documentation for the exact config file location.

Quick manual check:

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | bun "$IUI_CHECKOUT/server/mcp.ts"
```

### Protocol methods

- `initialize` — echoes the client's `protocolVersion` only when it is a
  supported version (`2025-06-18` or `2024-11-05`); otherwise returns
  `2025-06-18`. Returns `capabilities: { tools: { listChanged: false } }` and
  `serverInfo: { name: "nsh-intelligent-ui", version: "0.1.0" }`.
- `notifications/initialized` — notification, no response.
- `ping` — returns `{}`.
- `tools/list` — returns the three tools below with strict JSON Schemas
  (`additionalProperties: false`).
- `tools/call` — returns `{ content: [{ type: "text", text: <JSON> }],
  structuredContent: <payload> }`; argument/tool errors return `isError: true`
  with `text: "Error: ..."` while still matching the request id.
- Unknown method -> JSON-RPC error `-32601 Method not found`; malformed JSON
  line -> `-32700 Parse error` with `id: null` and the server keeps running;
  stdin EOF exits cleanly with code 0.

### Tools

| Tool | Input | Returns |
|---|---|---|
| `get_protocol_spec` | `{ section?: string }` — omit for the outline, a number like `"3.5"`, `"5"`, `"3.5.1"` for one section plus its subsections, or `"all"` | SPEC Markdown (capped at 120,000 chars) or the list of available numbered sections for an unknown section |
| `check_answer` | `{ markdown: string, allowInlineExpressions?: boolean, allowLogic?: boolean }` (max 200,000 chars) | Static `checkAnswer` result: `{ ok, valid, diagnostics, stats, planCount, plansSummary }` against the 16 built-in specs; no tools, actions, logic, or state writes |
| `render_preview` | `{ markdown: string, streaming?: boolean }` | `StreamLexer` normalized Markdown, `heldBack` tail, node plans (first 200, `totalPlans`), diagnostics and stats, plus `finalCheck: { valid, diagnostics, stats }` |

`render_preview` is a **static plan and normalized Markdown preview** — it
does not render pixels. With `streaming: true`, `ok`/`valid`/`diagnostics`
come from the streaming lexer snapshot, so a held-back partial tag is not
reported as `E_TAG_UNCLOSED`; `finalCheck` always reports what the current
final-mode `checkAnswer` pass would return (including an unclosed-tag error
for that partial text). With `streaming: false`, the main result is the
`checkAnswer` final result. For visual output open an NSH host such as
`lab/` or `examples/host-demo/` with `nsh run`.

---

## 3. Validator CLI (`server/check.ts`)

The same pure `checkAnswer` validation is available from the command line:

```sh
bun "$IUI_CHECKOUT/server/check.ts" --help
bun "$IUI_CHECKOUT/server/check.ts" answer.md
cat answer.md | bun "$IUI_CHECKOUT/server/check.ts" -
bun "$IUI_CHECKOUT/server/check.ts" --no-logic --spec builtin answer.md
```

Exit codes: `0` no error diagnostics (warnings allowed), `1` error diagnostics
present, `2` usage/IO/spec error. Output is JSON `{ ok, diagnostics, stats }`.

---

## 4. Example host project (`examples/host-demo/`)

A complete offline NSH TSX app that depends on this repository by path
(`nsh.json` `"dependencies": { "nsh-intelligent-ui": { "path": "../.." } }`).

What it demonstrates:

- **Custom theme/skin** in `nsh.json` `"theme"` (`cssVars.theme/light/dark`)
  overriding `radius`, surfaces, `primary`, `muted`, `border`, and `chart-1..5`
  with a warm-teal palette; the built-in components pick it up without code
  changes (no raw colors in component source).
- **Host domain component** `StockQuote` in `host-components.tsx`, declared
  with `defineComponentSpec` (allowlisted props, `source: true`, example) and
  rendered with semantic theme tokens only; registered via
  `components={{ StockQuote: { spec, impl } }}` alongside the default 16
  built-ins.
- **Host client tool** `quote.lookup` in `host-tools.ts` (deterministic local
  mock, no network), passed via `tools={quoteTools}` and invoked from the
  answer with `call('quote.lookup', { symbol: 'ACME' }, 'quote')`, which writes
  the result into `state.quote`.
- **Bounded IU-Logic + primitives**: `sharesFor` / `drawBudget` functions in a
  `logic` block, `<Box>` layout, `<Text>`, `<Canvas>` drawing with theme-token
  colors, `<Slider>`, `<Stat>`, and `<Button>`, with `allowLogic` and
  `allowInlineExpressions` enabled.
- **Theme adapter** in `theme-adapter.ts`: `defineAnswerTheme({ id: "host-demo" })`
  wired through `themeAdapter={hostDemoThemeAdapter}`; the demo's `nsh.json`
  already defines the standard semantic token contract, so no token mapping is
  needed. See `docs/THEMES.md` for `tokenMap`, `theme`, and component overrides.
- **Tests** in `App.test.tsx`: pure `checkAnswer` + `buildSystemPrompt` checks
  and headless UI rendering with a real button press through the host tool.

Run it from `examples/host-demo/`:

```sh
cd "$IUI_CHECKOUT/examples/host-demo"
nsh check --format json .
nsh build App.tsx
nsh test
nsh run                              # macOS AppKit window (dev mode)
nsh run --target web                 # Web host (after: nsh component add web)
```

`nsh test` is the hardened primary gate; `nsh run` is a development mode and
is not security proof. On a fresh checkout `nsh.lock` already pins the local
path dependency (`"path": "../.."`).

**Moving this example outside the checkout**: update
`dependencies["nsh-intelligent-ui"].path` in `nsh.json` to your checkout path
(or run `nsh add --path <checkout>` from the example directory), then refresh
`nsh.lock` by running `nsh update` (or `nsh check` / `nsh build`) so the new
path is locked.

---

## 5. Host integration links

- Protocol and security model: [`docs/SPEC.md`](SPEC.md) (§3 protocol, §4
  security, §5 built-ins, §7 host integration).
- Terms: [`GLOSSARY.md`](../GLOSSARY.md).
- Local gateway (optional, server-side tools/early-trigger patches):

  ```sh
  cd "$IUI_CHECKOUT"
  cp .env.example .env.local    # fill values locally; never commit .env.local
  bun server/gateway.ts         # loopback 127.0.0.1:8788 by default
  curl -s http://127.0.0.1:8788/health
  ```

  `POST /answer` proxies a model stream as `iui/1` SSE Frames
  (`answer.meta`, `answer.delta`, `answer.patch`, `answer.done`,
  `answer.error`, `reasoning.delta`). Clients ingest frames with
  `store.ingest(frame)` or `readAnswerFrames(response)`. Server tools
  `weather.forecast` (Open-Meteo) and `image.search` (TinyFish) run only
  server-side; keys stay in `.env.local` / the server environment and never
  reach the client bundle.

- Repository verification: `cd "$IUI_CHECKOUT" && bash scripts/dev-check.sh`
  runs the no-eval audit, `nsh check` / `nsh build` / hardened `nsh test` for
  `lab/` and `examples/host-demo/`, and `bun test server` (including
  `server/mcp.test.ts`).
