# `<Html>` Escape Hatch (Future / M5, host opt-in)

Status: implemented as an **opt-in host component** on the
`nsh-intelligent-ui/html` subpath (also re-exported from the package root).
Protocol scope: SPEC §4.2 rule 4. P0 keeps `Html` out of the default
`builtinComponents()` map and out of the model prompt vocabulary; a host must
register it explicitly.

## Default opt-in stance

- `Html` is **not** in `builtinComponents()`, `builtinSpecMap()` or
  `BUILTIN_COMPONENT_NAMES`.
- Recommended registration (carries the prop allowlist spec):

  ```tsx
  import { htmlEscapeComponents } from "nsh-intelligent-ui/html";

  <IntelligentAnswer source={answer} components={htmlEscapeComponents} />
  ```

  `htmlEscapeComponents` is `{ Html: { spec: htmlEscapeSpec, impl: htmlEscapeComponent } }`.
  `htmlEscapeComponent` (alias `htmlComponent`) is also exported for hosts that
  prefer a plain implementation function; using the full registration is
  recommended because it enables the spec's prop allowlist diagnostics.
- The `Html` spec has `children: "none"`, props `html` (string), `content`
  (string alias) and `mode` (`"html" | "webview"`, default `"html"`), and
  `restricted: true`. **`allowWebview` is intentionally not a spec prop**: when
  the spec registration is used, a model-authored `allowWebview` or `baseUrl`
  attribute is dropped with `W_UNKNOWN_PROP`. Host options are closed over in
  the implementation and are never read from model props, so even the plain
  function registration cannot self-authorize webview.
- The component never passes `renderCustom` or Markdown extensions to its
  `TextView`, so HTML strings such as `<Slider ... />` are plain markup that the
  sanitizer strips; they never mount IUI components.

## API

```tsx
import {
  htmlEscapeSpec,
  htmlEscapeComponent,
  htmlEscapeComponents,
  createHtmlComponent,
  createHtmlComponents,
  createHtmlRegistration,
  sanitizeHtmlForTextView,
  buildStrictCspDocument,
  buildWebviewProps,
  resolveHtmlMode,
  normalizeAllowedOrigins,
} from "nsh-intelligent-ui/html";
```

Host opt-in to `mode="webview"`:

```tsx
const components = createHtmlComponents({
  allowWebview: true,
  allowedWebviewOrigins: ["https://example.com", "*.trusted.example"],
  onOpenUrl: (url) => hostOpenUrl(url), // https: / mailto: only
});
// components = { Html: { spec: htmlEscapeSpec, impl: ... } }
```

`createHtmlComponent(options)` returns the `HostComponentImpl` function;
`createHtmlRegistration(options)` returns `{ spec, impl }`;
`createHtmlComponents(options)` returns the `components` map.

### Input handling

- Source is non-empty `html` falling back to `content` when `html` is empty/absent (strings or reactive getters; updates via state /
  stream re-evaluate sanitization).
- Input is capped at `MAX_HTML_CHARS = 32_768`. Larger input is cleanly
  truncated and reports `W_PROP_TYPE` (message "HTML content truncated to
  32768 characters", `attr: "html"`).
- Empty content renders a neutral placeholder (`No HTML content`), never a
  crash.

## Default mode: `html` (read-only `TextView` html mode)

Rendered as:

```tsx
<TextView class="text-foreground" html={sanitized} links="report" onLinkPress={handler} />
```

- `links="report"` means a link press is reported and never auto-opened.
- `onLinkPress` allows only `https:` and `mailto:` via `src/answer/url.ts`
  (`isAllowedLinkUrl`), ignores `#fragment` anchors, and calls the host
  `onOpenUrl` callback from `createHtmlComponent({ onOpenUrl })` when provided;
  without it, safe links are ignored. Unsafe URLs report `W_URL_BLOCKED`.
- **Sanitizer** (`sanitizeHtmlForTextView`, pure, state-machine scanner):
  - Emits only an allowlist of formatting tags: `p`, `h1`–`h6`, `strong`, `b`,
    `em`, `i`, `ul`, `ol`, `li`, `blockquote`, `code`, `pre`, `table`, `thead`,
    `tbody`, `tfoot`, `tr`, `td`, `th`, `br`, `hr`, `a`.
  - Drops the tags **and contents** of `script`, `style`, `iframe`, `frame`,
    `frameset`, `object`, `embed`, `applet`, `webview`, `svg`, `math`,
    `template`, `noscript` (unclosed `script`/`style` drops to EOF).
  - Drops the tag markup of everything else (`form`, `input`, `button`,
    `select`, `textarea`, `meta`, `link`, `base`, unknown tags), keeping inner
    text where applicable.
  - Strips `<!-- ... -->` comments (including tags inside them), declarations
    and processing instructions; handles nested obfuscation such as
    `<scr<script>ipt>` by restarting at the inner `<`.
  - Emits **no attributes except a validated `href` on `<a>`**: every `on*`
    event handler (`onclick`, `onerror`, `onload`, ...), `style=`, `src`,
    `srcset`, `srcdoc`, `formaction`, etc. is dropped.
  - `href` safety (`isSafeHtmlUrl`): decodes numeric and named HTML entities
    (`&#58;`, `&#x73;`, `&colon;`, `&#x09;`, ...) and strips ASCII/Unicode
    control/whitespace characters before the scheme check; allows only
    `https:`, `mailto:`, `#fragment`, and relative paths; blocks `javascript:`,
    `vbscript:`, `data:`, `http:`, protocol-relative `//` and backslash
    variants.
  - Stray `<` in text becomes `&lt;`.
- Red-team corpus: **32** sanitizer cases in
  `lab/html-escape.test.tsx` (script variants, unclosed/obfuscated script,
  comments, `img onerror`, `svg onload`, `style` tag/attr, `on*` handlers,
  `javascript:`/`vbscript:`/`data:`/protocol-relative hrefs with entity and
  whitespace obfuscation, `iframe`/`object`/`embed`/`form`/`input`/`button`/
  `select`/`textarea`/`meta`/`link`/`base`/`webview`, script `src`), plus
  formatting/link retention tests. All pass in L1.

## Host-gated mode: `webview`

`mode="webview"` only runs when the implementation was created with
`allowWebview: true`. Otherwise `resolveHtmlMode` downgrades the request to
`html`, records `W_URL_BLOCKED` ("WebView mode requires explicit host opt-in;
rendering sanitized HTML"), and never mounts a `WebView`.

When allowed, the component:

1. Checks `WebView.available()` (promise) on mode activation. While checking it
   shows the sanitized HTML fallback.
2. Renders `<WebView>` with the exact props from `buildWebviewProps`:
   - `html`: `buildStrictCspDocument(sanitized)` — `<!DOCTYPE html>`, UTF-8
     `<meta charset="utf-8">`, strict CSP `<meta http-equiv="Content-Security-Policy">`,
     viewport meta, sanitized fragment body.
   - CSP (`STRICT_WEBVIEW_CSP`):
     `default-src 'none'; script-src 'none'; connect-src 'none'; img-src https:; style-src 'unsafe-inline'; font-src 'none'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
   - `javaScriptEnabled: false`
   - `incognito: true`
   - `allowNavigation`: host patterns derived from `allowedWebviewOrigins`
     (origins normalized to hosts, e.g. `https://example.com` -> `example.com`,
     `*.trusted.test` kept). Default/empty is `[]`, which per
     `WebViewHostProps.allowNavigation` refuses **every** web page. It never
     widens the app's `webview.hosts` grant.
   - **No `baseUrl` key at all** (host base URLs are never passed), and no
     `src`, `allowOrigin`, `injectedJavaScript`,
     `injectedJavaScriptBeforeContentLoaded`, or `userAgent`.
   - `onError`: forwards only `ERR_ACCESS_DENIED` and
     `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` (verified against
     `WebViewHostProps.onError` docs) to the fallback handler.
3. Graceful fallback: if `WebView.available()` resolves `false`/rejects, or
   `onError` reports `ERR_ACCESS_DENIED` / `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`,
   the component sets a sticky instance-local fallback state, renders the
   sanitized `TextView` html mode plus the notice
   `WebView unavailable — showing sanitized HTML`, and reports `W_URL_BLOCKED`
   once. There is no retry loop.

### Observed behavior on the default lab manifest (no `webview` capability)

`lab/nsh.json` intentionally does **not** declare a `webview` capability. In
`lab/html-webview-optin.tsx` with
`createHtmlComponents({ allowWebview: true, allowedWebviewOrigins: [...] })`
and `mode="webview"`:

- Headless (`nsh test html-escape.test.tsx`): `WebView.available()` resolves
  false / the component falls back; the screen shows the fallback notice
  `WebView unavailable — showing sanitized HTML`, the sanitized body text
  (`WebView Body`, `Hello webview`), no script content, one `W_URL_BLOCKED`
  diagnostic, and `layoutTree` has **0** `webView` nodes.
- Web target (`nsh test html-escape.test.tsx --target web --headless`): same
  assertions pass (fallback notice, sanitized body, `W_URL_BLOCKED`); the
  `layoutTree` assertion runs only when the headless-only `layoutTree()` API is
  available on the target.

## Host capability requirements

- Default `html` mode needs **no** extra NSH capability. If the host wants link
  presses to open URLs, its `onOpenUrl` implementation (or `nsh/device`'s
  `openUrl`) needs the host's `openUrl` capability; the component itself never
  calls `openUrl`.
- `webview` mode requires `"webview"` in the host app's `nsh.json`
  `capabilities` (and hosts in `webview.hosts` if navigating). The default lab
  manifest does **not** grant `webview` and must not be given it for this
  feature's tests; a host opting in must add the capability deliberately.
- The library adds no NSH capability requirements by default.

## Platform limitations and security notes

- **Android**: `WebView` `incognito` does **not** isolate cookies/localStorage
  from the app — every web view on Android shares the app's cookies and
  storage. `incognito` only loads without the HTTP cache and saves no form
  data there. Do not treat `incognito` as a sandbox boundary on Android.
- **Windows**: WebView2 is a separate native surface that floats above NSH
  `Dialog`/`Sheet` content; overlays and modals do not occlude it reliably.
  Hosts should avoid showing dialogs over a live webview on Windows.
- **Web**: never run untrusted HTML/JS via same-origin `createPlayer` (or any
  same-origin mechanism); it would share the host page's origin and storage.
  The web target in this repo has no `webview` capability by default, so the
  component falls back to sanitized `TextView` html mode. Any future P2 web
  webview implementation must use a cross-origin sandboxed iframe, not
  same-origin `createPlayer`.
- **macOS/iOS**: `WebView.available()`/`onError` still gate rendering; the
  component falls back to sanitized HTML when unavailable.

## Verification performed

- `bash scripts/dev-check.sh` (audit-no-eval, `nsh check`, `nsh build`,
  hardened `nsh test` for lab and host-demo, `bun test server`).
- `(cd lab && nsh test html-escape.test.tsx)` — 13 tests (8 L1 pure +
  5 L2 headless UI): 13 passed, 0 failed.
- `(cd lab && nsh test html-escape.test.tsx --target web --headless)` — 13
  tests: 13 passed, 0 failed.
- No native WebView CDP/DOM inspection was claimed or performed: the tests are
  pure sanitizer/CSP-prop checks plus headless/Web-target UI assertions. The
  `webview` fallback path is verified through `WebView.available()`/`onError`
  behavior on the no-capability lab manifest; `buildWebviewProps` is verified
  by exact prop assertions in L1.
