# Lab Design Notes

Design, accessibility and motion notes for the built-in `answer-ui` library
(SPEC §6). The QA evidence matrix lives in `lab-artifacts/qa/` (gitignored) and
is summarized in [docs/qa/checklist.md](../docs/qa/checklist.md).

## Lab theme

The lab host declares its own semantic theme in `lab/nsh.json` (`cssVars.theme/light/dark`): graphite surfaces, a single citrus-lime accent in dark mode, a deep green accent in light mode, and a 12pt card/control radius. Light mode uses warm off-white backgrounds with white cards; dark mode uses graphite cards on a darker canvas with a distinct sidebar surface. Presentation code still consumes semantic tokens only (`bg-background`, `bg-card`, `bg-sidebar`, `text-foreground`, `text-muted-foreground`, `bg-primary`, `border-border`, `ring-ring`, `chart-1`…`chart-5`); raw colors exist only in the theme definition.

## Tokens and typography

All built-in components consume NSH semantic theme tokens only. Presentation
code contains no raw hex/RGB/HSLA values and no Tailwind palette classes
(`bg-blue-*`, `text-red-*`, …); model-supplied `class`/`style` props are dropped
by the component specs before rendering. Theme overrides follow the host's
`nsh.json` `theme` and `setThemeOverrides`.

### Semantic tokens used

| Purpose | Tokens | Used by |
| --- | --- | --- |
| Base canvas / text | `background`, `foreground` | Root surfaces, `Text`, `Input`, `Select` |
| Card surface | `card`, `card-foreground`, `border` | `Card`, `Stat`, `Chart`, `Diff`, `Button` (secondary border) |
| Quiet / secondary | `muted`, `muted-foreground` | Subtitles, hints, placeholders, tracks, skeletons, hover wash |
| Primary action | `primary`, `primary-foreground` | Primary `Button`, checked controls, progress fill, `Text tone="primary"` |
| Secondary action | `secondary`, `secondary-foreground` | Secondary `Button` |
| Danger / error | `destructive` (with `background`/`primary-foreground` text on filled surfaces) | Destructive `Button`/`Card`/`Box`, error states, negative deltas |
| Form borders | `input`, `border` | `Input`, `Select`, `Checkbox`, cards, dividers |
| Focus | `ring` | `focus-visible:ring-2 focus-visible:ring-ring` on every control |
| Popup | `popover`, `popover-foreground` | `Select` list |
| Data viz | `chart-1` … `chart-5` | `Chart` series, legends, `Canvas` tokens |
| Shape | `radius` (`rounded-(--radius)`) | Cards, boxes, buttons, inputs, selects, slider track, chart/stat/image surfaces |

Surface/tone pairings are fixed in the component implementations:

| Surface | Background | Title / body | Muted / secondary |
| --- | --- | --- | --- |
| `Card tone="default"` | `bg-card` | `text-card-foreground` | `text-muted-foreground` |
| `Card tone="muted"` | `bg-muted` | `text-foreground` | `text-muted-foreground` |
| `Card tone="primary"` | `bg-primary` | `text-primary-foreground` | `text-primary-foreground` |
| `Card tone="destructive"` | `bg-destructive` | `text-primary-foreground` | `text-primary-foreground` |
| `Box surface` | `card` / `muted` / `primary` / `destructive` | inherited `text-*-foreground` | same pairing as Card |
| `Text tone` | — | `default`/`muted`/`primary`/`destructive` | `muted-foreground` |
| `Button tone` | `primary` / `secondary` / transparent / `destructive` | `primary-foreground` / `secondary-foreground` / `foreground` / `background` | — |

### Typography

- Body and Markdown copy keep `TextView`'s default **15pt / 25.5pt** reading
  baseline; `Text size="base"` deliberately emits no size class so it inherits
  that baseline.
- Size scale: `text-xs` (12), `text-sm` (14), `base` (15), `text-lg` (18),
  `text-xl` (20), `text-2xl` (24). No literal font sizes are used.
- Weights: `font-normal` (400), `font-medium` (500), `font-semibold` (600),
  `font-bold` (700). Card/Stat titles and chart headings are semibold; metric
  values are semibold with `tabular-nums`.
- Secondary text uses `text-muted-foreground`, not a smaller size alone; the
  smallest reading text is `text-xs` (12pt).
- Monospace (`font-mono`) is reserved for code/identifiers (Canvas labels,
  `Text mono`, diff content, raw chart fallback).
- Control labels use `text-sm font-medium text-foreground`; helper/hint lines
  use `text-xs text-muted-foreground`.

### Spacing, radius and targets

- `Box` gap/pad tokens: `none` = 0, `xs` = 4pt (`gap-1`/`p-1`), `sm` = 8pt
  (`gap-2`/`p-2`), `md` = 16pt (`gap-4`/`p-4`), `lg` = 24pt (`gap-6`/`p-6`).
- Control spacing: label-to-control `gap-1.5` (6pt), sibling controls `gap-2`
  (8pt), card padding `p-4` (16pt), display cards `p-3` (12pt), icon/thumb
  gaps `gap-2.5`/`gap-3`.
- Radii: surfaces and controls use the theme radius (`rounded-(--radius)`);
  small parts such as the 20pt checkbox indicator use `rounded-sm`; circles and
  pills (`rounded-full`) are limited to intentional shapes (switch track/thumb,
  slider thumb/range, progress bar, chart legend dots).
- Touch targets: every interactive control has `min-h-11` (44pt) on phones;
  slider tracks are `h-11` with the visual rail centered inside; checkbox and
  switch rows are `min-h-11`; inputs/selects/buttons are `min-h-11`.

## Motion tokens

Motion stays lightweight and tokenized; there is no spring, shader or gesture
animation in the built-in library.

| Token | Value | Class / API | Use |
| --- | --- | --- | --- |
| `fast` | 150ms, `ease-out` | `duration-150 ease-out` | Hover wash, press feedback, control state changes, Select popup entrance |
| `base` | 200ms, `ease-out` | `duration-200 ease-out` | Surface tone transitions on `Card`/`Box` |
| `loading` | native pulse | `animate-pulse` (indeterminate `Progress`/`Button` busy, skeletons) | Loading only; never decorative |

Reduced motion: every transition carries `motion-reduce:transition-none` and
press scales carry `motion-reduce:active:scale-100` /
`motion-reduce:hover:scale-100`; loading pulses carry
`motion-reduce:animate-none`. `Select` gates its popup motion through the pure
helper `selectPopupClasses(reduceMotion())`: reduced motion returns the base
popup class with `popupStartingClass: null`, normal motion returns the
`transition-all duration-150 ease-out` class with
`popupStartingClass: "opacity-0 scale-95"`. Focus rings appear immediately with
no transition so keyboard focus is always visible.

Switch geometry (points): track `44 × 24` with a 1pt border, `20 × 20` thumb,
2pt inset on every side (1pt border + 1pt margin), and 20pt checked travel
(`checked:translate-x-5`). Checked horizontal layout is
`2 + 20 + 20 + 2 = 44`, so left and right insets are symmetric and the thumb
never overlaps the track border (verified by `switchGeometry()` and layout-box
assertions in `design-qa.test.tsx`).

## Motion inventory

Every state change in the built-in library is listed below. "None" entries
include the reason they intentionally have no motion.

| Component | State change | Motion mechanism | Tokens / duration | Reduced-motion fallback | Verification evidence |
| --- | --- | --- | --- | --- | --- |
| `Button` | Hover wash (primary/secondary/destructive opacity, ghost `bg-muted`) | Transition (`transition-all`) | `fast` 150ms ease-out | `motion-reduce:transition-none` | `design-qa.test.tsx` keyboard/focus + motion-class tests; `lab-artifacts/qa/design-inputs-*.png`, `design-states-controls-*.png` |
| `Button` | Press (scale 0.97 + deeper opacity) | Transition + `active:scale-[0.97]` | `fast` 150ms ease-out | `motion-reduce:transition-none`, `motion-reduce:active:scale-100` | `BUTTON_BASE_CLASS` assertion in "motion token classes and reduced-motion gates are configured"; `nsh build` 0 unknown-class warnings |
| `Button` | Disabled / busy | Native `nsh/base` Button disabled state; busy shows indeterminate `Progress` pulse | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-states-controls-*.png` |
| `Slider` | Hover / press thumb scale, track opacity | Transition + `hover:scale-105 active:scale-95` | `fast` 150ms ease-out | `motion-reduce:transition-none`, scale classes reset to 100 | `design-qa.test.tsx` Tab/Arrow test; `design-inputs-*.png` |
| `Slider` | Drag thumb and range fill | None: thumb follows the pointer 1:1 in the same frame (no easing); range width is not animated | — | n/a (instant) | Existing `inputs.test.tsx` drag test; `design-inputs-*.png` |
| `Slider` | Value readout changes while dragging | None: updates many times per second; a dense live value must not animate | — | n/a | `design-qa.test.tsx` keyboard test (`radius=5`) |
| `Switch` | Hover / press opacity, track color, thumb travel | Transition + `checked:translate-x-5 active:scale-95` | `fast` 150ms ease-out | `motion-reduce:transition-none`, `motion-reduce:active:scale-100` | `design-qa.test.tsx` Space toggle, geometry test and motion-class test; `design-inputs-*.png`, `design-checked-desktop-light.png`, `design-checked-desktop-dark.png`, `design-checked-phone-light.png`, `design-checked-phone-dark.png`, `design-states-controls-*.png` |
| `Checkbox` | Hover / press wash, checked box color, checkmark fade | Transition + checkmark `opacity-0`/`opacity-100` | `fast` 150ms ease-out | `motion-reduce:transition-none` | `design-qa.test.tsx` Enter toggle; `design-inputs-*.png`, `design-checked-desktop-light.png`, `design-checked-desktop-dark.png`, `design-checked-phone-light.png`, `design-checked-phone-dark.png` |
| `Input` | Hover/focus border, active opacity | Transition | `fast` 150ms ease-out | `motion-reduce:transition-none` | `design-qa.test.tsx` typing test; `design-inputs-*.png` |
| `Select` | Trigger hover/focus/active | Transition | `fast` 150ms ease-out | `motion-reduce:transition-none` | `design-qa.test.tsx` keyboard open/choose; `design-inputs-*.png` |
| `Select` | Popup opens | Native popup `popupStartingClass="opacity-0 scale-95"` → `popupClass` `transition-all` | `fast` 150ms ease-out | `selectPopupClasses(true)` returns `popupStartingClass: null` and a base class without transitions | `design-qa.test.tsx` motion-class test (`selectPopupClasses(true/false)`), reduced-motion test; existing `inputs.test.tsx` popup tests |
| `Select` | Popup closes | None: native `Select` removes the listbox immediately so keyboard/assistive state is synchronous; an exit transition kept `role:listbox` mounted and broke immediate close assertions | — | n/a (instant) | Existing `inputs.test.tsx` keyboard test; `design-qa.test.tsx` form test |
| `Card` | Surface tone changes (`tone` prop) | Transition (`transition-colors`) | `base` 200ms ease-out | `motion-reduce:transition-none` | `CARD_TRANSITION_CLASS` assertion in "motion token classes and reduced-motion gates are configured"; static light/dark matrix `design-layout-*.png` |
| `Box` | Surface tone/border changes | Transition (`transition-colors`) | `base` 200ms ease-out | `motion-reduce:transition-none` | `BOX_TRANSITION_CLASS` assertion in "motion token classes and reduced-motion gates are configured"; static light/dark matrix `design-primitives-*.png` |
| `Stat` | Loading skeleton | Native pulse | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-states-a-*.png` |
| `Progress` | Indeterminate/loading pulse | Native pulse | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-states-a-*.png` |
| `Progress` | Determinate value change | None: width updates directly; animating width would cost layout every frame and values may tick rapidly | — | n/a | Existing `display.test.tsx`; `design-display-*.png` |
| `Chart` | Loading skeleton | Native pulse | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-states-b-*.png` |
| `Chart` | Data update / empty / error swap | None: plot redraws natively; data can update rapidly | — | n/a | Existing `display.test.tsx`; `design-display-*.png`, `design-charts-*.png` |
| `Diff` | Loading skeleton / ready / error swap | Native pulse for loading; no entrance motion on diff rows | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-diff-image-*.png` |
| `Image` | Loading skeleton → loaded / error / blocked / empty | Native pulse while loading; placeholder swap is instant | `loading` pulse | `motion-reduce:animate-none` | `design-qa.test.tsx` states test; `design-diff-image-*.png` |
| `Canvas` | Reactive redraw from state/logic changes | None: draw commands re-execute reactively; SPEC forbids animation loops | — | n/a | Existing `canvas.test.tsx`; `design-primitives-*.png`, `design-all.tsx` test |
| `Row` | Columns stack/unstack on width change | None: window/container resize is not a user drag; layout jumps avoid animating every resize | — | n/a | Existing `layout.test.tsx`; `design-layout-*.png` phone/desktop |
| All controls | Keyboard focus-visible ring | Immediate `boxShadow` ring, no transition | — | n/a (focus must be immediate) | `design-qa.test.tsx` Tab traversal + `viewStyle.boxShadow` assertions; `design-inputs-focus-*.png` |
| Disabled controls | Hover / press | None: disabled controls take no presses and show no hover/press feedback | — | n/a | `design-qa.test.tsx` states test; `design-states-controls-*.png` |

No sound is used by the built-in library.

## Verification summary

- `nsh build lab/App.tsx` and `nsh check` report 0 errors / 0 warnings
  (including 0 unknown Tailwind class warnings for the motion classes).
- `lab/design-qa.test.tsx` covers the default registry, host overrides, keyboard
  traversal/focus rings, reduced motion, loading/error/disabled/checked states,
  Switch geometry and tokenized motion-class/reduced-motion-gate configuration
  on headless and Web targets.
- Motion claims are verified as follows (no runtime animation-frame/pixel
  measurement is claimed): exported class constants
  (`BOX_TRANSITION_CLASS`, `CARD_TRANSITION_CLASS`, `BUTTON_BASE_CLASS`) and
  `selectPopupClasses(true/false)` are asserted in "motion token classes and
  reduced-motion gates are configured"; `switchGeometry()` and layout-box
  assertions are in "checked Switch and Checkbox render enabled with symmetric
  Switch thumb insets"; reduced-motion operability is tested by "reduced motion
  mode keeps default controls operable"; `nsh build` reports 0 unknown-class
  warnings; screenshots verify the static light/dark states.
- The Web screenshot matrix (`nsh test design-qa.test.tsx --target web
  --headless`) writes **44 PNGs** into `lab-artifacts/qa/` (light/dark ×
  desktop 1100×900 / phone 390×844, plus four focus-visible captures and four
  checked-state captures); `scripts/qa-index.mjs` builds
  `lab-artifacts/qa/index.json` from those PNGs (file/harness/state/viewport/
  scheme/bytes/size entries).
- The lab Showcase (`lab/App.tsx`, default view) is covered by
  `lab/showcase.test.tsx`: `checkAnswer` validity of the curated `iui/1` source
  (zero errors/warnings), live control interaction (`Advance time`), workspace
  switch to Chat host + scenario selection, and a 390px phone layout check.
  `nsh test showcase.test.tsx --target web --headless` captures
  `lab-showcase-light.png` / `lab-showcase-dark.png` in `docs/qa/screens/`. The lab manifest declares no filesystem
  capability (`fs` is absent), no model/tool keys, and only the network hosts
  needed by its gateway/Open-Meteo/image allowlist; the library itself adds no
  capability requirements.


## Lab host shell motion inventory

The lab chat shell (`lab/app/ui.tsx`, `lab/app/chat-screen.tsx`,
`lab/app/message-row.tsx`, `lab/app/panels.tsx`) reuses the same motion
tokens as the library (150 ms `ease-out` fast feedback, native `animate-pulse`
for loading only) and gates every transition with reduced-motion classes.

| Surface | State change | Motion mechanism | Tokens / duration | Reduced-motion fallback | Verification evidence |
| --- | --- | --- | --- | --- | --- |
| `LabButton` (header, sidebar toggle, Send/Stop/Retry, Reasoning, Inspect, Debug) | Hover wash / press | `transition-all` + `active:scale-[0.97]` + opacity wash | `fast` 150 ms ease-out | `motion-reduce:transition-none`, `motion-reduce:active:scale-100` | `lab-host.test.tsx` keyboard/theme/stop/retry/failure tests; `nsh build` 0 unknown-class warnings |
| `LabButton` | Disabled / busy | Native `nsh/base` disabled state; `opacity-50`; no press feedback | — | n/a (disabled) | `lab-host.test.tsx` Send/Stop/Retry enabled-state assertions |
| `LabListButton` (scenario sidebar) | Hover / press / selected | `transition-all` + `hover:bg-muted` + `active:opacity-90` + `selected:border-primary selected:bg-muted` | `fast` 150 ms ease-out | `motion-reduce:transition-none` | `lab-host.test.tsx` scenario selection + keyboard Enter test |
| `LabTextField` / `LabSelectField` | Hover / focus border, press opacity | `transition-colors` + `hover:border-ring` + `focus-visible:ring-2 ring-ring` | `fast` 150 ms ease-out | `motion-reduce:transition-none` | `lab-host.test.tsx` gateway URL debounce, model select, prompt typing tests |
| `LabSelectField` popup | Open / close | None: `nsh/base` Select listbox appears/disappears immediately (synchronous keyboard/assistive state) | — | n/a (instant) | `lab-host.test.tsx` model picker open/choose/close assertions |
| Theme toggle (`setColorScheme`) | Light ↔ dark palette swap | None: tokens resolve immediately; no cross-fade so contrast and text measurement update in the same frame | — | n/a (instant) | `lab-host.test.tsx` root `viewStyle` background-change assertion; `lab-light.png` / `lab-dark.png` |
| Debug drawer / sidebar `If` panels | Open / close / layout reflow | None: panels mount/unmount immediately; avoids animating layout while messages stream and keeps keyboard focus deterministic | — | n/a (instant) | `lab-host.test.tsx` debug drawer, layout overflow, recycling tests |
| Reasoning panel | Collapse / expand | None: `If` shows/hides the reasoning block immediately; the disclosure button exposes `expanded` state | — | n/a (instant) | `lab-host.test.tsx` reasoning collapsed/expanded/collapsed assertions |
| Conversation streaming | New text / components | No entrance animation per delta; `TextView` streaming caret and block-preserving updates; List maintains scroll position | — | n/a (streaming) | `lab-host.test.tsx` streaming, Stop, Retry, recycling tests |
| `WeatherCard` / `Stat` / `Image` loading | Skeleton / loading state | Native pulse | `loading` pulse | `motion-reduce:animate-none` | `lab-host.test.tsx` WeatherCard real-shape patch and image allowlist tests; `nsh build` 0 warnings |
| Focus rings on all lab controls | Keyboard focus | Immediate `focus-visible:ring-2 ring-ring` (`boxShadow`), no transition | — | n/a (focus must be immediate) | `lab-host.test.tsx` Tab focus-ring keyboard test |
| `LabNavItem` (workspace + scenario sidebar) | Hover / selected | `transition-colors` + `hover:bg-sidebar-accent` / `selected:bg-sidebar-accent` | `fast` 150 ms ease-out | `motion-reduce:transition-none` | `lab-host.test.tsx` scenario selection/keyboard test; `showcase.test.tsx` workspace switch; `lab-showcase-*.png` |
| `LabSearchField` (sidebar scenario search) | Hover / focus | `transition-colors` + border/ring change | `fast` 150 ms ease-out | `motion-reduce:transition-none` | `showcase.test.tsx`; `nsh build` 0 warnings |
| Workspace view switch (`Showcase` ↔ `Chat host`) | Mount / unmount | None: views swap immediately; active streams keep running in `SessionManager`, Chat remounts at the bottom (`initialScrollAtEnd`) and Showcase local demo state resets | — | n/a (instant) | `showcase.test.tsx` showcase → chat host + scenario selection; `lab-host.test.tsx` |
| Showcase hero / KPI cards | Static content | None: content is immediately available; no entrance animation | — | n/a | `showcase.test.tsx` source validation + screenshots; `lab-showcase-*.png` |
| Showcase interactive demos (Quiz form, Bagel scaling, Canvas sunset, Chart/Diff/Progress) | Control interaction / state changes | Reuses the built-in library motion inventory above (Slider drag, Switch/Checkbox/Button transitions, Canvas reactive redraw) | `fast` 150 ms ease-out / library tokens | Library `motion-reduce:*` gates | `showcase.test.tsx` live `Advance time` state change; `lab/showcase.test.tsx` source checkAnswer validity |

No sound is used by the lab host shell.
