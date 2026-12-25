# GLOSSARY — NSH-intelligent-ui

> Domain terms only; implementation details and normative parameters live in [docs/SPEC.md](docs/SPEC.md).

| Term | Definition | Not to be confused with |
|---|---|---|
| **Answer** | One model response rendered as a complete document (Markdown blocks + component nodes + interactive state) | Not a conversation; not an engine |
| **Answer Block** | A block-level document element produced by `TextView` | Not a component instance |
| **IUI Markdown (`iui/1`)** | The text protocol: Markdown + PascalCase component tags + `{expr}` interpolation + data code blocks | Not MDX, not HTML |
| **Node** | One component tag instance in the document, described by a `NodePlan` and identified by a `key` | Not an NSH native view |
| **Node Key** | Stable identity of a node across streaming updates; from explicit `id` or generated `n<seq>` | Not an NSH `testID` (though it may map to one) |
| **Node Plan (`NodePlan`)** | Compiled result the StreamLexer produces per tag (name, attr plans, action plans, source plan) | Not a component implementation |
| **StreamLexer** | Lexer that consumes cumulative raw text, skips literal regions, withholds incomplete tags, rewrites controlled tags to internal markers, and appends virtual closers | Not the Markdown parser |
| **Marker** | Internal custom node written into normalized Markdown: `<IUINode key="..."/>` or `<IUIGroup key="...">...</IUIGroup>` | Not a component name the model writes |
| **Normalized Markdown** | Rewritten Markdown handed to `TextView` with `mdx:true` | Not raw model output |
| **Virtual Closure** | Synthetic close tags appended to unclosed containers while streaming; real close tags replace them | Not final-state repair (unclosed tags become text) |
| **Holdback** | Withholding the trailing incomplete tag head during streaming so raw markup never flashes | Not dropping content (final state keeps it as text) |
| **Expr / IU-Expr** | Restricted, read-only, side-effect-free expression language evaluated from AST | Not JavaScript `eval` |
| **Action / IU-Action** | Declarative event actions (write state / call tool / emit event) | Not an arbitrary event handler function |
| **Scope** | Expression evaluation context (roots `state`, `data`, `answer`, ...) | Not the JS global scope |
| **AnswerStore** | Per-answer runtime container: state cells, data slots, diagnostics, lifecycle | Not a global NSH store; not conversation storage |
| **State Cell** | A named reactive signal inside AnswerStore (target of `bind`) | Not a component-local signal |
| **Data Slot** | A data value bound to a node key (from `data` expr, `source`, or `answer.patch`) | Not a state cell |
| **Component Spec (`ComponentSpec`)** | Component allowlist contract: name, props/events, children shape, defaults, examples, restricted flag | Not a component implementation |
| **Registry** | Effective set of built-in + host-overridden/added specs and implementations | Not a theme/skin |
| **answer-ui** | Built-in default component layer over `nsh/base`, theme tokens only | Not `nsh/base` itself, not another skin library |
| **Component Impl** | Concrete TSX function receiving controlled props and runtime context | Not a spec |
| **Source** | Data source name declared by `source="tool"`; auto-fetched into the node's data slot | Not a URL, not arbitrary network access |
| **Tool** | Named host callback (`tools[name]`) usable by `source` / `call` | Not a model-defined function |
| **Tool Name / `call`** | Action `call('tool', args, into?)` invoking a host tool; always uses client `tools` | Not server `source` auto-fetch |
| **Patch (`answer.patch`)** | Frame/operation writing one node's data slot | Not hot-update patches |
| **Frame** | Transport unit in server mode: `answer.delta`, `reasoning.delta`, `answer.patch`, `answer.done`, `answer.error`, etc. | Not a UI paint frame |
| **Reasoning** | Model thinking (`reasoning_content` / `reasoning.delta`), separate from answer Markdown | Not part of the Answer document |
| **Diagnostic** | Structured finding (code/severity/message/key/attr) | Not a thrown user-facing error; handled by degradation rules |
| **Degradation** | Stable fallback for unknown components, bad props, eval failures, or throwing components | Not a blank screen; not silent ignore |
| **Per-node ErrorBoundary** | `ErrorBoundary` wrapping each component node, isolating implementation exceptions | Not global error handling |
| **Lab** | In-repo real test host app (`lab/`) with scenarios, debug drawer, conversation list | Not a production chat product |
| **Gateway** | Local Bun gateway (`server/gateway.ts`): proxies real models, records/replays traces, injects faults, honeypot, scheduler hooks | Not a model service; not a public deployment |
| **Trace** | JSONL event sequence with relative timing `t` (frames/text), replayable offline deterministically | Not a text log |
| **Replay** | Re-emitting a trace by its `t` offsets for deterministic regression tests | Not calling the model again |
| **Harness / Eval** | Multi-model evaluation script and report (IU-040) | Not unit tests |
| **Honeypot** | `/honey` endpoint on the gateway to detect model-induced egress; acceptance requires zero hits | Not a real external service |
| **Server-managed source** | State where an `id` has received a server patch, so the client does not duplicate the fetch | Not disabling client tools |
| **Artifact (future P2)** | Model-generated full TSX project compiled to run in a separate `AppView` / cross-origin iframe | Not an inline component inside an answer |
| **Primitive (Box / Text / Canvas)** | Low-level tokenized components exposed to the model so it can compose unanticipated layouts, typography and diagrams without raw CSS/class (`Box` layout container, `Text` token-styled text, `Canvas` recorder-backed drawing) | Not the high-level widgets (`Card`, `Slider`, `Chart`, `Diff`, ...); not raw NSH `View`/`Text` with arbitrary style |
| **IU-Logic / Logic Block** | A fenced `logic` block of bounded, JS-like function declarations interpreted to AST with hard step/node/depth budgets, transactional state writes and read-only expression mode | Not arbitrary JavaScript; not `eval`; not a QuickJS sandbox |
| **Canvas Draw Function** | A logic function referenced by `Canvas draw`, run in read-only draw mode, emitting only token-colored safe drawing commands through the Canvas recorder (<= `maxCanvasOps`) | Not a raw 2D context, not DOM/canvas element access, not network/image drawing |
| **Expressive Range Suite** | The eval subset of prompts (custom diagrams, layouts, bounded simulations) that measures whether primitives + logic close the gap to HTML/JS baseline | Not the standard UI-suitable prompt set (IU-040) |

