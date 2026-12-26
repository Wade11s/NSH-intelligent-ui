---
name: nsh-intelligent-ui
description: 'Build streaming generative UI answers with NSH Intelligent UI (`iui/1`): render model Markdown plus controlled components using <IntelligentAnswer>, register host domain components/tools with ComponentSpec, build the model prompt with buildSystemPrompt, validate answers with checkAnswer, wire the local gateway, or use the stdio MCP server. Use for `nsh-intelligent-ui`, `iui/1`, `IntelligentAnswer`, `AnswerStore`, IU-Expr/IU-Logic/Canvas, or `nsh-intelligent-ui/prompt`.'
---

# NSH Intelligent UI (`iui/1`)

A generative UI protocol and runtime for Native Shell (NSH) apps: a model's
streaming Markdown answer can contain controlled PascalCase component tags
(`<Card>`, `<Slider>`, `<Chart>`, `<Box>`, `<Text>`, `<Canvas>`, ...), inline
`{expr}` interpolation, and bounded `logic` fenced blocks. The host renders it
with `<IntelligentAnswer>` over `nsh/base` using semantic theme tokens only.

**Hard safety model** (P0): no arbitrary JavaScript, no `eval`/`new Function`,
no `class`/`style` passthrough, no raw CSS/hex from the model. Only three
bounded AST/recorder interpreters run model-authored content: IU-Expr,
IU-Logic (`logic` blocks), and the Canvas command recorder. Prop allowlists,
URL/image allowlists, and budgets are enforced. Details:
[docs/SPEC.md](https://github.com/Wade11s/NSH-intelligent-ui/blob/main/docs/SPEC.md)
and
[GLOSSARY.md](https://github.com/Wade11s/NSH-intelligent-ui/blob/main/GLOSSARY.md).

**Scope**: pure TSX, `nsh 0.10.x` (`nsh.json` `"nsh": ">=0.10, <0.11"`), macOS
desktop + Web. No npm dependencies in `src/`.

## Paths in this skill

This skill is self-contained when copied into any agent skills directory: docs
and examples are linked with full GitHub URLs, and repo scripts are referenced
through a local clone of https://github.com/Wade11s/NSH-intelligent-ui. Set:

```sh
export IUI_CHECKOUT=/absolute/path/to/NSH-intelligent-ui
```

`<PATH_TO_IUI_CHECKOUT>` below means that same absolute path (use it in JSON or
TOML configs that cannot expand shell variables). Run host-app commands
(`nsh check`, `nsh build`, `nsh test`, `nsh run`) from the host app directory;
run repo scripts from anywhere with `bun "$IUI_CHECKOUT/server/..."`, or from
`$IUI_CHECKOUT` for `bash scripts/dev-check.sh`.

## When to use it

- Emit **plain Markdown** for chit-chat, explanations, definitions, ordinary
  code snippets, simple lists. Do not force components.
- Use **IUI components** for comparison, visualization, interactive
  calculation, forms, charts, diagrams, and simulations. Prefer high-level
  widgets when they fit; use `Box`/`Text`/`Canvas` + a `logic` block for
  unanticipated layouts, diagrams, and derived computations.
- Use **`buildSystemPrompt`** to give the model the authoritative component and
  tool contract, and **`checkAnswer`** (or `bun "$IUI_CHECKOUT/server/check.ts"`)
  to validate candidate answers statically.
- Use the **MCP server** (`bun "$IUI_CHECKOUT/server/mcp.ts"`) when an external
  coding agent needs the SPEC, `checkAnswer`, or a streaming preview without a
  GUI.

## 1. Add the package to an NSH host app

The package is an nshm (`nsh-intelligent-ui`) installed by path or lockfile:

```sh
# from the host app directory; point at your local checkout
nsh add --path "$IUI_CHECKOUT"
```

Equivalent manual manifest entry (see
[lab/nsh.json](https://github.com/Wade11s/NSH-intelligent-ui/blob/main/lab/nsh.json)
and
[examples/host-demo/nsh.json](https://github.com/Wade11s/NSH-intelligent-ui/blob/main/examples/host-demo/nsh.json)):

```json
{
  "dependencies": {
    "nsh-intelligent-ui": { "path": "<PATH_TO_IUI_CHECKOUT>" }
  }
}
```

Package export specifiers (`nsh.json` `exports`):

| Import | Use |
|---|---|
| `nsh-intelligent-ui` | `<IntelligentAnswer>`, `createAnswerStore`, `defineComponentSpec`, protocol/store/expr/logic/stream/UI exports, `builtinSpecs`, `buildSystemPrompt`, `checkAnswer` |
| `nsh-intelligent-ui/prompt` | Prompt builder and pure validator for TSX or Bun (`builtinSpecs`, `buildSystemPrompt`, `checkAnswer`, `runCheckCli`) |
| `nsh-intelligent-ui/ui` | Built-in component implementations and specs (`builtinComponents()`, per-group maps, Canvas recorder helpers) |

(`nsh-intelligent-ui/server` and `/testkit` exist as reserved export entries;
server-side code currently runs from the repo's `server/` directory.)

**Done when**: `nsh check --format json .` and `nsh build App.tsx` succeed in
the host app with zero errors and zero warnings.

## 2. Render a default answer

All **16 built-ins** are registered automatically — no `components` map is
needed: `Box`, `Text`, `Canvas`, `Card`, `Row`, `Slider`, `Switch`, `Checkbox`,
`Input`, `Select`, `Button`, `Stat`, `Progress`, `Chart`, `Diff`, `Image`.

```tsx
import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const answer = `# Hello

<Card title="Scale">
  <Slider bind="bagels" initial={3} min={1} max={12} label="Bagels" />
  <Text>Flour: {round((state.bagels ? state.bagels : 3) * 60)} g</Text>
</Card>`;

export function App() {
  return (
    <View class="flex-1 bg-background p-3">
      <IntelligentAnswer source={answer} />
    </View>
  );
}

mount(App);
```

`<IntelligentAnswer>` props (from `IntelligentAnswerProps`):

| Prop | Meaning |
|---|---|
| `source` | Raw IUI Markdown string or reactive `() => string` accessor |
| `streaming` | `true` while tokens are still arriving (holds back incomplete tags, virtual-closes containers) |
| `store` | Optional host-owned `AnswerStore`; created/disposed by the component when omitted |
| `components` | Override built-in impls or add/override specs (see §3) |
| `themeAdapter` | Optional `AnswerThemeAdapter` from `nsh-intelligent-ui/theme`; component overrides apply below `components`; token layer via host theme/`resolveAnswerTheme` (`docs/THEMES.md`) |
| `tools` | Client tools `Record<string, (args, { signal }) => unknown \| Promise<unknown>>` for `call(...)` actions |
| `allowedImageHosts` | Host allowlist for remote `https:` images (exact host or `*.example.com`). **Default empty**: remote `https:` images are blocked; loopback `http://` (`localhost`, `127.0.0.0/8`, `[::1]`) stays allowed for local dev |
| `allowInlineExpressions` | Default `true`; inline `{expr}` interpolation |
| `allowLogic` | Default `true`; `logic` blocks and `Canvas` draw functions |
| `onEvent`, `onOpenUrl`, `onDiagnostic` | Host callbacks (`emit(...)`, allowlisted links `https:`/`mailto:`, diagnostics collector) |
| `class`, `style` | Root layout only (host-controlled, never model-controlled) |

**Done when** the host renders the answer with valid theme-token styling and no
`W_*`/`E_*` diagnostics in `onDiagnostic` for the happy path.

## 3. Host components: override or extend

Use `defineComponentSpec` from `nsh-intelligent-ui`; it validates and throws
`ComponentSpecError` on invalid specs (PascalCase name, `IUI` prefix reserved,
props allowlist, `class`/`style`/`children` forbidden).

```tsx
import { Text, View } from "nsh";
import { defineComponentSpec } from "nsh-intelligent-ui";

export const stockQuoteSpec = defineComponentSpec({
  name: "StockQuote",
  summary: "Ticker, latest price and daily change.",
  props: {
    symbol: { type: "string", required: true, description: "Ticker symbol" },
    price: { type: "number" },
    change: { type: "number" },
    currency: { type: "enum", enum: ["USD", "EUR", "GBP"], default: "USD" },
  },
  events: { onPress: {} },
  children: "none",          // "none" | "blocks" | "inline"
  position: "block",         // "block" | "inline"
  binding: false,            // true enables bind/initial shorthand
  source: true,              // allows source/args/data binding
  examples: ['<StockQuote symbol="ACME" price={state.quote ? state.quote.price : 0} />'],
});

export function StockQuoteImpl(props: Record<string, any>) {
  return (
    <View class="gap-1 rounded-(--radius) border border-border bg-card p-3">
      <Text class="text-sm text-card-foreground">{`${props.symbol} quote`}</Text>
    </View>
  );
}
```

Register with `components`:

```tsx
<IntelligentAnswer
  source={answer}
  components={{
    // Plain function: replaces implementation only, keeps the built-in spec.
    Button: MyButton,
    // Full registration: replaces both spec and implementation (or adds a new component).
    StockQuote: { spec: stockQuoteSpec, impl: StockQuoteImpl },
  }}
/>
```

Component implementation props receive the allowlisted model props as
reactive getters plus runtime props: `data: () => unknown` (node data slot),
`state` (`get/set/has/reset/getInitial`), `key`, `id`, `children` (for
containers), and canvas/runtime helpers. Read props where used in JSX; do not
destructure them in the parameter or copy them into a local `const` in the
component body. Handle `props.data()` loading (`undefined`), error
(`{ error: string }`), and empty states; never throw (a per-node
`ErrorBoundary` renders a stable fallback and `E_COMPONENT_THREW`).

Style with semantic theme tokens only (`bg-card`, `text-muted-foreground`,
`border-border`, `rounded-(--radius)`, `text-primary`, `chart-*`, ...). Theme
skins are host `nsh.json` `theme.cssVars` (`theme`/`light`/`dark`) values; do
not write raw hex, `rgb()`/`hsl()`, or palette classes in component code.
For shadcn-nsh / nsh-longbridge / custom theme ecosystems, use
`nsh-intelligent-ui/theme`: `defineAnswerTheme({ id, tokenMap, theme, components })`,
`resolveAnswerTheme(adapter, hostTheme)` (host tokens win; reports
`missingTokens`), and pass `themeAdapter={adapter}` to `<IntelligentAnswer>`.
Built-ins already consume the shadcn-style semantic token contract, so
standard presets need no token mapping. See `docs/THEMES.md`.

Pass custom specs into the prompt builder and validator so the model and
`checkAnswer` see them:

```ts
import { builtinSpecs, buildSystemPrompt, checkAnswer } from "nsh-intelligent-ui/prompt";

const specs = [...builtinSpecs(), stockQuoteSpec];
const prompt = buildSystemPrompt({ specs, tools: { "quote.lookup": "Mock quote lookup" } });
const report = checkAnswer(answer, { specs, tools: ["quote.lookup"] });
```

**Done when** `buildSystemPrompt({ specs })` includes the new component section,
`checkAnswer` accepts it with your specs, and `nsh check`/`nsh build` are clean.

## 4. Streaming, store ownership, and tools

`AnswerStore` owns the answer-scoped state cells, data slots, raw/reasoning
text, finished/error flags, and diagnostics. **Keep one store per message id
outside `List` rows** (for example a `Map<messageId, AnswerStore>`); never
create stores or persistent signals inside a `List` row/cell. Dispose on
message removal (`store.dispose()`). Host-supplied stores are disposed by the
host, not by `<IntelligentAnswer>`.

**No-gateway mode** (host handles stream):

```tsx
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

const store = createAnswerStore({ tools });
store.pushDelta(chunk);              // append model content tokens
// or store.ingest(frame) for iui/1 Frames
store.finish("stop");                // or fail(code, message)

// In JSX: source={store.raw} is a reactive accessor; pass streaming reactively.
<IntelligentAnswer
  source={store.raw}
  streaming={store.streaming()}
  store={store}
  tools={tools}
  allowLogic={true}
/>
```

Notes: `store.getText()` reads untracked — use `store.raw` as the `source`
accessor for live updates. `store.streaming()` is a reactive accessor.

**Client tools** are invoked by `call(...)` actions in the document:
`call('quote.lookup', { symbol: 'ACME' }, 'quote')` calls
`tools['quote.lookup'](args, { signal })` and writes the result into
`state.quote` (`intoKey`). Tool errors record `W_ACTION_FAILED` /
`W_UNKNOWN_TOOL` and never throw into the UI. `source="toolName"` components
need a unique literal `id`; their data slot is filled by gateway
`answer.patch` frames (`store.ingest`) or by host `store.patch(id, data)` /
`store.patchError(id, message)`. `createAnswerStore({ sources })` accepts
`SourceScheduler` hooks (`attach(store)`, `dispose()`) when a host wires
custom client-side source scheduling.

**Gateway mode** (`bun "$IUI_CHECKOUT/server/gateway.ts"`, loopback
`127.0.0.1:8788` by default):

```ts
import { readAnswerFrames } from "nsh-intelligent-ui";

const response = await fetch("http://127.0.0.1:8788/answer", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ model, messages }),
});
for await (const frame of readAnswerFrames(response)) store.ingest(frame);
```

Gateway endpoints: `GET /health`, `GET /models` (Magpie proxy), `POST /answer`
(SSE of `iui/1` Frames: `answer.meta`, `answer.delta`, `reasoning.delta`,
`answer.patch`, `answer.done`, `answer.error`), `GET /traces`,
`GET /traces/:id`, `GET /replay/:id`, honeypot `/honey`. Server-side source
tools `weather.forecast` (Open-Meteo) and `image.search` (TinyFish) run early
and emit `answer.patch`; API keys live only in the server environment /
`.env.local` (gitignored, never committed or logged) and never reach the client
bundle. Default bind is loopback; do not expose the gateway/Magpie to the LAN.

**Done when** drag/toggle/input state survives later streamed tokens and is
not reset by remounts; tool results arrive via `call`/patch without leaking
keys.

## 5. Protocol rules the model must follow

Full normative text: [SPEC §3](https://github.com/Wade11s/NSH-intelligent-ui/blob/main/docs/SPEC.md).
Keep these in the prompt (already serialized by `buildSystemPrompt`):

- **Tags**: exact PascalCase names from the registry only; interactive
  components on their own line and self-closing; containers (`children:
  "blocks"`/`"inline"`) with matching close tags; no HTML, dotted/hyphenated
  or lowercase tags, no `IUI` prefix, no spread `{...props}`; `class`/`style`
  are dropped with `W_UNKNOWN_PROP`. Attribute forms: `"literal"`,
  `{expr}`, or boolean shorthand.
- **Inline `{expr}`** (read-only IU-Expr; roots `state`, `data`, `answer`,
  `props`): pure functions `round`, `floor`, `ceil`, `abs`, `min`, `max`,
  `clamp`, `format`, `percent`, `len`, `join`, `lower`, `upper`, `str`, `num`,
  `not`, plus `Math.round/floor/ceil/abs/min/max/pow/sqrt`. No state writes,
  no `call`/`emit`, no actions in prose. Budgets: ≤128 AST nodes, depth ≤24,
  steps ≤1000.
- **Actions** on event props (`onPress`, `onChange`, ...): `set('path', expr)`,
  `toggle('path')`, `inc('path', expr?)`, `reset('path')`, `seq(...)`,
  `call('tool', args?, 'intoKey'?)`, `emit('name', payload?)`; arrow wrapper
  `onChange={(v) => set('day', v)}` (`$value`/`$event`) is accepted. Prefer
  `bind="path"` (with optional `initial`) on binding controls.
- **IU-Logic (`logic` fenced block)**: `function` declarations only; `const`/
  `let`, local assignments, `state.x = expr`, `if`/`else`, `for`, `while`,
  `return`, `break`, `continue`, action statements, expression statements.
  Forbidden: `async`/`await`, classes, `new`, `delete`, nested functions,
  arrows/closures, `eval`/`Function`/`import`/`require`, timers, regex,
  `Date`, randomness, DOM/NSH/network/storage. Place the `logic` block
  **before** controls/expressions/Canvas that call its functions. Modes:
  action mode (transactional writes, rollback on error/budget), read-only
  expression mode (writes/actions rejected with `W_LOGIC_WRITE_IN_EXPR`),
  Canvas draw mode (read-only for state/actions; drawing commands allowed).
  Budgets: block ≤32 KB, ≤100 functions, ≤4,000 AST nodes/function, ≤5,000
  steps/call, call depth ≤32, `maxCanvasOps` 500.
- **Canvas**: `<Canvas draw="fnName" label="Accessibility label" height={180} />`
  calls `fnName(w, h)` in draw mode. Commands: `clear(fill?)`,
  `rect(x, y, w, h, opts?)`, `line(...)`, `circle(...)`, `path(points,
  opts?)`, `text(x, y, text, opts?)`. Colors must be theme token names
  (`background`, `foreground`, `card`, `muted-foreground`, `primary`,
  `secondary`, `accent`, `destructive`, `border`, `chart-1`..`chart-5`, ...)
  or `"none"` where allowed; raw hex/CSS colors/gradients are rejected.
- **Generic props**: `id` (stable node key; required unique when `source` is
  used), `data` (expr), `source` (tool name string), `args` (expr object).
  `loading`/`error` are ignored; components render their own states.
- **Size/budget defaults**: `maxAnswerChars=100,000`, `maxNodes=500`,
  `maxStateKeys=200`, `maxDataSlotBytes=1 MiB`, `maxDiagnostics=100`.
  Diagnostics degrade locally (never blank screen): unknown component renders
  its text/children, bad props drop to defaults, expression errors fall back,
  thrown components are caught by a per-node `ErrorBoundary`.

**Done when** every candidate answer returns `stats.valid === true` from
`checkAnswer` and has no unexpected diagnostics; fix parse errors rather than
suppressing them.

## 6. Prompt builder and validator

```ts
import {
  PROMPT_VERSION,
  buildSystemPrompt,
  builtinSpecs,
  checkAnswer,
} from "nsh-intelligent-ui/prompt"; // or "nsh-intelligent-ui"

const specs = [...builtinSpecs(), stockQuoteSpec];
const prompt = buildSystemPrompt({
  specs,
  tools: {
    "quote.lookup": { description: "Look up a quote", args: { symbol: "string" } },
  },
  examples: [],      // optional extra few-shot Markdown answers
  locale: "en",      // default "en"
});

const result = checkAnswer(answerMarkdown, {
  specs,
  tools: ["quote.lookup"],
  allowInlineExpressions: true,
  allowLogic: true,
});
// result = { plans, diagnostics, stats } — pure: no tool calls, no actions,
// no state writes, no logic execution. result.stats.valid is true when no
// error-severity diagnostics were emitted.
```

`buildSystemPrompt` is deterministic and versioned (`PROMPT_VERSION`): it
serializes every `ComponentSpec` (including `Box`/`Text`/`Canvas` primitives
and host-added specs), the tool list, expression/action/logic/Canvas rules, and
golden few-shot examples. Cache-bust by `PROMPT_VERSION` / spec digest.

CLI equivalent of `checkAnswer` (exit `0` = no errors, `1` = errors, `2` =
usage/IO/spec error):

```sh
bun "$IUI_CHECKOUT/server/check.ts" --help
bun "$IUI_CHECKOUT/server/check.ts" answer.md
cat answer.md | bun "$IUI_CHECKOUT/server/check.ts" -
bun "$IUI_CHECKOUT/server/check.ts" --no-logic --spec builtin answer.md
```

**Done when** the generated prompt includes every host component/tool and
`checkAnswer` + the CLI agree on your fixtures.

## 7. MCP server and docs

Run the zero-dependency stdio MCP server (spawned by MCP clients):

```sh
bun "$IUI_CHECKOUT/server/mcp.ts"
```

MCP client stdio config (replace `<PATH_TO_IUI_CHECKOUT>` with the real
absolute path to your local checkout; JSON/TOML configs cannot expand shell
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

Tools: `get_protocol_spec` (SPEC outline/sections/`all`), `check_answer`
(static `checkAnswer` over built-in specs), `render_preview` (`StreamLexer`
normalized Markdown + held-back tail + node plans; in `streaming: true` mode a
held-back partial tag is not an error and `finalCheck` reports the current
final-mode check result; **no pixels** — use an NSH host for visual output).
Configure clients and read the full ecosystem guide at
https://github.com/Wade11s/NSH-intelligent-ui/blob/main/docs/ecosystem.md. A
working host example lives at
https://github.com/Wade11s/NSH-intelligent-ui/tree/main/examples/host-demo.

## 8. Verification loop

Run from the host app directory:

```sh
nsh check --format json .            # type check + source checks
nsh build App.tsx                    # bundle + bytecode; warnings are findings
nsh test                             # hardened headless tests (primary gate)
nsh run                              # macOS AppKit dev window (dev mode only)
nsh run --target web                 # Web after: nsh component add web
```

Repository-level gate (library + lab + example + server tests):

```sh
cd "$IUI_CHECKOUT" && bash scripts/dev-check.sh
# audit-no-eval + nsh check/build/test (lab + example) + bun test server
```

Security and acceptance require hardened `nsh test` or packaged builds; `nsh
run` is a dev mode and is not proof of hardening. Never commit `.env.local`,
`.nsh/`, logs, or traces containing secrets. Report upstream NSH defects rather
than forking NSH.
