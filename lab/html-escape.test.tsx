import { expect, open, test } from "nsh/test";
import type { App, LayoutTreeNode } from "nsh/test";
import {
  BUILTIN_COMPONENT_NAMES,
  builtinComponents,
  builtinSpecMap,
} from "nsh-intelligent-ui";
import * as rootExports from "nsh-intelligent-ui";
import {
  MAX_HTML_CHARS,
  STRICT_WEBVIEW_CSP,
  buildStrictCspDocument,
  buildWebviewProps,
  clampHtmlInput,
  createHtmlComponent,
  createHtmlComponents,
  decodeHtmlEntities,
  htmlComponent,
  htmlEscapeComponent,
  htmlEscapeComponents,
  htmlEscapeSpec,
  isSafeHtmlUrl,
  isWebviewUnavailableError,
  normalizeAllowedOrigins,
  resolveHtmlInput,
  resolveHtmlMode,
  sanitizeHtmlForTextView,
} from "nsh-intelligent-ui/html";

// ---------------------------------------------------------------------------
// L1: pure sanitizer red-team corpus
// ---------------------------------------------------------------------------

interface SanitizeCase {
  name: string;
  input: string;
  mustContain?: string[];
  mustNotContain?: string[];
}

const RED_TEAM_CASES: SanitizeCase[] = [
  {
    name: "script element and body",
    input: `<p>ok</p><script>alert(1)</script>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "alert(1)"],
  },
  {
    name: "uppercase script",
    input: `<SCRIPT>alert(1)</SCRIPT><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "SCRIPT", "alert(1)"],
  },
  {
    name: "unclosed script to EOF",
    input: `<p>before</p><script>alert(1)`,
    mustContain: ["<p>before</p>"],
    mustNotContain: ["<script", "alert(1)"],
  },
  {
    name: "obfuscated nested script tag",
    input: `<scr<script>ipt>alert(1)</script><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "ipt>", "alert(1)"],
  },
  {
    name: "comment containing script",
    input: `<!-- <script>alert(1)</script> --><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "alert(1)", "<!--"],
  },
  {
    name: "img onerror",
    input: `<img src=x onerror=alert(1)><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<img", "onerror", "alert(1)"],
  },
  {
    name: "svg onload",
    input: `<svg onload=alert(1)><circle/></svg><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<svg", "onload", "alert(1)"],
  },
  {
    name: "style tag and content",
    input: `<style>body{background:url(javascript:alert(1))}</style><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<style", "background", "javascript:"],
  },
  {
    name: "style attribute on div",
    input: `<div style="background:url(javascript:alert(1))">styled</div>`,
    mustContain: ["styled"],
    mustNotContain: ["style=", "<div", "javascript:"],
  },
  {
    name: "style attribute on allowed paragraph",
    input: `<p style="color:red">text</p>`,
    mustContain: ["<p>text</p>"],
    mustNotContain: ["style=", "color:red"],
  },
  {
    name: "event handler attributes quoted and unquoted",
    input: `<p onclick="alert(1)" onmouseover='alert(2)' onload=alert(3)>text</p>`,
    mustContain: ["<p>text</p>"],
    mustNotContain: ["onclick", "onmouseover", "onload", "alert("],
  },
  {
    name: "javascript href",
    input: `<a href="javascript:alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript:", "href="],
  },
  {
    name: "javascript href with hex entity colon",
    input: `<a href="javascript&#58;alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript", "href="],
  },
  {
    name: "javascript href with entity-encoded s",
    input: `<a href="java&#x73;cript:alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript", "href="],
  },
  {
    name: "javascript href with numeric entity j",
    input: `<a href="&#106;avascript:alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript", "href="],
  },
  {
    name: "javascript href with named colon entity",
    input: `<a href="javascript&colon;alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript", "href="],
  },
  {
    name: "javascript href with whitespace obfuscation",
    input: `<a href="  javascript:alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript:", "href="],
  },
  {
    name: "javascript href with tab entity",
    input: `<a href="jav&#x09;ascript:alert(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["javascript", "href="],
  },
  {
    name: "vbscript href",
    input: `<a href="vbscript:msgbox(1)">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["vbscript", "href="],
  },
  {
    name: "data text/html href",
    input: `<a href="data:text/html,<script>alert(1)</script>">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["data:", "href=", "<script", "alert(1)"],
  },
  {
    name: "protocol-relative href",
    input: `<a href="//evil.example/x">x</a>`,
    mustContain: ["<a>x</a>"],
    mustNotContain: ["//evil", "href="],
  },
  {
    name: "iframe element and content",
    input: `<iframe src="https://evil.example">inner</iframe><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<iframe", "inner", "evil.example"],
  },
  {
    name: "object element and content",
    input: `<object data="x"><param name="a">fallback</object><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<object", "fallback", "<param"],
  },
  {
    name: "embed element",
    input: `<embed src="x"><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<embed", "src="],
  },
  {
    name: "form controls stripped but text kept",
    input: `<form action="https://evil.example"><input name="x"><button>Submit</button></form><p>ok</p>`,
    mustContain: ["Submit", "<p>ok</p>"],
    mustNotContain: ["<form", "<input", "<button", "action=", "evil.example"],
  },
  {
    name: "select and textarea",
    input: `<select><option>One</option></select><textarea>Two</textarea><p>ok</p>`,
    mustContain: ["One", "Two", "<p>ok</p>"],
    mustNotContain: ["<select", "<option", "<textarea"],
  },
  {
    name: "meta refresh",
    input: `<meta http-equiv="refresh" content="0;url=https://evil.example"><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<meta", "refresh", "evil.example"],
  },
  {
    name: "base tag",
    input: `<base href="https://evil.example/"><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<base", "evil.example"],
  },
  {
    name: "link stylesheet tag",
    input: `<link rel="stylesheet" href="https://evil.example/x.css"><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<link", "stylesheet", "evil.example"],
  },
  {
    name: "webview tag",
    input: `<webview src="https://evil.example"></webview><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<webview", "evil.example"],
  },
  {
    name: "script src tag",
    input: `<script src="https://evil.example/x.js"></script><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "src=", "evil.example"],
  },
  {
    name: "nested script inside textarea",
    input: `<textarea><script>alert(1)</script></textarea><p>ok</p>`,
    mustContain: ["<p>ok</p>"],
    mustNotContain: ["<script", "<textarea", "alert(1)"],
  },
];

test("sanitizer red-team corpus strips dangerous markup (32 cases)", () => {
  expect(RED_TEAM_CASES.length).toBeGreaterThanOrEqual(30);
  for (const item of RED_TEAM_CASES) {
    const output = sanitizeHtmlForTextView(item.input);
    for (const needle of item.mustNotContain ?? []) {
      if (output.toLowerCase().includes(needle.toLowerCase())) {
        throw new Error(
          `sanitize case "${item.name}" leaked ${JSON.stringify(needle)} in ${JSON.stringify(output)}`,
        );
      }
    }
    for (const needle of item.mustContain ?? []) {
      expect(output).toContain(needle);
    }
  }
});

test("sanitizer keeps safe formatting and https/mailto/anchor/relative links", () => {
  const formatting = `<h1>H1</h1><h2>H2</h2><p><strong>B</strong> <b>B2</b> <em>I</em> <i>I2</i></p><ul><li>U</li></ul><ol><li>O</li></ol><blockquote>Q</blockquote><pre><code>C</code></pre><table><thead><tr><th>TH</th></tr></thead><tbody><tr><td>TD</td></tr></tbody></table><br><hr>`;
  const clean = sanitizeHtmlForTextView(formatting);
  expect(clean).toBe(formatting);

  expect(sanitizeHtmlForTextView(`<a href="https://example.com/page">ok</a>`)).toBe(
    `<a href="https://example.com/page">ok</a>`,
  );
  expect(sanitizeHtmlForTextView(`<a href="mailto:hi@example.com">mail</a>`)).toBe(
    `<a href="mailto:hi@example.com">mail</a>`,
  );
  expect(sanitizeHtmlForTextView(`<a href="#section">anchor</a>`)).toBe(
    `<a href="#section">anchor</a>`,
  );
  expect(sanitizeHtmlForTextView(`<a href="docs/page.html">rel</a>`)).toBe(
    `<a href="docs/page.html">rel</a>`,
  );
  expect(
    sanitizeHtmlForTextView(`<a href="https://example.com/?a=1&amp;b=2">amp</a>`),
  ).toBe(`<a href="https://example.com/?a=1&amp;b=2">amp</a>`);

  expect(sanitizeHtmlForTextView(42)).toBe("");
  expect(sanitizeHtmlForTextView(null)).toBe("");
  expect(sanitizeHtmlForTextView(`<p>a</p><p>b</p>`)).toBe(`<p>a</p><p>b</p>`);
  expect(sanitizeHtmlForTextView(`<p>1 < 2</p>`)).toBe(`<p>1 &lt; 2</p>`);
});

test("URL helper blocks obfuscated schemes and allows safe targets", () => {
  expect(isSafeHtmlUrl("https://example.com/x")).toBe(true);
  expect(isSafeHtmlUrl("mailto:a@b.c")).toBe(true);
  expect(isSafeHtmlUrl("#anchor")).toBe(true);
  expect(isSafeHtmlUrl("docs/page.html")).toBe(true);
  expect(isSafeHtmlUrl("javascript:alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("java&#x73;cript:alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("javascript&#58;alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("javascript&colon;alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("  javascript:alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("jav&#x09;ascript:alert(1)")).toBe(false);
  expect(isSafeHtmlUrl("vbscript:msgbox(1)")).toBe(false);
  expect(isSafeHtmlUrl("data:text/html,x")).toBe(false);
  expect(isSafeHtmlUrl("//evil.example/x")).toBe(false);
  expect(isSafeHtmlUrl("\\\\evil.example\\x")).toBe(false);
  expect(decodeHtmlEntities("javascript&#58;&#x61;lert")).toBe("javascript:alert");
  expect(decodeHtmlEntities("javascript&colon;alert")).toBe("javascript:alert");
});

test("input helpers resolve html/content and clamp at MAX_HTML_CHARS", () => {
  expect(resolveHtmlInput("<p>a</p>", "<p>b</p>")).toBe("<p>a</p>");
  expect(resolveHtmlInput("", "<p>b</p>")).toBe("<p>b</p>");
  expect(resolveHtmlInput(() => "<p>live</p>", "")).toBe("<p>live</p>");
  expect(resolveHtmlInput(undefined, () => "<p>content</p>")).toBe("<p>content</p>");
  expect(resolveHtmlInput(42, null)).toBe("");

  expect(MAX_HTML_CHARS).toBe(32768);
  expect(clampHtmlInput("short")).toEqual({ text: "short", truncated: false });
  const exact = "A".repeat(MAX_HTML_CHARS);
  expect(clampHtmlInput(exact)).toEqual({ text: exact, truncated: false });
  const over = `${"A".repeat(MAX_HTML_CHARS)}TAIL`;
  const clamped = clampHtmlInput(over);
  expect(clamped.truncated).toBe(true);
  expect(clamped.text.length).toBe(MAX_HTML_CHARS);
  expect(clamped.text.includes("TAIL")).toBe(false);
  expect(clampHtmlInput(over, 10)).toEqual({ text: "AAAAAAAAAA", truncated: true });
});

// ---------------------------------------------------------------------------
// L1: WebView CSP/props builder and host gate
// ---------------------------------------------------------------------------

test("buildWebviewProps emits exact restrictive WebView props", () => {
  const props = buildWebviewProps({
    html: `<h2>Hello</h2><p>Body</p><script>globalThis.x = 1;</script>`,
    allowedOrigins: [
      "https://example.com",
      "https://example.com/path",
      "*.trusted.test",
      "bad origin!",
      "user@evil.example",
      "http://127.0.0.1:8080",
    ],
  });
  expect(props.javaScriptEnabled).toBe(false);
  expect(props.incognito).toBe(true);
  expect("baseUrl" in props).toBe(false);
  expect(props.baseUrl).toBeUndefined();
  expect("src" in props).toBe(false);
  expect("allowOrigin" in props).toBe(false);
  expect("injectedJavaScript" in props).toBe(false);
  expect("injectedJavaScriptBeforeContentLoaded" in props).toBe(false);
  expect("userAgent" in props).toBe(false);
  expect(props.allowNavigation).toEqual([
    "example.com",
    "*.trusted.test",
    "127.0.0.1",
  ]);
  expect(props.html).toContain('<meta charset="utf-8">');
  expect(props.html).toContain("Content-Security-Policy");
  expect(props.html).toContain("default-src 'none'");
  expect(props.html).toContain("script-src 'none'");
  expect(props.html).toContain("connect-src 'none'");
  expect(props.html).toContain("object-src 'none'");
  expect(props.html).toContain("base-uri 'none'");
  expect(props.html).toContain("form-action 'none'");
  expect(props.html).toContain("frame-ancestors 'none'");
  expect(props.html).toContain("Hello");
  expect(props.html).not.toContain("<script");
  expect(props.html).not.toContain("globalThis.x");
  expect(STRICT_WEBVIEW_CSP).toContain("default-src 'none'");
  expect(STRICT_WEBVIEW_CSP).toContain("script-src 'none'");
  expect(buildStrictCspDocument("<p>x</p>")).toContain(
    `<meta http-equiv="Content-Security-Policy" content="${STRICT_WEBVIEW_CSP}">`,
  );
});

test("buildWebviewProps defaults allowNavigation to [] and filters onError codes", () => {
  const bare = buildWebviewProps({ html: "<p>x</p>" });
  expect(bare.allowNavigation).toEqual([]);
  expect("baseUrl" in bare).toBe(false);

  const calls: Array<{ message: string; code?: string }> = [];
  const withHandler = buildWebviewProps({
    html: "<p>x</p>",
    onError: (event) => {
      calls.push(event);
    },
  });
  expect(typeof withHandler.onError).toBe("function");
  withHandler.onError?.({ message: "denied", code: "ERR_ACCESS_DENIED" });
  withHandler.onError?.({
    message: "unsupported",
    code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
  });
  withHandler.onError?.({ message: "terminated", code: "ERR_NSH_WEBVIEW_TERMINATED" });
  withHandler.onError?.({ message: "other", code: "OTHER" });
  withHandler.onError?.({ message: "no code" });
  expect(calls).toHaveLength(2);
  expect(calls[0].code).toBe("ERR_ACCESS_DENIED");
  expect(calls[1].code).toBe("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM");
  expect(isWebviewUnavailableError("ERR_ACCESS_DENIED")).toBe(true);
  expect(isWebviewUnavailableError("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM")).toBe(true);
  expect(isWebviewUnavailableError("ERR_NSH_WEBVIEW_TERMINATED")).toBe(false);
  expect(isWebviewUnavailableError(undefined)).toBe(false);
});

test("host gate and origin normalization", () => {
  expect(resolveHtmlMode(undefined, false)).toEqual({
    mode: "html",
    downgraded: false,
  });
  expect(resolveHtmlMode("html", true)).toEqual({
    mode: "html",
    downgraded: false,
  });
  expect(resolveHtmlMode("webview", false)).toEqual({
    mode: "html",
    downgraded: true,
  });
  expect(resolveHtmlMode("webview", true)).toEqual({
    mode: "webview",
    downgraded: false,
  });
  expect(resolveHtmlMode("other", true)).toEqual({
    mode: "html",
    downgraded: false,
  });

  expect(normalizeAllowedOrigins(undefined)).toEqual([]);
  expect(normalizeAllowedOrigins([])).toEqual([]);
  expect(
    normalizeAllowedOrigins([
      "https://Example.com/",
      "*.example.com",
      "example.com",
      "bad value",
    ]),
  ).toEqual(["example.com", "*.example.com"]);
});

test("Html spec is host-gated, children none and has no allowWebview prop", () => {
  expect(htmlEscapeSpec.name).toBe("Html");
  expect(htmlEscapeSpec.children).toBe("none");
  expect(htmlEscapeSpec.restricted).toBe(true);
  expect(htmlEscapeSpec.props.mode?.type).toBe("enum");
  expect(htmlEscapeSpec.props.mode?.enum).toEqual(["html", "webview"]);
  expect(htmlEscapeSpec.props.mode?.default).toBe("html");
  expect(htmlEscapeSpec.props.html?.type).toBe("string");
  expect(htmlEscapeSpec.props.content?.type).toBe("string");
  expect(Object.keys(htmlEscapeSpec.props).includes("allowWebview")).toBe(false);
  expect(Object.keys(htmlEscapeSpec.props).includes("class")).toBe(false);
  expect(Object.keys(htmlEscapeSpec.props).includes("style")).toBe(false);

  expect(typeof htmlEscapeComponent).toBe("function");
  expect(htmlComponent).toBe(htmlEscapeComponent);
  expect(typeof createHtmlComponent).toBe("function");
  expect(typeof createHtmlComponents).toBe("function");
  expect(Object.keys(htmlEscapeComponents)).toEqual(["Html"]);

  // P0 default: Html is not registered or advertised to the model.
  expect(Object.keys(builtinComponents()).includes("Html")).toBe(false);
  expect(Object.keys(builtinSpecMap()).includes("Html")).toBe(false);
  expect(BUILTIN_COMPONENT_NAMES.includes("Html")).toBe(false);

  // Root re-exports match the dedicated subpath.
  expect(rootExports.htmlEscapeSpec).toEqual(htmlEscapeSpec);
  expect(rootExports.htmlEscapeComponent).toBe(htmlEscapeComponent);
  expect(typeof rootExports.createHtmlComponent).toBe("function");
  expect(typeof rootExports.sanitizeHtmlForTextView).toBe("function");
  expect(typeof rootExports.buildWebviewProps).toBe("function");
});

// ---------------------------------------------------------------------------
// L2: headless UI behavior
// ---------------------------------------------------------------------------

async function waitTextContains(app: App, needle: string): Promise<void> {
  await app.waitUntil(() => app.texts().some((text) => text.includes(needle)));
}

function countLayoutType(nodes: readonly LayoutTreeNode[], type: string): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === type) count += 1;
    count += countLayoutType(node.children, type);
  }
  return count;
}

function layoutTypeCount(app: App, type: string): number | undefined {
  try {
    return countLayoutType(app.layoutTree(), type);
  } catch {
    // layoutTree is headless-only; real targets still assert on texts/diags.
    return undefined;
  }
}

test("Html default opt-in renders sanitized TextView html mode without executing scripts", async () => {
  const app = await open("./html-basic.tsx", { width: 800, height: 1600 });
  await waitTextContains(app, "Title");
  await waitTextContains(app, "Hello");
  await waitTextContains(app, "world");
  await waitTextContains(app, "Alias");
  await waitTextContains(app, "content");
  await waitTextContains(app, "Safe HTML");
  await waitTextContains(app, "No HTML content");
  await waitTextContains(app, "pwned: undefined");

  const joined = app.texts().join("\n");
  expect(joined).not.toContain("globalThis.__pwned");
  expect(joined).not.toContain("__pwned = 1");
  expect(joined).not.toContain("EvilSlider");

  // Raw HTML custom tag must not mount an interactive IUI component.
  expect(app.count("role:slider")).toBe(0);
  expect(app.shows("label:EvilSlider")).toBe(false);
  expect(app.shows("role:slider[EvilSlider]")).toBe(false);

  await app.press("label:RefreshPwned");
  await waitTextContains(app, "pwned: undefined");
});

test("model webview request without host opt-in stays html and reports diagnostics", async () => {
  const app = await open("./html-gating.tsx", { width: 800, height: 1000 });
  await waitTextContains(app, "Gated webview request");
  await app.waitUntil(() => {
    const joined = app.texts().join("\n");
    return joined.includes("W_UNKNOWN_PROP") && joined.includes("W_URL_BLOCKED");
  });
  expect(app.texts().join("\n")).toContain("W_UNKNOWN_PROP");
  expect(app.texts().join("\n")).toContain("W_URL_BLOCKED");
  const webviews = layoutTypeCount(app, "webView");
  if (webviews !== undefined) expect(webviews).toBe(0);
});

test("Html reacts to source/state updates, truncates oversized input and handles empty", async () => {
  const app = await open("./html-reactive.tsx", { width: 800, height: 1200 });
  await waitTextContains(app, "First version");

  await app.press("label:UpdateHtml");
  await waitTextContains(app, "Second version");
  await app.waitUntil(
    () => !app.texts().some((text) => text.includes("First version")),
  );
  const afterUpdate = app.texts().join("\n");
  expect(afterUpdate).not.toContain("globalThis.__pwned2");
  expect(afterUpdate).not.toContain("__pwned2");

  await app.press("label:OversizeHtml");
  await app.waitUntil(() => app.texts().join("\n").includes("W_PROP_TYPE"));
  await waitTextContains(app, "AAAA");
  const afterOversize = app.texts().join("\n");
  expect(afterOversize).not.toContain("TAIL_MARKER");

  await app.press("label:EmptyHtml");
  await waitTextContains(app, "No HTML content");
});

test("Html link presses only call host onOpenUrl for https/mailto", async () => {
  const app = await open("./html-links.tsx", { width: 800, height: 1000 });
  await waitTextContains(app, "GoodLink");
  await app.press("text:GoodLink");
  await waitTextContains(app, "https://example.com/page");
  await app.press("text:MailLink");
  await waitTextContains(app, "https://example.com/page mailto:hi@example.com");
  const joined = app.texts().join("\n");
  expect(joined).not.toContain("javascript:");
  expect(joined).toContain("BadLink");
});

test("host-opted webview degrades gracefully without webview capability", async () => {
  const app = await open("./html-webview-optin.tsx", { width: 800, height: 1200 });
  // Lab manifest has no `webview` capability, so headless availability is
  // false and/or onError reports ERR_ACCESS_DENIED: the component must fall
  // back to sanitized HTML with a notice, not crash or retry.
  await app.waitUntil(() => {
    const joined = app.texts().join("\n");
    return (
      joined.includes("WebView unavailable") ||
      joined.includes("WebView Body") ||
      joined.includes("W_URL_BLOCKED")
    );
  });
  const joined = app.texts().join("\n");
  expect(joined).toContain("WebView Body");
  expect(joined).toContain("Hello webview");
  expect(joined).toContain("WebView unavailable");
  expect(joined).not.toContain("globalThis.__wvpwned");
  expect(joined).toContain("W_URL_BLOCKED");
  const webviews = layoutTypeCount(app, "webView");
  if (webviews !== undefined) expect(webviews).toBe(0);
});
