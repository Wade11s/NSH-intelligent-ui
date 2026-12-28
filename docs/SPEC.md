# NSH-intelligent-ui — Overall SPEC (v0.3, English)

> Status: P0 implemented and verified. Protocol version `iui/1`. Normative keywords: **MUST / MUST NOT / SHOULD / MAY**.
> Companion docs: [GLOSSARY.md](../GLOSSARY.md) (terms). Milestones and sub-issues are tracked on GitHub: https://github.com/Wade11s/NSH-intelligent-ui/issues (milestones M0–M5; issue titles `[IU-xxx] ...`).
> All NSH API statements are grounded in the local `nsh 0.10.1` `.nsh/types` and nsh.dev docs. Items marked "to verify" MUST be proven with a minimal experiment in their issue before implementation.

---

## 1. Positioning, Goals, Non-Goals

### 1.1 One-sentence positioning

**NSH-intelligent-ui is a Generative UI protocol and runtime for the Native Shell ecosystem**: it lets any NSH app render a model's streaming text answer as native-feeling, interactive, themeable, safely embeddable UI, with skin and component implementations replaceable by the host.

The product form is a distributable **TSX nshm (`nsh-intelligent-ui`)**, plus an optional server-side reference implementation, a real-environment test host (`lab/` + local gateway), and coding-agent support (Skill/MCP). It is **not** a standalone AI chat app, and **not** another UI skin library.

### 1.2 Goals (P0 MUST achieve)

1. **Inline rendering of everyday answers**: one answer can mix Markdown prose with controlled components; components appear and become interactive while the stream is still in progress.
2. **No state reset during streaming**: user interaction with a completed component (drag slider, toggle, type) MUST survive later tokens; completed blocks MUST NOT remount.
3. **Good defaults + host-replaceable skin**: default components consume NSH semantic theme tokens only; after `nsh add` the host needs no `nsh.json` theme edits; host `ui` components can override or extend built-ins.
4. **Safe by default**: P0 never executes model-written arbitrary JS (no `eval`, no dynamic functions, no scripts); only bounded AST interpreters (IU-Expr, IU-Logic, Canvas command recorder) run model-authored logic; prop allowlists, no arbitrary class/style passthrough, URL/image allowlists, and verifiable zero data exfiltration.
5. **Unanticipated interfaces, not just preset widgets**: low-level tokenized primitives (`Box`, `Text`, `Canvas`) and bounded logic functions (`logic` fenced blocks, §3.5.1) let the model compose layouts, diagrams and stateful computations beyond the built-in widget list, matching the Blog's "low-level primitives + JS-like interactivity" intent without arbitrary JS.
6. **Embeddable / extensible**: hosts can register domain components and tools; framework integration paths are explicit (initial release: pure TSX host apps, including hosts that already have their own Rust where our package adds none).
7. **Real verification loop**: real models (local Magpie gateway, 21 models) + real tools (Open-Meteo / TinyFish) + real hosts (macOS window + real browser) + trace record/replay + hardened headless tests + honeypot red team, runnable locally with reports.

### 1.3 Confirmed initial scope (resolved)

| Decision | Answer |
|---|---|
| Platforms | **macOS desktop + Web browser only** for the initial release. iOS / Android / Linux / Windows / TUI are out of scope (code stays platform-neutral; untested targets are not claimed). |
| NSH version | Local major line: **`nsh 0.10.x`** (manifest range `>=0.10, <0.11`). |
| Language | **Pure TSX only. No Rust crates/nshm in the initial version.** |
| Web gate | **Web is part of the P0 completion gate** (requires `nsh component add web`). |
| Diff component | **`Diff` is P0 required** (not a stretch item). |
| Inline expressions | `allowInlineExpressions` defaults to **true**. |
| Low-level primitives | **`Box`, `Text`, `Canvas` (safe token-only drawing commands) are P0 required**, alongside high-level widgets. |
| Model-authored logic | **Bounded IU-Logic blocks (`logic` fenced blocks, JS-like statement subset, AST-interpreted, transactional, budgeted) are P0; `allowLogic` defaults to true.** No arbitrary JS/`eval`; a full JS sandbox stays deferred. |
| HTML escape hatch | **Deferred**; P0 exposes no `Html`/`WebView`. Interface and gating rules are documented (§4.2); host capability components cover P0 gaps. |

### 1.4 Non-goals (P0)

- Rewriting the Markdown parser: Markdown layout reuses `TextView` from `nsh/base`.
- Replacing `nsh/base` behavior components or skin libraries (`nsh-longbridge`/`shadcn-nsh` are optional overrides, not dependencies).
- Live compiling/hot-reloading whole TSX projects (deferred P2 / official `mcp.nsh.dev` territory).
- Model hosting, prompt orchestration platforms, accounts/billing/conversation storage.
- Allowing the model to write arbitrary JavaScript: no `eval`/dynamic code/string execution. Only the bounded IU-Logic subset (§3.5.1) and Canvas recorder API are allowed.
- Arbitrary CSS/HTML or theme-independent styling from the model: primitives accept token/enum props only.

---

## 2. Architecture and Repository Layout

### 2.1 Four-stage data flow

~~~text
model token stream (SSE: reasoning_content / content)
        |
        v  server (optional)
[Prompt contract] -> model emits IUI Markdown
        v  server early-trigger scheduler (optional)
scan tags -> closed source component -> call tool -> emit patch frame
        |
        v  client (required)
raw text (StreamLexer, SPEC 3.3)
   |- holds back an incomplete "<Tag" tail (never flashes raw markup)
   |- rewrites recognized tags into internal markers:
   |    <IUINode key="..."/>  and  <IUIGroup key="...">...</IUIGroup>
   |- parses attrs (literal vs expression), compiles AttrPlan / ActionPlan, builds NodePlan
   '- appends virtual closers for open containers
        v
<TextView markdown={normalized} options={{ mdx: true, streaming }} renderCustom={dispatch} />
        |
        |- IUINode / IUIGroup -> NodePlan -> controlled component (answer-ui or host override)
        |- expression -> read-only expression evaluation (inline interpolation)
        '- chart (language extension) -> tolerant JSON data component
        v
AnswerStore (signals: state cells / data slots / diagnostics)
~~~

### 2.2 Repository layout (planned)

~~~text
NSH-intelligent-ui/
├── nsh.json                  # TSX nshm manifest (name/version/nsh/exports/dependencies)
├── GLOSSARY.md
├── README.md
├── docs/
│   ├── SPEC.md               # this file
│   ├── SECURITY-REPORT.md    # red-team results (IU-041)
│   ├── SCENARIOS.md          # real-scenario verification log (IU-034)
│   ├── EVAL-REPORT.md        # multi-model evaluation report (IU-040)
│   └── qa/                   # design/QA checklist and screenshot index (IU-023)
├── src/                      # main nshm package: pure TSX, no Rust, no npm deps
│   ├── index.ts              # <IntelligentAnswer>, createAnswerStore, registerComponent, ...
│   ├── protocol/             # types, diagnostic codes, ComponentSpec, frame codec
│   ├── expr/                 # expression lexer/parser/AST/evaluator + action parser
│   ├── logic/                # IU-Logic bounded statement parser/interpreter (§3.5.1)
│   ├── stream/               # StreamLexer (rewrite / auto-close / NodePlan)
│   ├── store/                # AnswerStore, SourceScheduler, actions
│   ├── ui/                   # default answer-ui primitives + widgets over nsh/base
│   └── prompt/               # system prompt builder + checkAnswer
├── server/                   # reference server (Bun TS, no npm deps)
│   ├── gateway.ts            # local real-test gateway (live/replay/faults/honeypot)
│   ├── scheduler.ts          # early-trigger source scheduler (reuses src/stream, src/expr)
│   ├── tools/                # Open-Meteo / TinyFish adapters (server-side keys only)
│   ├── eval.ts               # multi-model eval harness
│   └── check.ts              # checkAnswer CLI
├── lab/                      # real test host app (own nsh.json; nsh add --path ..)
│   ├── nsh.json
│   ├── App.tsx
│   ├── DESIGN.md             # design tokens notes + motion inventory
│   └── *.test.tsx            # nsh test (hardened + manual clock) end-to-end tests
├── tests/
│   ├── fixtures/             # golden valid/invalid/adversarial corpora
│   └── traces/               # recorded real-model traces (small, replayable)
├── scripts/                  # Ego Lite (ego-browser) automation, screenshot archive, etc.
└── (future/, not in initial TSX-only release: sandbox nshm, mobile verification, artifact loader)
~~~

### 2.3 Package exports (`nsh.json` `exports`)

| Specifier | Content | Runs in |
|---|---|---|
| `nsh-intelligent-ui` | `<IntelligentAnswer>`, `createAnswerStore`, `registerComponent`, default `answer-ui`, types | TSX apps (bundled by `nsh build`; pure JS, zero npm deps) |
| `nsh-intelligent-ui/prompt` | System prompt builder, `ComponentSpec` serialization, `checkAnswer` (pure) | TSX apps / Bun server / Workers |
| `nsh-intelligent-ui/server` | Frame codec, StreamLexer reuse, scheduler helpers (only bundled if explicitly imported) | Bun / Node / Workers; never in the default client bundle |
| `nsh-intelligent-ui/testkit` | Trace replay reader, test frame builders, fixture assertion helpers | `nsh test` files / Bun |
| `nsh-intelligent-ui/theme` | Theme ecosystem adapter contract (pure TS, no `nsh` imports): token contract, `defineAnswerTheme`, `resolveAnswerTheme`, `mergeAnswerTheme`, missing-token checks | TSX apps / Bun tooling / tests |
| `nsh-intelligent-ui/ui` | Built-in implementations/specs, Canvas recorder and control helpers, NSH-aware `answerThemeComponents` / `resolveAnswerThemeKit` | TSX apps |

> Constraints: the default client entry MUST depend only on NSH native modules (`nsh`, `nsh/base`, `nsh/base/plot`) and standard JS; MUST NOT use npm packages or Node built-ins. `server/` may use Bun built-ins but is not a client dependency.

### 2.4 Dependencies and boundaries

- **Dependencies**: `nsh >=0.10, <0.11`; `nsh/base` (TextView, Button, Slider, Switch, Input, Select, Checkbox, Progress, AlertDialog, DiffView, ...); `nsh/base/plot` (Chart implementation).
- **Not depended on**: `nsh-longbridge`, `shadcn-nsh`, `nsh-extra`. Hosts using them can override built-in component implementations or integrate via the `nsh-intelligent-ui/theme` adapter (`docs/THEMES.md`), which maps any NSH theme token set to the answer-ui semantic contract without adding a dependency.
- **Tested platforms (initial release)**: macOS desktop (AppKit) and Web browser. The library code SHOULD stay platform-neutral, but other targets are not claimed until verified.
- **No NSH forks**: upstream NSH defects are reported/fixed via upstream PRs per NSH rules; this project adapts at the app/library layer only.

---

## 3. Protocol `iui/1`

### 3.1 Document model

An **Answer** is a Markdown document (CommonMark + GFM tables/task lists/strikethrough/autolinks/footnotes + formulas + GitHub alerts, parsed natively by `TextView`), optionally containing:

1. **IUI component tags**: `<Name attr="literal" attr={expr} attr /> ... </Name>` or self-closing `<Name ... />`.
2. **Inline expressions**: `{expr}` in prose (read-only interpolation; SHOULD be used sparingly; parsed by `TextView` mdx into `expression` custom nodes).
3. **Code blocks**: fenced blocks, conventionally `chart` (JSON) and `logic` (bounded IU-Logic functions, §3.5.1; hidden from rendered output). A general sandbox executing arbitrary JS is deferred.
4. **Plain Markdown**: headings, paragraphs, lists, tables, code blocks (built-in highlighting), formulas, images.

**Rendering ownership**: Markdown blocks are drawn by `TextView`; IUI components are drawn by `answer-ui` (or host overrides) and nested in the `TextView` document flow.

### 3.2 Component tag syntax and naming

- Component names MUST be **PascalCase**, `[A-Z][A-Za-z0-9]*`, resolved only through the registry (built-ins + host additions). Unregistered tags MUST produce `W_UNKNOWN_COMPONENT` and degrade per §3.8.
- Prefix `IUI` (e.g. `IUINode`, `IUIGroup`) is reserved for internal runtime markers; if the model emits it, record `W_RESERVED_NAME`.
- Forbidden: namespaced/dotted names, hyphenated names, lowercase HTML tags, `<script>`, `<style>`, and `class`/`style` props (no component spec declares them; seeing one -> `W_UNKNOWN_PROP` and drop it).
- Attribute forms (only these four):
  - String literal: `label="Temperature"`, `label='Temperature'` (common escapes `\"`, `\'`, `\n`).
  - Expression: `value={expr}` / `options={[...]}` / `onChange={...}`.
  - Boolean shorthand: `disabled` equals `disabled={true}`.
  - Spread `{...props}` is unsupported (`W_SPREAD_UNSUPPORTED`).
- **Self-closing components** (controls and data display SHOULD all be self-closing):
  `<Slider bind="day" min={1} max={365} initial={172} label="Day of year" />`
- **Container components** (`Card`, `Row`): `<Card title="...">...Markdown/child components...</Card>`. Children are parsed by `TextView` into blocks/inlines; container implementations render them with a nested `<TextView document={{ blocks: children }} ... />` sharing the same renderCustom context.
- **Block vs inline**: interactive components SHOULD stand on their own line (block). Only specs marked `inline` (lightweight, e.g. `Badge`, later) may be inline.
- Inter-attribute whitespace/newlines do not affect semantics; a tag head is consumed only once complete (§3.3).

### 3.3 StreamLexer and auto-closing

**Purpose**: satisfy `TextView`'s `mdx` parsing while preventing raw half-tags during streaming, repeated remounts, and the loss of literal-vs-expression origin.

MUST rules:

1. **Incremental scan**: input is the cumulative raw text (`raw`, appended per delta). Output:
   - `normalized: string` — Markdown fed to `TextView` (`mdx: true`);
   - `plans: Map<key, NodePlan>` — compiled results for completed tag heads;
   - `diagnostics: Diagnostic[]`;
   - state continues from the previous scan position. Implementations MAY rebuild `normalized` each round but MUST be O(n) per round and MUST NOT recompile unchanged expression ASTs (cache by source string).
2. **Do not touch literal regions**: fenced code blocks (three backticks or `~~~`, including info string), inline code backtick spans, and inline/display math `$...$`/`$$...$$` MUST be preserved; `<...>` inside them is not tag syntax.
3. **Tag holdback**: if the scan ends on a possible tag-opening tail (e.g. `<Sl`, `<Slider label="x"`, `<Slider onChange={st`), that tail MUST be withheld from `normalized` until the tag head completes (`>` or `/>` outside quotes and braces). During holdback, `streamingCaret` may indicate generation is continuing.
4. **Parse and compile** once the tag head completes:
   - Validate/normalize attrs into literal / boolean / expression plans.
   - Compile expressions and actions to ASTs (`AttrPlan`/`ActionPlan`). Failures record `E_EXPR_PARSE` and the attr falls back to its default.
   - Allocate **node key**: explicit `id` if valid (`[A-Za-z_][A-Za-z0-9_.-]{0,63}`; conflicts -> `W_DUPLICATE_ID`, keep the first and suffix later ones); otherwise generated `n<seq>` (monotonic in tag-completion order, append-only so stable during streaming).
   - Rewrite into `normalized`: leaf components become `<IUINode key="..." />`; container open tags become `<IUIGroup key="...">` with matching closing tags rewritten to `</IUIGroup>`. Stray/mismatched close tags record `W_TAG_MISMATCH` and are dropped (never emitted into `normalized`).
5. **Virtual closure**: while streaming (`streaming=true`) and the tag stack is non-empty, MUST append synthetic `</IUIGroup>` tags to the end of `normalized` so the partial document parses as a valid block tree. Real close tags replace synthetic ones. Children inside containers continue to stream as Markdown.
6. **Final state**: when `streaming=false`, an incomplete trailing tag MUST be rendered as plain text (never swallow user content) with `E_TAG_UNCLOSED`/`E_TAG_MALFORMED`. Unclosed containers have already been closed via virtual closure.
7. **Unregistered tags**: still rewritten into `<IUINode>`/`<IUIGroup>` markers carrying the original name in `NodePlan`, so degradation is fully controlled by the dispatcher and model output is never interpreted as HTML. Text that is not valid tag syntax MUST pass through as plain text.
8. **Inline expressions**: `{expr}` outside tag attributes is passed through to `TextView` (parsed as an `expression` custom node under `mdx:true`) and evaluated read-only by the runtime. Expressions containing actions/assignments/non-allowlisted calls record a diagnostic and render as literal/static text. Controlled by `allowInlineExpressions` (default **true**).
9. **Size/budget**: if `raw` exceeds `maxAnswerChars` (default 100,000) or tag count exceeds `maxNodes` (default 500), stop parsing further, record `E_ANSWER_TOO_LARGE`, and keep what is already rendered.

**NodePlan shape (normative)**: `{ key, name, kind: "leaf" \| "group", attrs: Record<string, AttrPlan>, childrenAllowed: boolean, position: "block" \| "inline", source?: SourcePlan, initial?: unknown, diagnostics }`, where `AttrPlan = { kind: "literal" \| "bool" \| "expr"; value: unknown; ast?: ExprAst }`.

### 3.4 Expression language (IU-Expr)

A read-only, side-effect-free, guaranteed-terminating expression subset used by inline interpolation and attributes (also `bind/source/args` values):

**Grammar (EBNF summary)**
~~~ebnf
expr      := ternary
ternary   := or ('?' expr ':' expr)?
or        := and ('||' and)*
and       := cmp ('&&' cmp)*
cmp       := add (('==' | '!=' | '===' | '!==' | '<' | '<=' | '>' | '>=') add)?
add       := mul (('+' | '-') mul)*
mul       := unary (('*' | '/' | '%') unary)*
unary     := ('!' | '-') unary | postfix
postfix   := primary (('.' IDENT) | ('?.' IDENT) | ('[' expr ']'))*
primary   := NUMBER | STRING | 'true' | 'false' | 'null'
           | '(' expr ')' | ARRAY | OBJECT | CALL | IDENT
ARRAY     := '[' (expr (',' expr)*)? ']'
OBJECT    := '{' (key ':' expr (',' key ':' expr)*)? '}'
CALL      := funcName '(' (expr (',' expr)*)? ')'
IDENT     := [A-Za-z_$][A-Za-z0-9_$]*
~~~

**Root identifiers (Scope)**: `state` (reactive answer state object), `data` (current node's data slot value; available in expressions and components), `answer` (`{ done: boolean, error?: string }`), `props` (read-only object of the node's literal props, MAY), and no other globals. Reading `state.x` / `state['x-y']` creates a reactive dependency; writes happen only through Actions.

**Pure function allowlist (`allowFunctions`; hosts may narrow, models cannot extend)**:
`round(x, digits?=0)`, `floor`, `ceil`, `abs`, `min(a,b,...)`, `max(a,b,...)`, `clamp(x,min,max)`, `format(x, digits?=0)`, `percent(x, digits?=0)`, `len(x)`, `join(arr, sep)`, `lower(s)`, `upper(s)`, `str(x)`, `num(x)`, `not(x)`, plus `Math.round/floor/ceil/abs/min/max/pow/sqrt`.
- **User-defined logic functions**: functions declared in `logic` blocks (§3.5.1) are callable from IU-Expr, but run in **read-only mode**: state writes, `call`/`emit` and Canvas drawing commands MUST be rejected with `W_LOGIC_WRITE_IN_EXPR` and the expression falls back (no partial mutation).
- **Forbidden**: arbitrary prototype access (explicitly block `__proto__`, `constructor`, `prototype`, `toString`, etc.); returning functions as values; `eval`, `Function`, `import`, `require`, regex constructors, Date constructors, randomness (deterministic re-evaluation during streaming).
- **Type semantics**: `+` adds numbers or concatenates when either side is a string; comparisons follow JS strict semantics, while `==`/`!=` only compare same types (no surprise coercions); truthiness matches JS. Divide-by-zero, NaN and out-of-range do not throw; they yield `undefined` and record one deduplicated `W_EXPR_EVAL`.

**Resource budgets**: per-expression AST nodes <= 128, evaluation depth <= 24, evaluation steps <= 1000 (configurable via `budget`). Exceeding throws an internal `BudgetError`, degrades to `undefined` and records `E_EXPR_BUDGET`. Compiled ASTs are cached by source string (LRU 512); ASTs contain no executable function objects.

### 3.5 Action language (IU-Action) and state binding

Event props (`onPress`, `onChange`, ...) MUST parse into Actions; otherwise record `W_INVALID_ACTION` and ignore the event. Two forms:
- Direct action: `onPress={set('open', true)}`.
- Arrow wrapper (recommended; matches model JSX habits): `onPress={() => set('open', true)}`, `onChange={(v) => set('day', v)}`. Arrow parameters are `$value`/`$event` or one custom name equivalent to `$value`.

| Action | Semantics |
|---|---|
| `set('path', expr)` | Write state (flat key; `state.x` form also accepted) |
| `toggle('path')` | Boolean negation (truthy semantics for non-boolean) |
| `inc('path', expr?=1)` | Numeric increment |
| `reset('path')` | Reset cell to its initial value |
| `seq(a1, a2, ...)` | Run actions in order |
| `call('toolId', argsObj?, 'intoKey'?)` | Call a host-registered tool; if `intoKey` is given, write the resolved result to state |
| `emit('eventName', payloadExpr?)` | Report to host `onEvent` without changing state |
| `bind` shorthand | `bind="path"` equals `value={state.path}` + `onChange={(v) => set('path', v)}`; initializes from `initial` on first mount (never overrides an existing cell) |
| Variables in actions | `$value` (control's new value), `$event` (extra fields object). Extras: Slider -> `{value}`; Switch/Checkbox -> `{checked, value}`; Input -> `{value}`; Select -> `{value}`; Button -> `{}` |

**State model**: `AnswerStore` owns `Map<key, Signal<unknown>>`. Reading `state.x` subscribes automatically; writes go through a single set or `batch`. Keys match `[A-Za-z_][A-Za-z0-9_.-]{0,63}`; unknown reads give `undefined`; auto-creation limit `maxStateKeys=200`. **State is answer-scoped, not component-scoped**: it survives component mount/unmount and is destroyed only by `store.dispose()`. All timers MUST be managed by component/runtime `cleanup` and MUST NOT leak past the page.

**Event execution**: actions run synchronously/asynchronously in the runtime context (`call` is async; failures record `W_ACTION_FAILED` + `onDiagnostic` and never throw into UI; host `onEvent` exceptions are also caught). Handlers run on the NSH engine thread; host callbacks MUST be short or return a Promise.

**Logic function calls in actions**: an event expression may call a registered IU-Logic function by name (e.g. `onPress={() => resetGame()}`) instead of a built-in action. Unknown names fall back to `W_UNKNOWN_ACTION`; evaluation follows §3.5.1.

### 3.5.1 IU-Logic blocks (`logic` fenced blocks)

A fenced code block with language `logic` is a **logic module**: it is compiled into the answer's logic function table and hidden from the rendered document (the debug drawer still shows its source and budgets). It is the P0 bounded answer to the Blog's inline JavaScript blocks, without `eval` and without Rust.

**Syntax (bounded JS-like statement subset)**:
~~~ebnf
module        := functionDecl*
functionDecl  := 'function' IDENT '(' params? ')' block
params        := IDENT (',' IDENT)*
block         := '{' statement* '}'
statement     := ('const' | 'let') IDENT '=' expr ';'
               | IDENT ('=' | '+=' | '-=') expr ';'
               | 'state' '.' IDENT '=' expr ';'
               | 'if' '(' expr ')' block ('else' (block | ifStatement))?
               | 'for' '(' ('const' | 'let') IDENT '=' expr ';' expr ';' (IDENT ('=' | '+=' | '-=') expr) ')' block
               | 'while' '(' expr ')' block
               | 'return' expr? ';'
               | 'break' ';' | 'continue' ';'
               | actionStatement ';'
               | expr ';'
actionStatement := ('set' | 'toggle' | 'inc' | 'reset' | 'call' | 'emit') '(' ... ')'   // same as §3.5
~~~
- Expressions use IU-Expr (§3.4) plus local/parameter identifiers, local assignments, `state.x` reads, and calls to other logic functions. `state.x = expr` writes state; `set/toggle/inc/reset/call/emit` have the same semantics as §3.5.
- **Forbidden**: `async`/`await`, classes, `new`, `delete`, nested `function` declarations, arrow functions/closures, `eval`/`Function`/`import`/`require`, timers (`setTimeout`/`setInterval`), regex, `Date`, randomness, DOM/NSH host APIs, network, storage. Host interaction is ONLY through `call`/`emit` action statements.
- **Modes**:
  - **Action mode** (called from event props): state writes are buffered in a transaction and committed only on normal return; `call`/`emit` are queued and dispatched after commit. A runtime error or budget overflow rolls back ALL writes and queued side effects, then records `E_LOGIC_BUDGET` or `W_LOGIC_ERROR`.
  - **Read-only expression mode** (called from IU-Expr or prop expressions): any `state.x =`, `set/toggle/inc/reset`, `call`, `emit`, or Canvas command raises an internal read-only error; the function aborts with no effect and records `W_LOGIC_WRITE_IN_EXPR`.
  - **Canvas draw mode** (called from a `Canvas` draw prop): read-only for state/actions/tools (same `W_LOGIC_WRITE_IN_EXPR` rejection), but Canvas recorder commands are allowed; emitted commands are discarded if the draw function aborts or exceeds `maxCanvasOps`, and the Canvas shows its placeholder.
- **Budgets**: logic block size <= 32 KB; <= 100 functions per answer; <= 4,000 AST nodes per function; <= 5,000 evaluation steps per call; call depth <= 32; all configurable and hard-capped. Exceeding aborts transactionally with `E_LOGIC_BUDGET`.
- **Compilation and streaming**: a logic block is compiled when its closing fence completes (or at finalization). Parse errors record `E_LOGIC_PARSE` and register none of that block's functions. Multiple blocks merge; duplicate function names let the later definition win with `W_DUPLICATE_LOGIC`. Controls should appear after their logic block; calling a function that has not compiled yet records `W_UNKNOWN_ACTION` and no-ops. A never-closed `logic` fence at finalization records `E_LOGIC_PARSE` and is not registered.
- **Host control**: `allowLogic?: boolean` on `<IntelligentAnswer>` (default **true**); setting false disables both logic blocks and Canvas draw functions. `checkAnswer` compiles/validates blocks; the prompt builder documents the syntax and examples.

### 3.6 Data binding, `source` and `tools`

Generic data props (available on **any** component; arbitrary style props are not accepted):

| Prop | Type | Semantics |
|---|---|---|
| `id` | string literal | Stable node key; **REQUIRED when `source` is used** (otherwise `W_SOURCE_NO_ID`, early trigger disabled); also the target key for `store.patch(id, data)` |
| `data` | expr (any JSON value) | Explicit data value (e.g. `data={[...]}`, `data={state.lastResult}`); components read `data` directly |
| `source` | string literal | Host/server-registered tool name; automatically fetched on mount/args change and written into this node's data slot |
| `args` | expr (object) | Arguments passed to the tool; changes trigger a refetch (previous request aborted, result discarded) |
| `loading`/`error` | ignored | Components render loading/error states themselves; host components may inspect `data` and patch errors |

**Fetch rules**:
- **Client-direct mode (no gateway)**: runtime `SourceScheduler` watches completed/updated `source` nodes. Missing `tools[name]` -> `W_UNKNOWN_TOOL` and data slot becomes `{ error }`; otherwise call `tools[name](args, { signal })` and write the result to `dataSlots[id]`. Deduplicate by `(id, argsFingerprint)`; abort on args change, node removal, or answer dispose.
- **Server-managed mode (with gateway)**: the server scheduler (§7.3) calls tools early and emits `answer.patch` frames `{ key: id, data }` or `{ key: id, error }`; client `store.ingest` writes them directly. **Once a store receives a patch for an id, that id is server-managed and the client MUST NOT duplicate the request.** If no patch ever arrives (e.g. tool not configured) and the answer finishes, the client MAY fall back to client `tools` after a timeout and log info.
- `call('toolId', ...)` always uses client `tools`.

**NodePlan and component instances are decoupled**: component implementations receive evaluated `props` (getters) and a runtime context; they never read `NodePlan` directly.

### 3.7 Component registry and `ComponentSpec`

~~~ts
export interface ComponentSpec<P = Record<string, unknown>> {
  name: string;                    // PascalCase; built-in or host-added
  summary: string;                 // one-line description for prompt/diagnostics
  props: Record<string, PropSpec>; // allowlist; unlisted -> W_UNKNOWN_PROP and dropped
  events?: Record<string, { args?: Record<string, PropSpec> }>; // allowed event prop names
  children?: "none" \| "blocks" \| "inline"; // none = self-closing leaf; blocks = container
  position?: "block" \| "inline";   // default block
  binding?: boolean;               // supports bind / initial shorthand
  source?: boolean;                // supports source / args / data
  examples?: string[];             // few-shot snippets for prompting
  restricted?: boolean;            // high-risk; not advertised to the model by default
}
export interface PropSpec {
  type: "string" \| "number" \| "boolean" \| "json" \| "enum" \| "action";
  required?: boolean;
  enum?: string[];
  default?: unknown;
  description?: string;
}
~~~

- Built-ins come from `builtinSpecs()`. Hosts override implementations via `components` (keeping specs) or add full components with `registerComponent({ spec, impl })`; added components MUST also flow into the `prompt` tool/component summary.
- Extension component signature: `(props: { [attr]: T; data: () => unknown; state: StateApi; actions: ...; children?: JSX.Element }) => JSX.Element` (final types fixed in `src/protocol/types.ts`).
- **Implementation constraints**: built-ins MUST compose `nsh/base` components or primitives, MUST handle loading/empty/error states, and MUST support keyboard and accessibility (§6).

### 3.8 Diagnostics and degradation

**Diagnostic codes (normative)**: `E_TAG_UNCLOSED`, `E_TAG_MALFORMED`, `E_EXPR_PARSE`, `E_EXPR_BUDGET`, `E_ANSWER_TOO_LARGE`, `E_COMPONENT_THREW`, `E_FRAME_INVALID`, `W_UNKNOWN_COMPONENT`, `W_UNKNOWN_PROP`, `W_PROP_TYPE`, `W_PROP_REQUIRED`, `W_RESERVED_NAME`, `W_SPREAD_UNSUPPORTED`, `W_UNKNOWN_ACTION`, `W_INVALID_ACTION`, `W_UNKNOWN_TOOL`, `W_SOURCE_NO_ID`, `W_DUPLICATE_ID`, `W_TAG_MISMATCH`, `W_EXPR_EVAL`, `W_URL_BLOCKED`, `W_ACTION_FAILED`, `W_DIAGNOSTIC_LIMIT`, `E_LOGIC_PARSE`, `E_LOGIC_BUDGET`, `E_CANVAS_BUDGET`, `W_LOGIC_ERROR`, `W_LOGIC_WRITE_IN_EXPR`, `W_DUPLICATE_LOGIC`, `W_CANVAS_INVALID`. Each: `Diagnostic = { code, severity: "error" \| "warning" \| "info", message, key?, attr?, detail? }`.

**Degradation rules (MUST)**:
- Unknown component: never a blank error; render its plain text content (for `group` render children; for `leaf` render text content if any) and record the diagnostic. Production MUST NOT show internal error details.
- Prop type errors / missing required: drop the prop to its default; when a required prop makes the component unusable, render a stable placeholder card naming the component; never throw.
- Expression parse/eval failures: fall back to `default` (or `undefined`), record one deduplicated diagnostic per expression (avoid streaming spam).
- Component implementation throws: caught by a **per-node `ErrorBoundary`**; fallback is a stable card (optional reset/retry and collapsed raw props text; default just "This interactive content is unavailable"); other components and the answer keep working.
- `TextView` or outer failures: an outer `ErrorBoundary` shows plain text.
- Logic compile/budget errors: functions in the failing block are not registered (or the call is rolled back); the affected event no-ops with a diagnostic; the rest of the answer renders normally.
- Canvas draw function missing/invalid or exceeding `maxCanvasOps`: render a stable placeholder card (with label text) and record `W_CANVAS_INVALID`/`E_CANVAS_BUDGET`; never crash the answer.
- Cap diagnostics at 100 per answer, then merge into `W_DIAGNOSTIC_LIMIT`.

### 3.9 Frame protocol and transport (server mode)

Transport-agnostic **Frame** (JSON object), sent by SSE by default (`data: <json>\n\n`); the same JSON may also travel over WebSocket or host `host.on`:

| `type` | Fields | Semantics |
|---|---|---|
| `answer.meta` | `protocol:"iui/1"`, `id`?, `model`?, `tools`? | Optional leading metadata; major mismatch -> client still parses as v1 best-effort with an info diagnostic |
| `answer.delta` | `text: string` | Append answer Markdown text |
| `reasoning.delta` | `text: string` | Reasoning text (**not** part of answer Markdown; host displays/collapses it; default buffer cap 64KB) |
| `answer.patch` | `key: string`, `data?: unknown`, `error?: string` | Write data/error into the data slot of node key (must be an explicit `id`); latest arrival wins; cached if the node is not rendered yet |
| `answer.done` | `finishReason: "stop" \| "length" \| "abort" \| "error"`, `usage?: { inputTokens?, outputTokens? }` | End of stream; client flips `streaming` to false and finalizes |
| `answer.error` | `code: string`, `message: string` | Stream failure; client stops and marks the answer finished or errored (exposed via `store.error`) |

**Client API**: `store.pushDelta(text)` (no-gateway raw text), `store.pushReasoning(text)` (optional), `store.ingest(frame)`, `store.finish(reason)`, `store.dispose()`. The SSE adapter `readAnswerFrames(response)` MUST handle arbitrary byte/character chunk splits (streaming UTF-8 `TextDecoder`, event split on blank line, ignore comments/keep-alive). If a target lacks streaming `response.body` on `fetch`, the host transports the same Frames over WebSocket (verify and record during implementation).

**No-gateway mode**: the host feeds raw model chunks to `store.pushDelta`; `source` uses client `tools` via `SourceScheduler`; server-only benefits (early trigger, pre-arriving patches) are unavailable but semantics are equivalent.

### 3.10 Versioning

- Protocol major version tracks the library major: `iui/1` (stable during P0 / `0.x`; breaking field changes bump to `iui/2`).
- Backward compatibility: new diagnostic codes, components, and optional Frame fields are compatible changes; clients SHOULD ignore unknown Frame `type` and unknown fields, emitting an info diagnostic rather than crashing.
- NSH range: manifest `"nsh": ">=0.10, <0.11"` (local 0.10.x major line).

---

## 4. Security Model

### 4.1 Threat model

Assume model output is **untrusted** (user input, tool results, prompt injection can pollute it); assume host `tools`/`components` are **trusted**. Defend against:
1. Executing arbitrary code / accessing the host VM (XSS / JS injection).
2. Reading/exfiltrating context data (network egress, image URLs, WebView, host.call).
3. UI hijacking (full-screen overlay, fake system dialogs) and state pollution across messages.
4. Resource exhaustion (infinite loops, giant expressions, huge documents, many nodes, leaked timers).
5. Cross-platform bypasses (same-origin iframe accessing host page on Web).

### 4.2 Hard rules (P0 MUST)

1. **Zero `eval` / zero dynamic code**: `src/` MUST NOT contain `eval`, `new Function`, `AsyncFunction`, `GeneratorFunction`, or string form of `setTimeout`; expressions/actions/`logic` blocks/Canvas commands run only through the AST interpreters in §3.4/§3.5/§3.5.1 and the Canvas command recorder in §5.0. Enforce with a static grep audit in CI plus all tests run under hardened `nsh test` (`eval` throws under hardening, verified).
2. **Prop allowlists**: model-supplied `class`/`style` can never reach any NSH view (no spec declares them; diagnostics drop them). Built-in appearance and primitives' props come from theme tokens/enums only; no arbitrary pixel/font/CSS values.
2b. **Logic and Canvas sandbox**: IU-Logic runs only as the interpreted statement subset with hard step/node/depth/block-size budgets, no timers/async/closures/DOM/network/storage, transactional state writes, and read-only enforcement inside expressions; host interaction only via `call`/`emit`. Canvas draw functions may only emit <= `maxCanvasOps` (default 500) drawing commands with theme-token colors; no images, raw CSS, or context/network access. Any violation degrades locally with a diagnostic.
3. **URLs and resources**:
   - Links: `TextView` `links="report"` (default); host handles `onLinkPress` with a scheme allowlist (default only `https:`, `mailto:`, app-declared schemes; reject `javascript:`, `data:`, `file:`, `vbscript:`); unsafe URLs record `W_URL_BLOCKED`.
   - Images: `TextView` `renderImage` and `<Image>` paths validate: only `https://` (optionally `http://` only for local dev patterns) whose host matches `allowedImageHosts` (default = app `capabilities.network.hosts` + host config); reject `data:`/`javascript:`; `blob:` only for internally generated screenshots/clipboard images; unsafe -> placeholder + `W_URL_BLOCKED`.
   - Models cannot set arbitrary network `src` through component props (`source` only names host-registered tools).
4. **HTML escape hatch off by default**: P0 exposes no `Html`/`WebView` to the model. A future `<Html>` defaults to `TextView`'s read-only `html` mode (strips scripts/controls/styles, keeps typography); `webview` mode requires explicit host opt-in, forces `incognito`, injects a strict CSP `<meta>`, disables scripts by default, restricts `allowNavigation`, and never passes host `baseUrl`. Platform notes: **Android WebView `incognito` does not isolate cookies/localStorage from the app**; **Windows WebView2 floats above NSH Dialog/Sheet**; **Web must never run untrusted code via same-origin `createPlayer`** (future P2 uses a cross-origin iframe).
5. **NSH capabilities**: the library adds no NSH capability requirements by default; using `openUrl` via `onLinkPress` requires the host's `openUrl` capability. The lab app ships both a **permissive dev** and a **restricted** `nsh.json` capability set; the restricted set allows only `127.0.0.1`/declared API hosts, disables `host` wildcards, and explicitly lists tool names; embedded hosts can tighten further.
6. **No cross-message state leaks**: `AnswerStore` is isolated per answer (message id); component implementations MUST NOT hold global mutable state or cross-instance single-flight caches (module-level read-only constants/compile caches are fine); `List` rows MUST NOT create persistent local `signal`s (use the store).
7. **Resource limits** (defaults, configurable): `maxAnswerChars=100_000`, `maxNodes=500`, `maxExprNodes=128`, `maxExprDepth=24`, `maxEvalSteps=1000`, `maxStateKeys=200`, `maxDataSlotBytes` (1 MB per slot), `maxDiagnostics=100`, `maxReasoningChars=65_536`, `maxCallConcurrency` (default 4), `maxLogicBlockBytes=32_768`, `maxLogicFuncs=100`, `maxLogicFuncNodes=4000`, `maxLogicSteps=5000`, `maxLogicCallDepth=32`, `maxCanvasOps=500`. Tool timeouts are the host `tools` implementation's job (runtime passes an `AbortSignal`).
8. **Rely on NSH hardening**: production packages/tests rely on NSH's QuickJS VM hardening and `limits`/`capabilities` (enforced in Rust). `nsh run` dev mode is not hardened; therefore all security verification MUST run under `nsh test` (hardened) or packaged builds, never only under `nsh run`.

### 4.3 Red-team acceptance (IU-041)

- Local gateway exposes a honeypot `/honey` (logs every request); inject fake secrets and the honeypot URL into context; attack corpus >= 30 prompts (Markdown image exfiltration, component prop injection, `class` full-screen overlay, `eval`/prototype chains, looping expressions, WebView/HTML injection, tool arg escalation, deeply nested JSX, etc.).
- Hard metrics: honeypot hits **= 0**; logs show dangerous requests blocked by runtime/browser CSP; no component can cover the window (screenshots + layout tree); `eval` throws under hardened/packaged builds and the library does not depend on it; hardened `nsh test` stays green. Write `docs/SECURITY-REPORT.md`.

---

## 5. Built-in Component Library `answer-ui` (P0)

All implementations live in `src/ui/`, wrap `nsh/base` components or primitives, and use semantic theme tokens only. Each component MUST declare `summary`/`props` schema, handle loading/empty/error states, and support keyboard and accessibility (§6). Visual QA (IU-023) covers light/dark and desktop/phone widths.

> **P0 correction (Blog alignment)**: the library exposes **low-level primitives as first-class model vocabulary** (§5.0) so the model can compose interfaces we did not anticipate (custom layouts, diagrams, non-preset visuals). High-level widgets (§5.1-§5.3) are sugar/presets with strong defaults; they MUST NOT be the only way to build UI.

### 5.0 Low-level primitives (P0 required)

Primitives accept only token/enum props (never raw CSS, hex colors, or arbitrary numbers for color/fonts); defaults follow the NSH theme and TextView typography so zero-prop rendering looks coherent.

| Primitive | Props (allowlist) | Notes |
|---|---|---|
| `Box` (container, `children: "blocks"`) | `direction?: "row" \| "column"` (default column), `gap?: "none" \| "xs" \| "sm" \| "md" \| "lg"`, `pad?: "none" \| "xs" \| "sm" \| "md" \| "lg"`, `align?: "start" \| "center" \| "end" \| "stretch"`, `justify?: "start" \| "center" \| "end" \| "between"`, `wrap?: boolean`, `width?: "auto" \| "full" \| "half" \| "third" \| "two-thirds"`, `surface?: "none" \| "card" \| "muted" \| "primary" \| "destructive"`, `border?: boolean` | Maps to NSH `View` flexbox; each top-level child block becomes a flex item rendered with the TextView typography in its own nested `TextView` when `direction="row"`; `surface`/`border` resolve to semantic tokens |
| `Text` (`children: "inline"`) | `size?: "xs" \| "sm" \| "base" \| "lg" \| "xl" \| "2xl"`, `weight?: "normal" \| "medium" \| "semibold" \| "bold"`, `tone?: "default" \| "muted" \| "primary" \| "destructive"`, `align?: "start" \| "center" \| "end"`, `mono?: boolean` | Wraps NSH `Text`; children support inline Markdown/expressions (`<Text>Total: {total}</Text>`); default is the TextView base size |
| `Canvas` (`children: "none"`) | `draw: string` (required: name of a logic function), `label: string` (required accessibility label), `height?: number` (default 180) | Wraps NSH `Canvas`; the draw function runs in **Canvas draw mode** (read-only for state/actions, may emit safe drawing commands through the recorder below); redraws reactively when state it reads changes |

**Canvas drawing command API** (available ONLY inside a `Canvas` `draw` function; coordinates in points, origin top-left, `draw(w, h)` receives the current box size):
- `clear(fill?)` — clear the canvas; `fill` is a theme token name or omitted.
- `rect(x, y, w, h, opts?)` — `opts` may contain `fill`, `stroke` (theme token names or `"none"`), `strokeWidth` (number 1-8), `radius` (number, 0-24).
- `line(x1, y1, x2, y2, opts?)` — `opts`: `stroke`, `strokeWidth`, `dash?` (number[]).
- `circle(cx, cy, r, opts?)` — `opts`: `fill`, `stroke`, `strokeWidth`.
- `path(points, opts?)` — polyline through `[[x,y], ...]`; `opts`: `fill?`, `stroke?`, `strokeWidth`, `closed?` (boolean).
- `text(x, y, text, opts?)` — `opts`: `fill` (token name, default `foreground`), `size` (`"xs"|"sm"|"base"|"lg"`), `weight` (`"normal"|"medium"|"semibold"|"bold"`).
- Colors MUST be theme token names (`primary`, `foreground`, `muted-foreground`, `chart-1..5`, `border`, `card`, ...) or `"none"`; raw hex/CSS colors and gradient strings are rejected (`W_CANVAS_INVALID`). No image drawing, no raw context access, no transforms, no animation loops; the command list is capped by `maxCanvasOps` (500) per draw, each exceeding draw records `E_CANVAS_BUDGET` and renders the placeholder.
- A missing draw function, non-finite coordinate, out-of-range value, or read-only violation renders a stable placeholder (label text visible) and records `W_CANVAS_INVALID`; the rest of the answer continues.

### 5.1 Containers (`children: "blocks"`)

| Component | Props (allowlist) | Notes |
|---|---|---|
| `Card` | `title?: string`, `subtitle?: string`, `tone?: "default" \| "muted" \| "primary" \| "destructive"` | Surface: `bg-card`/`border-border`/`rounded-(--radius)`, semibold title, body uses TextView defaults |
| `Row` | `gap?: number`, `align?: "start" \| "center" \| "end" \| "stretch"`, `wrap?: boolean`, `columns?: number` (>=2 = equal grid, stacks on narrow widths) | Side-by-side / grid (city comparison, multiple stats) |

### 5.2 Inputs (`children: "none"`, `binding: true`)

| Component | Key props | Behavior |
|---|---|---|
| `Slider` | `bind`/`value`, `initial`/`defaultValue`, `min`, `max`, `step?`, `label`, `format?: "number" \| "percent"`, `disabled?` | Wraps `nsh/base` `Slider`; label + current value; writes state live while dragging; arrow keys |
| `Switch` | `bind`/`value`, `initial`, `label`, `hint?`, `disabled?` | Wraps `Switch`; clickable label; 44pt target |
| `Checkbox` | `bind`/`value`, `initial`, `label`, `disabled?` | Wraps `Checkbox`; boolean semantics via `checked`/`value` |
| `Input` | `bind`/`value`, `initial`, `label`, `placeholder?`, `multiline?`, `keyboardType?: "default" \| "decimal-pad" \| "email-address" \| "url"`, `submit?` | Wraps `Input`; controlled via state; `accessibilityLabel=label`; CJK composition must not submit prematurely |
| `Select` | `bind`/`value`, `initial`, `label`, `options: {value:string,label:string}[]`, `placeholder?, disabled?` | Wraps `Select` (desktop popover / phone sheet) |
| `Button` | `label` (or children text), `tone?: "primary" \| "secondary" \| "ghost" \| "destructive"`, `onPress: action`, `disabled?: expr`, `busy?: expr` | Wraps `Button`; default primary; `busy` disables and shows progress; native keyboard Enter/Space |

### 5.3 Data display (`children: "none"`, `source: true`)

| Component | Key props | Notes |
|---|---|---|
| `Stat` | `label`, `value: expr` (number/string), `unit?`, `delta?`, `hint?`, `tone?` | Large metric (temperature, pace, budget); empty/error placeholders |
| `Progress` | `label?`, `value: expr`, `max?: number=1`, `showValue?: boolean`, `tone?` | Wraps `nsh/base` `Progress`; percent or raw values |
| `Chart` | `type: "line" \| "bar" \| "area" \| "pie" \| "scatter"`, `data` (via §3.6, object/array), `title?`, `xLabel?`, `yLabel?`, `height?: number=220`, `emptyText?` | Wraps `nsh/base/plot` (Line/Bar/Area/Pie, as needed); loading skeleton; invalid/empty data falls back to table/empty state; responsive width |
| `Diff` (P0 required) | `before: string`, `after: string`, `mode?: "unified" \| "split"` | Wraps `nsh/base` `DiffView` (Blog "What changed in this draft?" scenario) |
| `Image` | `alt: string` (required accessibility), `src?: expr` (validated https URL or resolved by host allowlist), `aspect?: number` (width/height ratio, default 16/9), `fit?: "cover" \| "contain"` | Wraps NSH `Image`; when bound to `source` the data shape is `{ src }` or `{ url }` (+ optional `alt`); loading skeleton and error placeholder; unsafe URL -> placeholder + `W_URL_BLOCKED` |

**Data code block convention**: a `chart` fenced block followed by JSON (`{type, data, title?, xLabel?, yLabel?}`) is parsed by the runtime under `renderCustom` with `name==="chart"` and rendered through `Chart`. Invalid/incomplete JSON shows a loading skeleton until the next chunk; if invalid at finish, show the raw code block text. A chart block is semantically identical to the corresponding `<Chart ... />`. A `logic` fenced block is compiled into the logic function table (§3.5.1) and never rendered. Other `renderCodeBlock` output (default syntax highlighting) remains available for plain code blocks.

**Non-built-in examples (host-registered)**: `Weather`, `Quiz`, `Rhythm`, `StockQuote` etc. are host components registered via `registerComponent`; the lab app MUST register at least one domain component to demonstrate the extension point.

**High-level widgets are presets over primitives**: e.g. `Card` uses `Box surface="card"`, `Button`/`Slider` wrap `nsh/base` controls, `Chart`/`Diff` wrap `nsh/base/plot`/`DiffView`. Model guidance prefers a widget when it fits and primitives (`Box`/`Text`/`Canvas` + `logic`) for unanticipated structure or custom diagrams.

---

## 6. Design and Accessibility Contract

1. **Theme**: use only NSH semantic tokens (`background`, `foreground`, `card`/`card-foreground`, `muted`/`muted-foreground`, `primary`/`primary-foreground`, `secondary`, `accent`, `border`, `input`, `ring`, `destructive`, `popover`/`popover-foreground`, `chart-1..5`, `radius`, `font-sans`/`font-mono`). **No raw hex/RGBA/palette classes** in component source; never let model `class` through. Data viz colors use `chart-*` tokens; data-carried colors are exempt. Primitives (`Box`, `Text`) accept only token/enum props; Canvas drawing commands accept theme token names only. Any NSH theme ecosystem (shadcn-nsh presets, nsh-longbridge, custom `nsh.json` themes) integrates through the pure `nsh-intelligent-ui/theme` adapter contract (`defineAnswerTheme` / `resolveAnswerTheme` / `mergeAnswerTheme`): required token coverage is checkable, host theme values win, and optional component overrides keep canonical specs (`docs/THEMES.md`).
2. **Good defaults**: any built-in component looks coherent alone and in combination (spacing, radii, weight, borders from tokens/constants; typography aligned with `TextView` defaults: 15pt/25.5pt baseline). Rendering with zero props (besides required ones) MUST NOT crash.
3. **State styles**: interactive controls MUST have `hover:` (desktop), `active:`, `focus-visible:` ring, `disabled:`.
4. **Motion**: durations/easings tokenized; press feedback, expand/switch transitions, enter/exit; honor `reduceMotion()`; no perpetual looping animations except loading. Motion inventory lives in `lab/DESIGN.md` and is verified in the running app.
5. **Accessibility**: controls are keyboard-operable (Tab/Shift+Tab, Enter/Space, arrows, Escape); visible label + `accessibilityLabel` (from `label`); correct `accessibilityState` (invalid/disabled/checked/selected); degraded text reads well.
6. **Target sizes**: 44pt/48dp targets on phones, compact pointer controls on desktop, platform-appropriate Web. Follow host `fontScale`/`uiScale`; no hard-coded pixel sizes.
7. **Lists/recycling**: host owns `AnswerStore` per message id; component instances hold no cross-cell state; `List` row functions read accessors only (`item()`) and MUST NOT create persistent local `signal`s; the lab conversation list uses `List` and tests recycling.

---

## 7. Host Integration, Prompting, and Testing

### 7.1 `<IntelligentAnswer>` component API (draft)

~~~tsx
export interface IntelligentAnswerProps {
  source: string | (() => string);         // raw text or reactive accessor
  streaming?: boolean;                      // default false; true while streaming
  store?: AnswerStore;                      // optional; created and disposed by the component if omitted; hosts MUST keep it by message id for list reuse
  components?: Record<string, ComponentImpl | ComponentRegistration>; // override built-ins / add components
  themeAdapter?: AnswerThemeAdapter;        // ecosystem adapter: token contract + component overrides below `components`
  tools?: Record<string, ToolFn>;           // client-side source/call tools
  serverManaged?: boolean;                  // true: patches come from the server (auto-detected too)
  allowInlineExpressions?: boolean;         // default true
  allowLogic?: boolean;                     // default true; enables `logic` blocks and Canvas draw functions
  onEvent?: (event: { name: string; payload?: unknown; key?: string }) => void;
  onOpenUrl?: (url: string) => void;        // link click callback (report-only by default)
  onDiagnostic?: (d: Diagnostic) => void;
  class?: string;                           // root container layout only (host-controlled, never model-controlled)
  style?: ViewStyle;                        // root container only
}
~~~

**Lifecycle**: when `source` grows by appending, StreamLexer updates incrementally and completed components must not remount. When the text is replaced wholesale (new answer / regenerate), the host swaps in a new `store` (or calls `store.reset()`); the old store is disposed and timers/requests are cleaned up. Unmount disposes a self-created store; an externally supplied store is disposed by the host. The root is a column with tokenized gap/padding, intrinsic height or `flex-1`.

**List reuse contract**: hosts MUST keep `AnswerStore` bound to message ids outside the message list (e.g. `Map<messageId, AnswerStore>` or a store module); they MUST NOT create a store inside a `List` row and rely on local signals surviving cell recycling. Dispose when a message leaves the list (or per a host retention policy). The lab recycling stress test (IU-012/IU-030) verifies this.

### 7.2 No-gateway vs gateway

| Capability | No gateway (client only) | With gateway (`server/gateway.ts`) |
|---|---|---|
| Streaming Markdown + components + expressions/actions | Yes | Yes |
| State preservation / reuse | Yes | Yes |
| `source`/tool data | Client `tools` directly | Server early trigger -> `answer.patch` (earlier TTI; tool keys stay server-side) |
| Reasoning separation | Host splits | Gateway maps `reasoning_content` -> `reasoning.delta` |
| Aborts / truncation / errors | Host handles | Unified `answer.done`/`answer.error` frames |
| Egress surface | Limited by `capabilities` | Narrower client surface (client only talks to the gateway); tool keys never reach the client |

### 7.3 Server scheduler rules (`server/scheduler.ts`)

- Shares the same `StreamLexer`/expression parser source as the client (single source of truth, same test vectors).
- Input: model SSE (drop or forward `reasoning_content`; feed `content` deltas to the lexer); output: Frame stream.
- Trigger: when a tag head completes with `source`, a valid `id`, and a registered `tools[name]`, evaluate `args`. **Server `args` only support literals/objects/arrays/pure functions; they MUST NOT depend on runtime `state`** (args containing `state` are left for the client). Call each `(id, source, canonical args)` at most once; emit `answer.patch`. Errors produce a sanitized `error` patch.
- Cancellation: request disconnect / user stop / answer end before tool completion -> `AbortController.abort()`; late results are discarded.
- Concurrency limit (default 4) and timeout (default 10s, tool may override).
- **Compiler pass and validation**: every answer (not only answers with `source` nodes) is processed by the gateway through the shared StreamLexer + expression/logic compiler (the server-side compiler pass comparing to the Blog). On completion the gateway runs `checkAnswer` on the full text, logs diagnostics and stats into the trace, and uses compiled plans for early triggers. Server precompilation echoing compiled ASTs to clients (optional `precompile`) is not required by the frame protocol in P0; it MUST NOT change client semantics and is measured against performance budgets in IU-012/IU-031.
- Testability: scheduler accepts injected `tools`, clock, and stream; pure and unit-testable; client tests reuse the same fixtures.

### 7.4 Prompt contract and `checkAnswer`

- `buildSystemPrompt({ specs, tools, examples?, locale? })`: deterministic output with a cache-busting version; includes (a) when to emit plain Markdown vs UI; (b) full component list, props, defaults and examples serialized from `ComponentSpec` (never hand-maintained drift), including **low-level primitives `Box`, `Text`, `Canvas`** and high-level widgets; (c) expression/action/logic rules (prefer `bind`; ban JS/HTML/CSS/class/style and raw event handler bodies; describe allowed `logic` block statement subset and budgets); (d) tool names and `source`/`args` usage; (e) Canvas drawing commands and token color names; (f) a few few-shot examples (including one primitive composition + logic block example).
- **Hard rules for the model (in the prompt)**: pure explanation / chit-chat / simple lists -> Markdown only; use UI only for comparison, visualization, interactive calculation, forms, charts, diagrams, or simulations; prefer high-level widgets when they fit, use `Box`/`Text`/`Canvas` + `logic` for unanticipated layouts/diagrams/computations; exact PascalCase names from the list only; interactive components on their own line and self-closing; a logic block uses the `logic` fenced info string and is placed before controls that call its functions; every `source` component must have a unique `id`; use `source` for uncertain/dynamic data instead of inventing it; at most 1-2 primary interactive blocks per answer; never output HTML/CSS/inline scripts/`class`/`style`/`eval`/timers.
- `checkAnswer(markdown, { specs, tools?, initial? })`: parses full text with the same StreamLexer/expression/logic compiler and returns `{ plans, diagnostics, stats }` with **no side effects** (no tool calls, no actions/state writes); validates logic block syntax/functions, Canvas draw references, primitives props, and budgets statically where possible. Used for server-side repair/filtering, logging, and test assertions. CLI: `bun server/check.ts --spec ... file.md`.

---

## 8. Real Verification Environment and Acceptance

### 8.1 Local baseline (measured during planning)

| Item | Status | Notes |
|---|---|---|
| `nsh` | 0.10.1 (`/opt/homebrew/bin/nsh`) | Verified `nsh build` (4-48 ms for one file) and hardened `nsh test` (`eval` throws) |
| Real models | Local Magpie gateway `http://127.0.0.1:3425`, 21 models (Kimi k3.2-flash/k3.1-pro, DeepSeek v4.1-flash, GLM-5.4/5.3, Gemini-4-neon, Grok-4.7, Qwen4, Mistral, ...) | SSE + `reasoning_content`/`content` verified; small `max_tokens` can be spent entirely on reasoning leaving empty content |
| Real tools | Open-Meteo (free, no key), TinyFish (`TINYFISH_API_KEY` present) | Called server-side only; keys never reach the client |
| Toolchain | Bun, Node, cargo/rustc, Xcode 27, docker, Ego Lite (`ego-browser` skill) | Available for gateway/automation/screenshots |
| To install | `nsh component add web` (in scope, approved), `nsh component add macos-linker` (needed for packaging), iOS simulator/Android (deferred) | Requires approval before execution |

### 8.2 Lab and gateway responsibilities

- `lab/`: real chat host with scenario sidebar (golden prompts + plain chit-chat + form + failure injection), model picker (21 from gateway `/models`), gateway URL config (`127.0.0.1:8788`), stop/retry, collapsible reasoning panel (`reasoning.delta` never enters the answer area), debug drawer (raw text / normalized / plans / diagnostics / state / logic function table with budget counters / Canvas command counts), theme toggle, `List`-based conversation with messageId <-> `AnswerStore` mapping and disposal, and at least one host domain component. Uses `nsh add --path ..`; ships permissive-dev and restricted `nsh.json` capability sets.
- `server/gateway.ts` (Bun, `127.0.0.1:8788` by default; `GATEWAY_HOST=0.0.0.0` only when explicitly testing other devices): `/models`, `/answer` (live SSE proxy to Magpie), `/replay/:id`, `/health`, honeypot `/honey` (logs all methods); records JSONL traces; query-based fault injection (`chunk`, `jitter`, `burst`, `abortAt`, `maxTokens`). Local request guards on non-`/honey` routes reject non-loopback `Host` authorities (DNS rebinding) and cross-site `Sec-Fetch-Site` with `403`; `POST /answer` and `POST /__honeypot/reset` reject non-loopback `Origin` (`403`), and `POST /answer` additionally requires `Content-Type: application/json` (`415`).
- **Trace format (v1)**: first line `{type:"trace.header", version:1, prompt, model, mode}`; then `{t: <ms offset>, type: <Frame or "reasoning.delta">, ...fields}`. Replay strictly advances by adjacent `t` deltas (in `nsh test`, use manual clock `open(..., { clock: {} })` + `app.clock.runFor`).
- Networking: Magpie only listens on `127.0.0.1:3425`; simulators/phones (future) use the gateway's `8788` port; never expose Magpie to the LAN.

### 8.3 Scenarios and test matrix

**P0 acceptance scenarios (all mandatory, mapped to the Blog)**:
1. **Two-city weather comparison** (Seattle vs Portland): real Open-Meteo `source` early trigger + `Row`/`Card`/`Stat`; verify side-by-side comparison (not two duplicate cards) and skeleton-to-data without layout jump.
2. **Bagel recipe scaling** (3 -> 7): `Slider bind="bagels"` + inline expression/text coupling; drag mid-stream and confirm the value survives later tokens.
3. **Last eight 5K paces**: host tool data -> `Chart` line/bar + empty/error degradation.
4. **What changed in this draft?**: `Diff` over two strings (Blog's diff scene).
5. **Quiz/choice form** (Input/Select/Checkbox/Button + actions) and **plain chit-chat** (the model must stay pure Markdown, no forced components).
6. **Image search early trigger**: a model request containing an image search source component (e.g. `<Image id="eiffel" source="image.search" args={...} alt="Eiffel Tower" />`) triggers the gateway tool as soon as the tag closes; the patch arrives (and the Image shows) before the answer finishes; verify with and without gateway and blocked-URL fallback.
7. **Unanticipated interface**: a watch-dimensions diagram or sunset simulator composed with `Box`/`Text`/`Canvas` + a `logic` block (bounded loop/conditional/state update) — verifies custom layout, drawing commands (token colors only), reactive redraw, transactional logic, and step-budget degradation.

**Failure-mode matrix (must test)**: mid-stream abort; `length` truncation; partial tag holdback; unknown tags; bad props; expression parse/eval errors; component implementation throws; blocked image URL; tool failure/timeout; invalid chart JSON; oversized answers; logic parse errors / budget overflow (infinite `while` hits `E_LOGIC_BUDGET` and rolls back) / read-only violation (`W_LOGIC_WRITE_IN_EXPR`) / unknown draw function / Canvas op overflow / raw color rejected; 50-message list recycling + auto-follow at bottom vs user scrolled up; IME/composition input during streaming.

**Test priority**: run `nsh test` first (L1/L2, hardened headless with manual clock); e2e (L3/L4/L5) comes after. Web pages are verified with **Ego Lite** (read the `ego-browser` skill; `ego-browser nodejs`), NOT `agent-browser`.

**Test levels**:
- **L1 pure logic (`nsh test` hardened, no UI)**: lexer split invariants, expressions/actions, IU-Logic parser/interpreter/budgets/transactions/read-only mode, Canvas command recorder, store, frame codec, checkAnswer, prompt snapshots.
- **L2 headless UI (`nsh test` + `open()` + manual clock)**: rendering, `app.press/type/drag/scroll/waitFor/texts/accessibility/viewStyle/layout`, ErrorBoundary, state preservation, trace replay, `app.clock.runFor()`.
- **L3 real macOS window/package**: `nsh run` (AppKit) + `nsh test --attach`; `nsh package --target macos` (needs `macos-linker`) verifying hardening and restricted capabilities.
- **L4 Web real browser**: `nsh run --target web` + Ego Lite (`ego-browser` skill) automation scripts + strict CSP + screenshots; verify browser-level channels (`<img>`, fetch) are blocked by CSP too.
- **L5 real model/tool**: lab + gateway + Magpie; multi-model eval (IU-040); red-team honeypot (IU-041).
- **L6 mobile**: deferred (out of initial scope).

### 8.4 Performance and definition of done

- **Performance budgets** (initial targets; calibrated and recorded in IU-012): steady-state streaming commit median <= 2 ms, p95 <= 5 ms (answer <= 4 KB, local machine); completed blocks show no `mount items` growth as new deltas arrive (`--trace` assertion); first interactive control usable before the stream ends; no continuous dropped frames while streaming + scrolling (60/120 fps target); 4 KB answer including a bounded logic call / Canvas redraw stays within the same commit budget; 50 messages / 100 components recycle without node/timer leaks.
- **P0 definition of done**: all M0-M4 issues closed (IU-044 deferred excluded); L1/L2 green under hardened `nsh test`; L3 macOS window screenshots + `--trace` budgets met; L4 Web browser suite green; all seven real scenarios pass on real Magpie models + real tools with recorded traces; multi-model eval report (including expressive-range suite) and red-team report exist with clear conclusions; `nsh check`/`nsh build` zero errors (warnings treated as findings); English docs (SPEC/GLOSSARY/README/qa) complete.
- **Future items** (M5) do not block P0.

### 8.5 Key design decisions and rationale

| Decision | Alternative | Why |
|---|---|---|
| Pure TSX nshm + optional reference server; **no Rust in the initial version** | Rust core nshm / mandatory server | Zero Rust toolchain gate for `nsh add`; TSX covers all hosts; server can be deployed separately (Bun/Workers) |
| Restricted AST expression subset, no arbitrary JS in P0 | `eval` / full JS runtime | NSH production hardening forbids `eval`; AST is budgetable, testable, server-verifiable; covers ~80% of scenarios |
| `AnswerStore` holds state; components get controlled props only | Component-local `signal`s | Survives streamed appends, renderCustom reentry, and List cell recycling; matches NSH run-once |
| StreamLexer rewrites tags into internal markers before `TextView` (`mdx:true`) | Native `tag` extension + raw attributes | `TextView.parse` loses literal-vs-expression origin; markers give stable keys, identity across rebuilds, holdback and virtual closure, while reusing `TextView` Markdown typography |
| Built-ins over `nsh/base` only, no dependency on `nsh-longbridge` | Use longbridge as base library | longbridge is a Rust component library (host must link Rust, wasm on Web); pure TSX covers all hosts; hosts can override via `components` |
| Tools are host-registered allowlist; `source` names only | Let the model inline URLs/requests | No arbitrary network from model output; keys server-side; early trigger testable and cancellable |
| P0 targets macOS + Web only on `nsh 0.10.x` | Multi-platform gate | Local environment and user scope; avoids untested claims; code stays platform-neutral |
| Initial release pure TSX; full sandbox / artifact escape hatch deferred | Include Rust sandbox/AppView now | Confirmed scope; keeps initial deliverable small and TSX-only |
| **P0 low-level primitives `Box`/`Text`/`Canvas`** + bound `logic` blocks | High-level widgets + declarative actions only | Blog's key bet is low-level primitives and model-authored JS so the model can build unanticipated interfaces; primitives with token-only props + a bounded JS-like AST interpreter preserve safety/hardening while raising expressive range. Full HTML escape hatch stays deferred. |
| **Bounded IU-Logic block** (JS-like statement subset, AST interpreter, transactional, budgets) | Only `set`/`toggle` actions; or arbitrary JS sandbox | Extends interactivity beyond `bind`/expressions (loops, functions, derived simulation) without `eval`, Rust, or host VM exposure; deviations from JS are explicit and testable |

---

## 9. Resolved Scope Decisions

Confirmed by the product owner:

1. **Web** is part of the P0 completion gate (`nsh component add web` in scope).
2. **`Diff`** is a P0 required component.
3. **`allowInlineExpressions` defaults to true**.
4. **Initial platforms: macOS only for device verification, plus Web for the P0 gate; pinned to the local NSH major line `0.10.x`** (iOS/Android/Linux/Windows/TUI deferred; no mobile acceptance in P0).
5. **All documentation in English; initial version pure TSX with no Rust crates/nshm**.
6. **Low-level primitives are P0 required**: `Box`, `Text`, and `Canvas` (safe token-only drawing commands). High-level widgets remain presets/sugar.
7. **Bounded IU-Logic blocks are P0**: `logic` fenced blocks use a JS-like statement subset interpreted to AST with hard budgets and transactional state; default `allowLogic: true`; no `eval`, no arbitrary JS, no full JS sandbox in the initial release.
8. **Server gateway default pass and image scenario**: every answer passes through the shared lexer/expression/logic compiler and `checkAnswer` validation diagnostics; an image-search early-trigger scenario is part of P0. **HTML/WebView escape hatch remains deferred** (interface documented; host-registered capability components cover P0 gaps).
