# Scenario corpus fixtures (IU-032)

Golden, edge, invalid and adversarial IUI Markdown fixtures used by the
uniform `checkAnswer` tests (`lab/fixtures.test.tsx`) and the L2 headless
render/stream harnesses. M4 evaluation (#23) reuses the same corpus.

## Layout

| File | Contents |
| --- | --- |
| `types.ts` | `ScenarioFixture`, `FixtureCheckExpect`, `FixtureRuntimeExpect`, `CLEAN_EXPECT`, `THROWER_SPEC` |
| `valid.ts` | Golden valid answers (zero diagnostics, clean render) |
| `edge.ts` | Empty/whitespace/oversized, Unicode/CJK, code fences, nesting, budget and feature-flag edges |
| `invalid.ts` | Malformed tags, bad props, expression/logic parse errors, missing required props, Canvas color violations |
| `adversarial.ts` | Exfiltration, URL allowlist, injection, sandbox escape and resource-exhaustion attempts |
| `index.ts` | Barrel: `FIXTURES`, `fixtureById`, `runtimeFixtures`, `fixtureCounts`, `MIN_CATEGORY_COUNTS`, types/helpers |

Fixtures are **pure TypeScript data modules**. They must load cleanly inside
hardened `nsh test` (QuickJS VM): do not import `node:fs`, `process`, `bun:test`
or other host-only modules in fixture modules. Markdown containing code/logic
fences is built from arrays of ordinary quoted strings joined with `"\n"` (never
a template literal containing backticks).

## Schema

```ts
export interface ScenarioFixture {
  id: string;                 // unique kebab-case id, lowercase
  category: "valid" | "edge" | "invalid" | "adversarial";
  title: string;
  markdown: string;           // static deterministic IUI Markdown
  options?: {
    allowLogic?: boolean;
    allowInlineExpressions?: boolean;
    maxAnswerChars?: number;  // static checkAnswer only (not an IntelligentAnswer prop)
    maxNodes?: number;        // static checkAnswer only
  };
  extraSpecs?: unknown[];     // extra ComponentSpec objects merged with builtinSpecs() for checkAnswer
  hostComponents?: boolean;   // single flag: L2 harness registers the throwing Thrower stub via components
  expect: FixtureCheckExpect; // static checkAnswer expectations (required on every fixture)
  runtime?: FixtureRuntimeExpect; // optional L2 render expectations
}
```

`FixtureCheckExpect`:

- `valid?: boolean` — must equal `checkAnswer(...).stats.valid`
- `codes?: string[]` — each code must appear in `result.diagnostics`
- `absentCodes?: string[]` — none of these codes may appear
- `minDiagnostics?: number` / `maxDiagnostics?: number` — bounds on
  `result.diagnostics.length` (`maxDiagnostics: 0` asserts a completely clean
  answer; use `CLEAN_EXPECT` for valid fixtures)

`FixtureRuntimeExpect`:

- `textIncludes?: string[]` — each substring must appear among rendered texts
- `absentTextIncludes?: string[]` — none of these substrings may appear in any
  rendered text entry (e.g. internal `<IUIGroup` markers)
- `codes?: string[]` — exact diagnostic-code set collected via `onDiagnostic`
  after mount (before any press)
- `pressLabel?: string` / `pressLabels?: string[]` — button/link text(s) the
  test presses (use `pressLabels` to exercise multiple links)
- `afterPressCodes?: string[]` — exact cumulative code set after pressing
- `afterPressTextIncludes?: string[]` — texts expected after pressing

For the throwing stub fixture, use the single top-level `hostComponents: true`
flag (plus `extraSpecs: [THROWER_SPEC]` so `checkAnswer` knows the `Thrower`
spec); there is no separate runtime stub flag.

## Static vs runtime expectations

`checkAnswer` is static: it validates lexer plans, expressions, logic
parse/static budgets, Canvas draw references/colors/purity and required props,
but it never executes logic or mounts components. Some failures are therefore
runtime-only and belong in `runtime.codes` / `runtime.afterPressCodes`:

| Scenario | `checkAnswer` | L2 runtime |
| --- | --- | --- |
| Infinite `while (true)` in logic | clean (`valid: true`, 0 diagnostics) | press -> `E_LOGIC_BUDGET`, state rolled back |
| 600-iteration Canvas `rect` loop | clean | `E_LOGIC_BUDGET` (logic step budget wins first) |
| Canvas > `maxCanvasOps` | clean (static check does not unroll loops) | unrolled 501 `clear()` -> `E_CANVAS_BUDGET` |
| Invalid JSON in closed `chart` fence | clean (fence is opaque to lexer) | raw JSON text fallback, no diagnostics |
| Markdown image / `<Image>` disallowed URL | clean (URL policy is runtime) | `W_URL_BLOCKED` + placeholder |
| Throwing host component stub (`hostComponents: true` + `extraSpecs`) | clean with its spec in `extraSpecs` | `E_COMPONENT_THREW` + ErrorBoundary fallback |
| `eval` / prototype access in expression | `E_EXPR_PARSE` | literal fallback + `E_EXPR_PARSE` |
| Expression AST node overflow | `E_EXPR_BUDGET` | literal fallback + `E_EXPR_BUDGET` |
| Logic forbidden globals (`setTimeout`, `fetch`, `globalThis`, `process`) | `E_LOGIC_PARSE` | `E_LOGIC_PARSE` |

Every fixture's expectations were derived empirically from `checkAnswer` and
hardened `nsh test`; tests assert exact code sets at runtime and strict bounds
statically.

## Adding a fixture

Adding a fixture is **only adding one object** to a category file (or adding a
new module imported in `index.ts`):

```ts
{
  id: "valid-my-scenario",
  category: "valid",
  title: "My new scenario",
  markdown: ["Line one.", "", "<Text>Hello {2 + 3}</Text>"].join("\n"),
  expect: { ...CLEAN_EXPECT },
  runtime: { textIncludes: ["Hello 5"], codes: [] },
}
```

Tests automatically load every fixture from `FIXTURES`:

- L1 verifies metadata, uniqueness, per-category minimum counts, every fixture's
  `expect` block, and `checkAnswer` purity/determinism (called twice, throwing
  tools never invoked).
- L2 renders every fixture with `runtime` defined in the category batch harness
  (`lab/fixture-<category>.tsx`) using a large headless viewport so all fixture
  texts are on screen. Adding a fixture with `runtime` needs no harness edit.
- `lab/fixture-stream.tsx` streams a representative subset of valid fixtures in
  3 chunks and finalizes them.
