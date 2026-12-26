# Theme Ecosystem Adapters

`nsh-intelligent-ui` is built on `nsh/base` and NSH semantic theme tokens, with
**no runtime dependency on `nsh-longbridge` or `shadcn-nsh`**. This document
defines the small interface every NSH theme ecosystem uses to integrate with
`<IntelligentAnswer>` and keep the answer surface visually consistent.

Entry point:

```ts
import {
  ANSWER_THEME_TOKENS,
  ANSWER_THEME_COLOR_TOKENS,
  ANSWER_THEME_OPTIONAL_TOKENS,
  defineAnswerTheme,
  answerTheme,
  answerThemeCssVars,
  mergeAnswerTheme,
  missingAnswerThemeTokens,
  resolveAnswerTheme,
} from "nsh-intelligent-ui/theme";
```

The `nsh-intelligent-ui/theme` entry is **pure TypeScript** (no `nsh`/`nsh/base`
imports): Bun tooling, validators, server code and tests can import the token
contract and adapter helpers without an NSH runtime. The NSH-aware component
merge helpers live in `nsh-intelligent-ui/ui` (also re-exported from the root
`nsh-intelligent-ui` entry):

```ts
import {
  answerThemeComponents,
  resolveAnswerThemeKit,
} from "nsh-intelligent-ui/ui";
```

---

## 1. Token contract

Built-in components and Canvas drawing consume semantic tokens only. The
required contract (`ANSWER_THEME_TOKENS`) is:

| Group | Tokens |
|---|---|
| Surfaces | `background`, `foreground`, `card`, `card-foreground`, `popover`, `popover-foreground` |
| Actions / selection | `primary`, `primary-foreground`, `secondary`, `secondary-foreground`, `accent`, `accent-foreground`, `destructive` |
| Quiet / form / focus | `muted`, `muted-foreground`, `border`, `input`, `ring` |
| Data visualization | `chart-1`, `chart-2`, `chart-3`, `chart-4`, `chart-5` |
| Shape | `radius` |

Optional tokens (`ANSWER_THEME_OPTIONAL_TOKENS`):

- `font-sans`, `font-mono` — follow NSH defaults when absent;
- `sidebar`, `sidebar-foreground`, `sidebar-primary`,
  `sidebar-primary-foreground`, `sidebar-accent`, `sidebar-accent-foreground`,
  `sidebar-border`, `sidebar-ring` — accepted by Canvas commands and host
  shells, not required by built-in answer components.

If a host theme defines this contract (shadcn-style token sets such as
`shadcn-nsh` presets normally do), built-in components automatically follow the
host's colors, surfaces, light/dark values and `radius`. No component code
change is needed.

Check coverage with:

```ts
const missing = missingAnswerThemeTokens(hostTheme); // [] when complete
```

`hostTheme` is the same object shape as `nsh.json` `"theme"`:

```ts
{ cssVars: { theme?: {...}, light?: {...}, dark?: {...} } }
```

---

## 2. Adapter interface

```ts
interface AnswerThemeAdapter {
  id: string;                         // stable id, e.g. "shadcn-nsh/graphite"
  label?: string;                     // display label (defaults to id)
  description?: string;
  tokenMap?: Partial<Record<AnswerThemeToken, string>>; // answer token -> host token
  theme?: { cssVars: { theme?: {}, light?: {}, dark?: {} } }; // explicit token layer
  components?: ComponentsInput;       // optional built-in overrides
}
```

`defineAnswerTheme(adapter)` validates and normalizes the adapter:

- `id` must be non-empty;
- `tokenMap` keys must be known answer tokens; values are NSH token names
  (a leading `--` is stripped, so `{ primary: "--brand" }` and
  `{ primary: "brand" }` both generate `primary: var(--brand)`);
- `theme.cssVars` values must be strings or finite numbers;
- `components` entries must be a plain implementation function targeting a
  built-in name, or `{ spec, impl }` with `spec.name` equal to the key.

Invalid adapters throw a `TypeError` with a clear message.

---

## 3. Resolving a theme

```ts
const resolved = resolveAnswerTheme(adapter, hostTheme);
// resolved.theme        NSH Theme object (host values win; adapter fills missing tokens)
// resolved.tokenMap     normalized aliases
// resolved.missingTokens required tokens still absent (empty when complete)

// NSH-aware component merging (import from `nsh-intelligent-ui/ui`):
const kit = resolveAnswerThemeKit(adapter, hostTheme);
// kit.components        built-ins + adapter component overrides
// kit.theme/tokenMap/missingTokens same as resolveAnswerTheme
```

- `resolveAnswerTheme(adapter, hostTheme)` — merge over the host's current
  theme without overriding host values. Pass the full app theme (`nsh.json`
  `"theme"`) so `setTheme(resolved.theme)` does not drop host-only tokens.
- `resolveAnswerTheme(adapter)` — adapter layer only; `missingTokens` lists
  tokens the adapter itself does not provide.
- `mergeAnswerTheme(hostTheme, adapter)` — returns the merged NSH `Theme`.
- `answerTheme(adapter)` / `answerThemeCssVars(adapter)` — only the adapter's
  token layer (for merging into `nsh.json` manually).
- `answerThemeComponents(adapter, hostComponents?)` — built-ins + adapter
  overrides + host overrides (host `components` win); spec-only adapter
  entries keep the built-in implementation.
- `resolveAnswerThemeKit(adapter, hostTheme?)` — `resolveAnswerTheme` result
  plus the merged `components` map (convenience for hosts that pass
  `components={kit.components}` instead of `themeAdapter`).

### Applying the token layer

If the host theme already defines the contract tokens (standard shadcn-style
themes), you do not need to apply anything.

Otherwise, either merge into `nsh.json` `"theme"` or apply at runtime:

```ts
import { setTheme } from "nsh";
import { resolveAnswerTheme } from "nsh-intelligent-ui/theme";

// `appTheme` is the full NSH Theme the app was built with (nsh.json "theme").
const kit = resolveAnswerTheme(shadcnNshAdapter, appTheme);
if (kit.missingTokens.length > 0) {
  // adapter/theme is incomplete — add the missing tokens before shipping
}
setTheme(kit.theme);
```

`setTheme` replaces the whole app theme; always pass the merged theme (not an
adapter-only layer) when the app has other host tokens.

---

## 4. Using an adapter in the host

```tsx
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { defineAnswerTheme } from "nsh-intelligent-ui/theme";

export const shadcnNshAdapter = defineAnswerTheme({
  id: "shadcn-nsh",
  label: "shadcn-nsh",
  // Standard shadcn token names already match ANSWER_THEME_TOKENS.
  // Map only diverging names:
  // tokenMap: { primary: "brand", card: "surface" },
  // Optional component overrides:
  // components: { Button: ShadcnButtonAdapter, Input: ShadcnInputAdapter },
});

<IntelligentAnswer
  source={answer}
  themeAdapter={shadcnNshAdapter}
  components={{ WeatherCard: { spec: weatherSpec, impl: WeatherImpl } }}
/>
```

Merge order for component implementations:

```text
built-in implementations
  < adapter.components (themeAdapter prop)
  < host components prop
```

`themeAdapter` only resolves component overrides; token application stays
explicit through the host theme / `setTheme` as shown above. This keeps
`<IntelligentAnswer>` side-effect free and safe to mount many times. The
`themeAdapter` prop validates the adapter via `defineAnswerTheme`; prefer
defining adapters once with `defineAnswerTheme(...)` so invalid adapters fail
at startup rather than during render.

---

## 5. Writing component overrides (for full visual parity)

If an ecosystem wants its own controls instead of the built-in styling, provide
thin wrappers. A **plain function** override keeps the canonical built-in spec
(prop allowlist, required props, events, types), so model output stays
validated; `{ spec, impl }` replaces both spec and implementation (update
`buildSystemPrompt({ specs })` and `checkAnswer(..., { specs })` too).

A wrapper must honor the answer component contract:

- props are reactive getters (read them in JSX/closure, do not snapshot);
- `props.onPress` / `props.onChange` are compiled IU-Action functions — call
  them; never replace bound state with component-local state;
- use `props.value` when present (a `bind` getter), with a local fallback
  signal only for uncontrolled use;
- pass through `disabled`, `busy`, labels, roles, keyboard/focus behavior,
  loading/error/empty states, and reduced-motion handling.

Helpers are exported from `nsh-intelligent-ui/ui`:

```tsx
import { Button as BaseButton } from "nsh/base";
import { Text } from "nsh";
import { callAction } from "nsh-intelligent-ui/ui";

export function ThemedButton(props: Record<string, any>) {
  const label = (): string =>
    typeof props.label === "string" && props.label.length > 0
      ? props.label
      : "Button";
  const disabled = (): boolean =>
    props.disabled === true || props.busy === true;
  return (
    <BaseButton
      accessibilityLabel={label()}
      disabled={disabled()}
      onPress={() => callAction(props, "onPress")}
      class="min-h-11 rounded-(--radius) bg-primary px-3"
    >
      <Text class="text-primary-foreground">{label()}</Text>
    </BaseButton>
  );
}
```

Useful helpers: `createControlValue`, `emitChange`, `callAction`, `labelOf`,
`isDisabled`, `isBusy`, `normalizeOptions`, `formatSliderValue` (plus types
`ControlProps`, `ControlValue`).

Only override what the ecosystem actually replaces. Protocol-specific
components (`Diff`, `Chart`, `Canvas`, `Stat`, `Progress`, `Box`, `Text`) are
not ordinary UI controls and should usually keep the built-in implementation.

---

## 6. Example: shadcn-nsh host

`shadcn-nsh` presets ship shadcn-style token sets (`background`, `card`,
`primary`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`,
`ring`, `chart-1..5`, `radius`, ...). A zero-code adapter is usually enough:

```ts
export const shadcnNshAnswerTheme = defineAnswerTheme({
  id: "shadcn-nsh",
  label: "shadcn-nsh",
});
```

- Colors, surfaces, light/dark and radius follow the active `shadcn-nsh` preset
  automatically because the token names match the contract.
- If a preset uses different token names, add `tokenMap` (or explicit
  `theme.cssVars`) and merge with `resolveAnswerTheme(adapter, appTheme)`.
- For full control parity (compact controls, capsule shapes, glass/material
  surfaces), override `Button`, `Input`, `Select`, `Slider`, `Switch`,
  `Checkbox` with wrappers around the host's copied `shadcn-nsh` components;
  keep built-in `Card`, `Diff`, `Chart`, `Canvas`, `Box`, `Text`, `Stat`,
  `Progress`, `Image` unless you want to replace them too.
- Hosts own the QA of overridden components: keyboard/focus, roles/names,
  light/dark contrast, reduced motion, 44pt touch targets, and a no-eval audit
  for any copied component source.

The same pattern works for `nsh-longbridge`, custom `nsh.json` themes, or
multi-preset apps that call `setTheme` at runtime.

---

## 7. Guarantees and boundaries

- Built-ins use semantic tokens only; no raw hex/RGBA/palette classes and no
  model-supplied `class`/`style` reach NSH views.
- `nsh-intelligent-ui/theme` is pure TS (no NSH runtime imports), so token
  contract and adapter helpers can be used in Bun tests, validators and
  tooling. Component merging (`answerThemeComponents`, `resolveAnswerThemeKit`)
  lives in `nsh-intelligent-ui/ui` because it imports the built-in components.
- Host theme values always win over adapter defaults during merge.
- Replacing a spec changes what the model can emit; the host must pass the new
  spec set to the prompt builder and validator and keep the allowlist strict.
