/**
 * Pure TS static HTML generator for the nsh-intelligent-ui showcase docs shell.
 *
 * No npm dependencies. Output is Fumadocs/shadcn-nsh-shaped static HTML pages
 * plus a persistent `<iframe>` player panel whose state is preserved across
 * client-side navigation by `assets/shell.js`.
 */

import fs from "node:fs";
import path from "node:path";
import { ANSWER_THEME_COLOR_TOKENS } from "../../src/theme/index";
import {
  DEFAULT_MAX_CANVAS_OPS,
  DEFAULT_MAX_LOGIC_BLOCK_BYTES,
  DEFAULT_MAX_LOGIC_CALL_DEPTH,
  DEFAULT_MAX_LOGIC_FUNCS,
  DEFAULT_MAX_LOGIC_FUNC_NODES,
  DEFAULT_MAX_LOGIC_STEPS,
} from "../../src/logic/budget";
import {
  apiTableForSpec,
  type ApiPropRow,
  GITHUB_URL,
  GROUPS,
  INSTALL_COMMAND,
  INTELLIGENT_ANSWER_PROPS,
  PAGE_MAP,
  PAGES,
  type PageDef,
  SCENARIO_SHORT_PROMPTS,
  SITE_NAME,
  SITE_VERSION,
} from "../shared/catalog";
import { PALETTES } from "../shared/palettes";
import { REPLAY_TRACES } from "../shared/replay-traces";
import { SCENARIO_TRACE_FILES } from "./generate-replay-traces";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function jsonScriptData(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

const KEYWORDS = new Set([
  "import", "from", "const", "let", "var", "function", "return", "if", "else",
  "for", "while", "true", "false", "null", "undefined", "export", "async",
  "await", "new", "type", "interface", "default", "as", "of", "in",
]);

/** Small deterministic tokenizer producing HTML-escaped syntax spans. */
export function highlightCode(source: string): string {
  let out = "";
  let plain = "";
  let i = 0;
  const flushPlain = () => {
    if (plain.length > 0) {
      out += escapeHtml(plain);
      plain = "";
    }
  };
  const emit = (cls: string, text: string) => {
    flushPlain();
    out += `<span class="${cls}">${escapeHtml(text)}</span>`;
  };

  while (i < source.length) {
    const ch = source[i];
    // Strings
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === "\\") { j += 2; continue; }
        if (source[j] === ch) { j += 1; break; }
        j += 1;
      }
      emit("tok-string", source.slice(i, j));
      i = j;
      continue;
    }
    // Line comments when first non-space content on the line
    if (ch === "/" && source[i + 1] === "/" && (i === 0 || source[i - 1] === "\n" || source.slice(source.lastIndexOf("\n", i) + 1, i).trim() === "")) {
      let j = source.indexOf("\n", i);
      if (j < 0) j = source.length;
      emit("tok-comment", source.slice(i, j));
      i = j;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      let j = source.indexOf("*/", i + 2);
      j = j < 0 ? source.length : j + 2;
      emit("tok-comment", source.slice(i, j));
      i = j;
      continue;
    }
    // JSX / IUI tag open
    if (ch === "<" && /^<\/?[A-Za-z]/.test(source.slice(i, i + 4))) {
      const m = /^<(\/?)([A-Za-z][A-Za-z0-9._-]*)/.exec(source.slice(i, i + 120));
      if (m) {
        emit("tok-punct", m[1] ? "</" : "<");
        emit("tok-tag", m[2]);
        i += m[0].length;
        continue;
      }
    }
    if (ch === ">" || (ch === "/" && source[i + 1] === ">")) {
      emit("tok-punct", ch === ">" ? ">" : "/>");
      i += ch === ">" ? 1 : 2;
      continue;
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]))) {
      const m = /^[0-9]+(?:\.[0-9]+)?/.exec(source.slice(i, i + 32));
      if (m) {
        emit("tok-number", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(source.slice(i, i + 96));
      if (m) {
        const word = m[0];
        let k = i + word.length;
        while (k < source.length && source[k] === " ") k += 1;
        if (KEYWORDS.has(word)) emit("tok-keyword", word);
        else if (source[k] === "=" && source[k + 1] !== ">") emit("tok-attr", word);
        else plain += word;
        i += word.length;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flushPlain();
  return out;
}

export function pageHref(slug: string): string {
  if (slug === "overview") return "/";
  if (slug === "themes") return "/themes/";
  if (slug === "docs") return "/docs/";
  return `/components/${slug}/`;
}

export function pageByAnySlug(slug: string): PageDef | undefined {
  return PAGE_MAP.get(slug);
}

function pageForSpecial(kind: "overview" | "themes"): PageDef {
  if (kind === "overview") {
    return {
      slug: "overview",
      demoId: "overview",
      group: "overview",
      kindLabel: "Overview",
      title: SITE_NAME,
      description:
        "Generative UI for Native Shell — stream model-authored Markdown into native macOS and Web views with bounded interpreters, prop allowlists and zero eval.",
      notes: [],
      usageCode: "",
      composition: "",
      examples: [],
      related: [],
      installCode: INSTALL_COMMAND,
    };
  }
  return {
    slug: "themes",
    demoId: "themes",
    group: "themes",
    kindLabel: "Themes",
    title: "Themes",
    description:
      "Built-in components consume a semantic token contract and can be restyled or overridden per component through an AnswerThemeAdapter.",
    notes: [],
    usageCode: "",
    composition: "",
    examples: [],
    related: [],
    installCode: 'import { defineAnswerTheme, resolveAnswerTheme } from "nsh-intelligent-ui/theme"',
  };
}

export const DEMO_SOURCE_BY_SLUG: Record<string, string> = Object.fromEntries([
  ["overview", `<IntelligentAnswer\n  source={tourSource}\n  tools={{ "weather.forecast": weatherTool }}\n/>`],
  ["themes", `<IntelligentAnswer source={themePreview} themeAdapter={adapter} />\n// Switch Palette and Light/Dark in the toolbar to see setTheme / setColorScheme live.`],
]);

function heroSourceCode(page: PageDef): string {
  if (page.slug === "overview" || page.slug === "themes") return DEMO_SOURCE_BY_SLUG[page.slug];
  // Show a readable representative IUI snippet in Source tab with host wrapper.
  const sample = page.examples[0]?.code ?? "";
  return `// Rendered by <IntelligentAnswer> in this page's player\n<IntelligentAnswer\n  source={\`${sample.replace(/`/g, "\\`")}\`}\n  tools={hostTools}\n/>`;
}

function codeBlockHtml(code: string, id: string): string {
  const html = highlightCode(code);
  return `<div class="codebox"><pre id="${id}-pre"><code class="mono" id="${id}">${html}</code></pre><button type="button" class="copy-floating" data-copy data-copy-from="#${id}" aria-label="Copy code">Copy</button></div>`;
}

function commandBlockHtml(code: string): string {
  return `<div class="command-block"><code id="cmd-code" class="mono">${escapeHtml(code)}</code><button type="button" class="copy-btn" data-copy data-copy-from="#cmd-code">Copy</button></div>`;
}

function sidebarHtml(activeSlug: string): string {
  const groups = GROUPS.map((g) => {
    const items = PAGES.filter((p) => p.group === g.id);
    if (items.length === 0) return "";
    const links = items
      .map(
        (p) =>
          `<a class="sidebar-link${p.slug === activeSlug ? " active" : ""}" href="${pageHref(p.slug)}" data-spa="true" data-page-slug="${p.slug}">${escapeHtml(p.title)}</a>`,
      )
      .join("");
    return `<div class="sidebar-group"><div class="sidebar-group-label">${escapeHtml(g.label)}</div>${links}</div>`;
  }).join("");
  const pinned = `<div class="sidebar-group"><div class="sidebar-group-label">PLAYGROUND</div><a class="sidebar-link${activeSlug === "chat" ? " active" : ""}" href="/chat/" data-spa="true" data-page-slug="chat">Chat Playground</a><a class="sidebar-link${activeSlug === "overview" ? " active" : ""}" href="/" data-spa="true" data-page-slug="overview">Overview</a></div>`;
  return `<aside class="sidebar"><nav class="sidebar-sticky" aria-label="Component navigation">${pinned}${groups}</nav></aside>`;
}

function mobileSelectHtml(activeHref: string): string {
  const groups = GROUPS.map((g) => {
    const opts = PAGES.filter((p) => p.group === g.id)
      .map((p) => {
        const href = pageHref(p.slug);
        return `<option value="${href}"${href === activeHref ? " selected" : ""}>${escapeHtml(p.title)}</option>`;
      })
      .join("");
    return `<optgroup label="${escapeHtml(g.label)}">${opts}</optgroup>`;
  }).join("");
  return `<select class="mobile-page-select" aria-label="Choose component"><option value="/chat/" ${activeHref === "/chat/" ? "selected" : ""}>Chat Playground</option><option value="/" ${activeHref === "/" ? "selected" : ""}>Overview</option><option value="/themes/" ${activeHref === "/themes/" ? "selected" : ""}>Themes</option>${groups}<optgroup label="DOCS"><option value="/docs/" ${activeHref === "/docs/" ? "selected" : ""}>Documentation</option></optgroup></select>`;
}

function headerHtml(): string {
  return `<header class="site-header"><div class="site-header-inner">
  <a class="brand" href="/" data-spa="true" aria-label="${SITE_NAME} home">
    <span class="brand-mark" aria-hidden="true"><span></span><span></span><span></span><span class="brand-mark-accent"></span></span>
    <span class="brand-name">nsh-<span>intelligent-ui</span></span>
    <span class="version-badge">v${SITE_VERSION}</span>
  </a>
  <nav class="top-nav" aria-label="Site navigation">
    <a href="/components/" data-top-nav="components">Components</a>
    <a href="/chat/" data-top-nav="chat">Chat</a>
    <a href="/themes/" data-top-nav="themes">Themes</a>
    <a class="nav-hide-mobile" href="/components/weather-compare/" data-top-nav="showcase">Showcase</a>
    <a class="nav-hide-mobile" href="/docs/" data-top-nav="docs">Docs</a>
    <a class="nav-hide-mobile" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
  </nav>
  <div class="header-actions">
    <button type="button" class="search-trigger" data-open-search aria-label="Search documentation">
      <svg class="search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>
      <span class="search-label">Search</span><kbd>⌘K</kbd>
    </button>
    <button type="button" class="icon-btn" data-action="toggle-appearance" aria-label="Toggle light and dark theme">
      <svg class="moon-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
      <svg class="sun-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
    </button>
  </div>
</div></header>`;
}

// Top theme icon button uses data-theme-choice? Make dedicated toggle handled via wrapper:
// Replace data-theme-choice on icon with data-action attribute handled below in shell.js.

function playerPanelHtml(
  page: PageDef,
  sourceHtml: string,
  chatOpts?: { chatDefault?: boolean; chatOnly?: boolean },
): string {
  const chatDefault = chatOpts?.chatDefault === true && chatOpts?.chatOnly !== true;
  const chatOnly = chatOpts?.chatOnly === true;
  const options = [
    `<option value="-1">Main demo</option>`,
    ...page.examples.map((ex, i) => {
      const label = ex.title.length > 42 ? ex.title.slice(0, 39) + "…" : ex.title;
      return `<option value="${i}">Example ${i + 1}: ${escapeHtml(label)}</option>`;
    }),
  ].join("");
  const paletteOptions = PALETTES.map(
    (p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`,
  ).join("");
  const initialSrc = `/player/?demo=${encodeURIComponent(page.demoId)}&idiom=phone&theme=light&palette=${PALETTES[0].id}${chatDefault || chatOnly ? "&chat=1" : ""}`;
  return `<div id="player-panel" class="player-panel">
  <div class="player-toolbar">
    <div class="seg" role="tablist" aria-label="View">
      <button type="button" class="active" role="tab" aria-selected="true" data-view-choice="preview">Preview</button>
      <button type="button" role="tab" aria-selected="false" data-view-choice="source">Source</button>
    </div>
    <div class="seg" role="radiogroup" aria-label="Layout">
      <button type="button" class="active" aria-selected="true" data-layout="phone">Phone</button>
      <button type="button" aria-selected="false" data-layout="desktop">Desktop</button>
    </div>
    <div class="seg" role="radiogroup" aria-label="Theme">
      <button type="button" class="active" aria-selected="true" data-theme-choice="light">Light</button>
      <button type="button" aria-selected="false" data-theme-choice="dark">Dark</button>
    </div>
    <div class="seg" id="chat-view-seg"${chatOnly ? " hidden" : ""}><button type="button" class="${chatDefault ? "active" : ""}" data-chat-toggle aria-pressed="${chatDefault ? "true" : "false"}" title="Show this demo inside a chat conversation">Chat view</button></div>
    <select class="toolbar-select" data-player-palette aria-label="Palette">${paletteOptions}</select>
    <select class="toolbar-select" data-content-select aria-label="Demo or example"${chatOnly ? " hidden" : ""}>${options}</select>
    <a id="open-alone-link" class="open-alone" href="${initialSrc}" target="_blank" rel="noopener noreferrer">Open alone <span aria-hidden="true">↗</span></a>
  </div>
  <div class="player-box">
    <div id="player-preview-panel" role="tabpanel" class="preview-surface">
      <iframe id="demo-iframe" class="demo-iframe" data-initial-src="${initialSrc}" title="Live demo: ${escapeHtml(page.demoId)}" loading="eager" allow="clipboard-write" height="640" width="390"></iframe>
    </div>
    <div id="player-source-panel" role="tabpanel" class="source-panel" hidden>
      <div class="codebox"><pre class="source-pre"><code id="player-source-code" class="mono">${sourceHtml}</code></pre><button type="button" class="copy-floating" data-copy data-copy-from="#player-source-code" aria-label="Copy source">Copy</button></div>
    </div>
  </div>
</div>`;
}

function propRowsTable(rows: ApiPropRow[]): string {
  const body = rows
    .map((r) => {
      const req = r.required ? `<span class="req-pill">required</span>` : "";
      const enums = r.enumValues
        ? `<span class="enum-list">${r.enumValues.map((e) => `"${escapeHtml(e)}"`).join(" | ")}</span>`
        : "";
      return `<tr><td><span class="prop-name">${escapeHtml(r.name)}</span>${req}</td><td><span class="type-pill">${escapeHtml(r.type)}</span>${enums}</td><td class="mono">${escapeHtml(r.default)}</td><td>${escapeHtml(r.description)}</td></tr>`;
    })
    .join("");
  return `<div class="table-wrap"><table class="api-table"><thead><tr><th>Prop</th><th>Type</th><th>Default</th><th>Description</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function apiSectionHtml(page: PageDef): string {
  const notes = page.notes.length
    ? `<h3>Notes</h3>${page.notes.map((n) => `<p>${formatInline(n)}</p>`).join("")}`
    : "";
  const composition = page.composition
    ? `<h3>Composition</h3>${page.compositionNote ? `<p>${formatInline(page.compositionNote)}</p>` : ""}<pre class="composition-pre">${escapeHtml(page.composition)}</pre>`
    : "";

  let tables = "";
  if (page.specName) {
    const table = apiTableForSpec(page.specName);
    if (table) {
      const chips = [
        `<span class="badge">position: ${escapeHtml(table.position ?? "block")}</span>`,
        `<span class="badge">children: ${escapeHtml(table.children ?? "blocks")}</span>`,
        table.source ? `<span class="badge">source: supported</span>` : "",
      ].join(" ");
      tables += `<h3>${escapeHtml(table.name)} props</h3><div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">${chips}</div>${propRowsTable(table.props)}`;
      if (table.events.length > 0) {
        const evRows = table.events
          .map(
            (ev) =>
              `<tr><td class="mono">${escapeHtml(ev.name)}</td><td class="mono">${escapeHtml(ev.args.join(", "))}</td><td>IU-Action handler</td></tr>`,
          )
          .join("");
        tables += `<h3>${escapeHtml(table.name)} events</h3><div class="table-wrap"><table class="api-table"><thead><tr><th>Event</th><th>Args</th><th>Type</th></tr></thead><tbody>${evRows}</tbody></table></div>`;
      }
    }
  }
  if (page.slug === "intelligent-answer" || page.slug === "streaming" || page.slug === "sources" || page.slug === "custom-components" || page.slug === "guardrails") {
    tables += `<h3>&lt;IntelligentAnswer&gt; props</h3>${propRowsTable(INTELLIGENT_ANSWER_PROPS)}`;
  }

  let recordedPrompt = "";
  const trace = REPLAY_TRACES[page.slug];
  if (trace) {
    const traceFile = SCENARIO_TRACE_FILES.find(([key]) => key === page.slug)?.[1] ?? "";
    recordedPrompt = `<h3>Recorded trace</h3><p>Model <code>${escapeHtml(trace.model)}</code> · <a href="${GITHUB_URL}/blob/main/tests/traces/${escapeHtml(traceFile)}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline;color:var(--fg)">View source trace on GitHub ↗</a></p><details class="recorded-prompt"><summary>Show original recorded prompt</summary><pre class="composition-pre recorded-prompt">${escapeHtml(trace.prompt)}</pre></details>`;
  }

  return `<details class="api-details"><summary><span>API reference</span><span class="chev" aria-hidden="true">▾</span></summary><div class="api-body">${notes}${composition}${tables}${recordedPrompt}</div></details>`;
}

function formatInline(text: string): string {
  // Escape first, then convert `code` spans and **bold** spans safely.
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function examplesSectionHtml(page: PageDef): string {
  const cards = page.examples
    .map((ex, i) => {
      const cb = codeBlockHtml(ex.code, `ex-code-${i}`);
      return `<article class="example-card"><h3>${escapeHtml(ex.title)}</h3>${ex.description ? `<p class="example-desc">${formatInline(ex.description)}</p>` : ""}${cb}<div class="example-actions"><button type="button" class="run-in-player" data-run-example="${i}">Run in live player ↑</button><span style="font-size:12px;color:var(--muted-fg)">${page.demoId === page.slug ? "Loads this exact snippet into the player without reloading" : "Preview snippet live"}</span></div></article>`;
    })
    .join("");
  return `<section id="examples" class="doc-section"><h2>Examples</h2>${cards}</section>`;
}

function relatedAndPagerHtml(page: PageDef): string {
  const relatedCards = page.related
    .map((slug) => {
      const target = PAGE_MAP.get(slug);
      if (target) {
        return `<a class="related-card" href="${pageHref(target.slug)}" data-spa="true"><div class="rc-title"><span>${escapeHtml(target.title)}</span><span>→</span></div><div class="rc-desc">${escapeHtml(target.description)}</div></a>`;
      }
      if (slug === "themes") {
        return `<a class="related-card" href="/themes/" data-spa="true"><div class="rc-title"><span>Themes</span><span>→</span></div><div class="rc-desc">Semantic token contract and AnswerThemeAdapter.</div></a>`;
      }
      return "";
    })
    .join("");

  const idx = PAGES.findIndex((p) => p.slug === page.slug);
  const prev = idx > 0 ? PAGES[idx - 1] : undefined;
  const next = idx >= 0 && idx < PAGES.length - 1 ? PAGES[idx + 1] : undefined;
  const prevHtml = prev
    ? `<a class="pager-card" href="${pageHref(prev.slug)}" data-spa="true"><div class="pager-kicker">← Previous</div><div class="pager-title">${escapeHtml(prev.title)}</div></a>`
    : `<div></div>`;
  const nextHtml = next
    ? `<a class="pager-card next" href="${pageHref(next.slug)}" data-spa="true"><div class="pager-kicker">Next →</div><div class="pager-title">${escapeHtml(next.title)}</div></a>`
    : `<div></div>`;

  return `<div class="page-footer">
  <a class="edit-link" href="${GITHUB_URL}/edit/main/website/shared/catalog.ts" target="_blank" rel="noopener noreferrer">Edit this page on GitHub ↗</a>
  ${relatedCards ? `<section><h2 style="font-size:18px;margin:0 0 12px">Related</h2><div class="related-grid">${relatedCards}</div></section>` : ""}
  <div class="pager-grid">${prevHtml}${nextHtml}</div>
</div>`;
}

function componentHeaderHtml(page: PageDef): string {
  const group = GROUPS.find((g) => g.id === page.group);
  const groupTitle = group ? group.kindLabel : page.kindLabel;
  const links = [
    `<span class="badge">${escapeHtml(page.kindLabel)}</span>`,
    `<a class="badge" href="/docs/" target="_blank" rel="noopener noreferrer">iui/1 ↗</a>`,
    `<a class="badge" href="https://nsh.dev" target="_blank" rel="noopener noreferrer">NSH ↗</a>`,
  ];
  if (page.sourcePath) {
    links.push(
      `<a class="badge" href="${GITHUB_URL}/blob/main/${page.sourcePath}" target="_blank" rel="noopener noreferrer">Source ↗</a>`,
    );
  }
  const crumb = `<nav class="breadcrumb" aria-label="Breadcrumb"><a href="/components/" data-spa="true">Components</a><span>›</span><span>${escapeHtml(group ? group.kindLabel : groupTitle)}</span><span>›</span><span class="current">${escapeHtml(page.title)}</span></nav>`;
  return `${crumb}
<header>
  <div class="title-row"><h1 class="page-title">${escapeHtml(page.title)}</h1>${links.join("")}</div>
  <p class="page-desc">${escapeHtml(page.description)}</p>
  ${commandBlockHtml(page.installCode ?? INSTALL_COMMAND)}
</header>`;
}

function shellDocument(opts: {
  title: string;
  description: string;
  canonicalPath: string;
  activeSlug: string;
  pageHeaderHtml: string;
  bodyHtml: string;
  playerPage?: PageDef;
  sourceHtml?: string;
  chatDefault?: boolean;
  pageData: Record<string, unknown>;
}): string {
  const searchIndex = [
    ...PAGES.map((p) => ({
      title: p.title,
      group: GROUPS.find((g) => g.id === p.group)?.kindLabel ?? "Component",
      description: p.description,
      href: pageHref(p.slug),
      keywords: p.group,
    })),
    { title: "Themes", group: "Docs", description: "Palettes, semantic tokens and theme adapters", href: "/themes/", keywords: "palette color theme" },
    { title: "Documentation", group: "Docs", description: "Architecture, iui/1 frames, quick start and security budgets", href: "/docs/", keywords: "spec protocol frames budgets install" },
  ];

  const withPlayer = opts.playerPage !== undefined;
  const sourceHtml = opts.sourceHtml ?? "";
  const pageData = {
    ...opts.pageData,
    sourceHtml,
  };

  const playerMarkup = withPlayer && opts.playerPage
    ? playerPanelHtml(opts.playerPage, sourceHtml, {
        chatDefault: opts.chatDefault ?? opts.playerPage.group === "scenarios",
        chatOnly: opts.pageData.chatOnly === true,
      })
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<meta name="description" content="${escapeHtml(opts.description)}">
<link rel="canonical" href="${escapeHtml(opts.canonicalPath)}">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="9" height="9" rx="2" fill="%2318181b"/><rect x="13" y="2" width="9" height="9" rx="2" fill="%232f7d32"/><rect x="2" y="13" width="9" height="9" rx="2" fill="%2318181b"/><rect x="13" y="13" width="9" height="9" rx="2" fill="%2318181b"/></svg>')}">
<link rel="stylesheet" href="/assets/shell.css">
<script>document.documentElement.classList.toggle("dark",(function(){try{var s=localStorage.getItem("iui-site-theme");if(s)return s==="dark";}catch(e){}return false;})());</script>
<script src="/assets/shell.js" defer></script>
</head>
<body>
${headerHtml()}
<div class="page-shell">
  ${sidebarHtml(opts.activeSlug)}
  <main class="main-col">
    ${mobileSelectHtml(opts.canonicalPath)}
    <div id="page-header">${opts.pageHeaderHtml}</div>
    ${playerMarkup}
    <div id="page-body">${opts.bodyHtml}</div>
  </main>
</div>
<dialog class="search-dialog" id="search-dialog" aria-label="Search documentation">
  <div class="search-input-row">
    <input id="search-input" class="search-input" type="search" placeholder="Search components, scenarios and docs…" autocomplete="off" aria-label="Search query">
    <button type="button" class="copy-btn" data-close-search>Esc</button>
  </div>
  <ul id="search-results" class="search-results"></ul>
  <div class="search-footer"><span>↑↓ to navigate · Enter to select</span><span>nsh-intelligent-ui</span></div>
</dialog>
<script type="application/json" id="iui-page-data">${jsonScriptData(pageData)}</script>
<script type="application/json" id="search-index">${jsonScriptData(searchIndex)}</script>
</body>
</html>
`;
}

function renderComponentPage(page: PageDef): string {
  const sourceHtml = highlightCode(heroSourceCode(page));
  const body = `${examplesSectionHtml(page)}${apiSectionHtml(page)}${relatedAndPagerHtml(page)}`;
  const activeHref = pageHref(page.slug);
  return shellDocument({
    title: `${page.title} — ${SITE_NAME}`,
    description: page.description,
    canonicalPath: activeHref,
    activeSlug: page.slug,
    pageHeaderHtml: componentHeaderHtml(page),
    bodyHtml: body,
    playerPage: page,
    sourceHtml,
    chatDefault: page.group === "scenarios",
    pageData: {
      slug: page.slug,
      demoId: page.demoId,
      chatDefault: page.group === "scenarios",
      chatOnly: false,
      examples: page.examples.map((e) => ({ title: e.title, html: highlightCode(e.code) })),
    },
  });
}

function renderOverviewPage(): string {
  const page = pageForSpecial("overview");
  const sourceHtml = highlightCode(DEMO_SOURCE_BY_SLUG.overview);
  const header = `<div class="landing-hero"><div class="title-row"><h1 class="page-title">${SITE_NAME}</h1><span class="badge">v${SITE_VERSION}</span><span class="badge">iui/1</span><span class="badge">Pure TSX nshm</span><a class="badge" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer">GitHub ↗</a></div>
  <p class="page-desc">${escapeHtml(page.description)}</p>
  ${commandBlockHtml(INSTALL_COMMAND)}</div>`;
  const groupCards = GROUPS.map((g) => {
    const items = PAGES.filter((p) => p.group === g.id);
    const links = items.slice(0, 6).map((p) => `<a href="${pageHref(p.slug)}" data-spa="true" style="font-size:13px;color:var(--muted-fg)">${escapeHtml(p.title)}</a>`).join(" · ");
    const first = items[0] ? pageHref(items[0].slug) : "/";
    return `<div class="feature-card"><h3><a href="${first}" data-spa="true">${escapeHtml(g.title)}</a></h3><p style="margin-bottom:10px">${escapeHtml(g.description)}</p><div style="display:flex;flex-wrap:wrap;gap:6px 10px">${links}</div></div>`;
  }).join("");
  const body = `<section class="feature-grid">
    <div class="feature-card"><h3>Stream &amp; interact</h3><p>IUI Markdown compiles incrementally while tokens arrive. Buttons, sliders and switches drive real NSH state with transactional updates.</p></div>
    <div class="feature-card"><h3>Bounded &amp; sandboxed</h3><p>No eval, no dynamic code, prop allowlists, token-only styling and hard step/canvas budgets. Failures degrade per node instead of blank-screening.</p></div>
    <div class="feature-card"><h3>Themeable nshm</h3><p>Pure TypeScript nshm package with zero npm or Rust dependencies. Semantic tokens adapt to macOS AppKit and Web runtimes.</p></div>
  </section>
  <section class="doc-section"><h2>Explore the library</h2><div class="feature-grid">${groupCards}</div></section>
  <section class="doc-section"><h2>Host quick start</h2><p class="page-desc" style="margin-bottom:12px">Add the nshm dependency to your app with <code>nsh add</code>, then mount <code>&lt;IntelligentAnswer&gt;</code> with your host tools.</p>${codeBlockHtml(`import { mount, View } from "nsh";\nimport { IntelligentAnswer } from "nsh-intelligent-ui";\n\nfunction App() {\n  return (\n    <View class="flex-1 bg-background">\n      <IntelligentAnswer source={modelAnswer} tools={tools} />\n    </View>\n  );\n}\n\nmount(App);`, "overview-quickstart")}</section>`;
  return shellDocument({
    title: `${SITE_NAME} — Generative UI for Native Shell`,
    description: page.description,
    canonicalPath: "/",
    activeSlug: "overview",
    pageHeaderHtml: header,
    bodyHtml: body,
    playerPage: page,
    sourceHtml,
    pageData: { slug: "overview", demoId: "overview", examples: [] },
  });
}

function renderComponentsIndexPage(): string {
  const groupsHtml = GROUPS.map((g) => {
    const cards = PAGES.filter((p) => p.group === g.id)
      .map(
        (p) =>
          `<a class="related-card" href="${pageHref(p.slug)}" data-spa="true"><div class="rc-title"><span>${escapeHtml(p.title)}</span><span>→</span></div><div class="rc-desc">${escapeHtml(p.description)}</div></a>`,
      )
      .join("");
    return `<section class="doc-section"><h2>${escapeHtml(g.title)}</h2><p class="page-desc" style="margin-bottom:14px">${escapeHtml(g.description)}</p><div class="related-grid">${cards}</div></section>`;
  }).join("");
  const header = `<nav class="breadcrumb"><span class="current">Components</span></nav><header><div class="title-row"><h1 class="page-title">Components</h1><span class="badge">${PAGES.length} pages</span><span class="badge">16 built-ins</span></div><p class="page-desc">Pick any built-in component, runtime feature or real model scenario to try it live in the NSH Web player.</p>${commandBlockHtml(INSTALL_COMMAND)}</header>`;
  const synthetic = { ...pageForSpecial("overview"), slug: "components", demoId: "overview", title: "Components" };
  return shellDocument({
    title: `Components — ${SITE_NAME}`,
    description: "Browse all nsh-intelligent-ui built-in components, runtime capabilities and real scenarios.",
    canonicalPath: "/components/",
    activeSlug: "",
    pageHeaderHtml: header,
    bodyHtml: groupsHtml,
    playerPage: synthetic,
    sourceHtml: highlightCode(DEMO_SOURCE_BY_SLUG.overview),
    pageData: { slug: "", demoId: "overview", examples: [] },
  });
}

function renderThemesPage(): string {
  const page = pageForSpecial("themes");
  const sourceHtml = highlightCode(DEMO_SOURCE_BY_SLUG.themes);
  const swatches = PALETTES.map((p) => {
    const vars = p.theme.cssVars.light;
    const dots = ["background", "primary", "chart-1", "chart-2", "chart-3", "accent"]
      .map((k) => `<span class="swatch-dot" style="background:${escapeHtml(vars[k])}"></span>`)
      .join("");
    return `<button type="button" class="swatch-card" data-palette-swatch="${p.id}"><div class="swatch-dots">${dots}</div><div style="font-weight:600">${escapeHtml(p.label)}</div><div style="font-size:12px;color:var(--muted-fg)">${p.id}</div></button>`;
  }).join("");
  const tokenRows = ANSWER_THEME_COLOR_TOKENS.map(
    (t) => `<tr><td class="mono">${escapeHtml(t)}</td><td class="mono">--${escapeHtml(t)}</td><td>Color token from host theme</td></tr>`,
  ).join("") + `<tr><td class="mono">radius</td><td class="mono">--radius</td><td>Shared corner radius length</td></tr>`;
  const body = `<section class="doc-section"><h2>Live palettes</h2><p class="page-desc" style="margin-bottom:14px">Click a palette to apply it immediately to the running NSH player via <code>setTheme()</code> — no iframe reload.</p><div class="swatch-grid">${swatches}</div></section>
  <section class="doc-section"><h2>Token contract</h2><div class="table-wrap"><table class="api-table"><thead><tr><th>Token</th><th>CSS variable</th><th>Purpose</th></tr></thead><tbody>${tokenRows}</tbody></table></div></section>
  <section class="doc-section"><h2>Adapter example</h2>${codeBlockHtml(`import { defineAnswerTheme, resolveAnswerTheme } from "nsh-intelligent-ui/theme";\nimport { IntelligentAnswer } from "nsh-intelligent-ui";\n\nexport const adapter = defineAnswerTheme({\n  tokenMap: {\n    primary: "brand-primary",\n    background: "brand-bg",\n  },\n});\n\n<IntelligentAnswer source={answer} themeAdapter={adapter} />`, "theme-adapter-code")}</section>`;
  return shellDocument({
    title: `Themes — ${SITE_NAME}`,
    description: page.description,
    canonicalPath: "/themes/",
    activeSlug: "themes",
    pageHeaderHtml: `<nav class="breadcrumb"><a href="/components/" data-spa="true">Components</a><span>›</span><span class="current">Themes</span></nav><header><div class="title-row"><h1 class="page-title">Themes</h1><span class="badge">Theme adapter</span><span class="badge">23 tokens + radius</span></div><p class="page-desc">${escapeHtml(page.description)}</p>${commandBlockHtml(page.installCode!)}</header>`,
    bodyHtml: body,
    playerPage: page,
    sourceHtml,
    pageData: { slug: "themes", demoId: "themes", examples: [] },
  });
}

function renderDocsPage(): string {
  const header = `<nav class="breadcrumb"><span class="current">Docs</span></nav><header><div class="title-row"><h1 class="page-title">Documentation</h1><span class="badge">SPEC v0.3</span><span class="badge">protocol iui/1</span><a class="badge" href="${GITHUB_URL}/blob/main/docs/SPEC.md" target="_blank" rel="noopener noreferrer">SPEC.md ↗</a></div><p class="page-desc">Architecture, wire protocol frames, default budgets and links to build the library from source.</p>${commandBlockHtml("git clone https://github.com/Wade11s/NSH-intelligent-ui && cd NSH-intelligent-ui")}</header>`;
  const frameRows = [
    ["answer.meta", "protocol (iui/1), id, model, tools", "Opens answer metadata and model identity."],
    ["answer.delta", "text", "Incremental IUI Markdown chunk appended to AnswerStore."],
    ["reasoning.delta", "text", "Reasoning channel text kept out of the rendered answer area."],
    ["answer.patch", "key, data | error", "Writes a data slot for a source-bound node (server-owned)."],
    ["answer.done", "finishReason, usage?", "Terminal frame marking successful completion."],
    ["answer.error", "code, message", "Terminal error frame."],
  ].map(([t, f, d]) => `<tr><td class="mono">${t}</td><td class="mono">${f}</td><td>${d}</td></tr>`).join("");
  const budgetRows = [
    ["maxLogicBlockBytes", DEFAULT_MAX_LOGIC_BLOCK_BYTES],
    ["maxLogicFuncs", DEFAULT_MAX_LOGIC_FUNCS],
    ["maxLogicFuncNodes", DEFAULT_MAX_LOGIC_FUNC_NODES],
    ["maxLogicSteps (shared nested)", DEFAULT_MAX_LOGIC_STEPS],
    ["maxLogicCallDepth", DEFAULT_MAX_LOGIC_CALL_DEPTH],
    ["maxCanvasOps (draw)", DEFAULT_MAX_CANVAS_OPS],
    ["maxAnswerChars (AnswerStore)", "100,000"],
    ["maxStateKeys (AnswerStore)", "200"],
    ["maxDataSlots / maxDataSlotBytes", "500 / 1,048,576 bytes"],
    ["maxDiagnostics (collector cap)", "100"],
  ].map(([k, v]) => `<tr><td class="mono">${k}</td><td class="mono">${v}</td></tr>`).join("");

  const body = `<section class="doc-section"><h2>Architecture pipeline</h2><pre class="composition-pre">Model / gateway SSE (iui/1 frames)
  → transport (Bun gateway or direct streaming fetch)
  → AnswerStore (AnswerStore.ingest, data slots, state transactions)
  → StreamLexer (incremental scan, tag/prop allowlists, budgets)
  → ComponentRegistry (16 built-ins + themeAdapter + host components)
  → Bounded interpreters: IU-Expr · IU-Logic · Canvas recorder
  → Native views (NSH AppKit on macOS · DOM on Web)</pre></section>
  <section class="doc-section"><h2>Quick start</h2>${codeBlockHtml(`// nsh.json dependencies:\n{\n  "dependencies": {\n    "nsh-intelligent-ui": { "path": "../NSH-intelligent-ui" }\n  }\n}\n\n// Or from GitHub once published as a package ref:\n// nsh add github:Wade11s/NSH-intelligent-ui`, "docs-nshjson")}
  <div style="height:12px"></div>
  ${codeBlockHtml(`import { IntelligentAnswer, type ActionTool } from "nsh-intelligent-ui";\n\nconst tools: Record<string, ActionTool> = {\n  "weather.forecast": async (args) => fetchForecast(args.city),\n};\n\n<IntelligentAnswer\n  source={answerText}\n  tools={tools}\n  allowedImageHosts={["images.example.com"]}\n  onDiagnostic={(d) => log(d.code, d.message)}\n/>`, "docs-tsx")}</section>
  <section class="doc-section"><h2>iui/1 frame types</h2><div class="table-wrap"><table class="api-table"><thead><tr><th>Type</th><th>Fields</th><th>Meaning</th></tr></thead><tbody>${frameRows}</tbody></table></div></section>
  <section class="doc-section"><h2>Default budgets and hard caps</h2><div class="table-wrap"><table class="api-table"><thead><tr><th>Limit</th><th>Default</th></tr></thead><tbody>${budgetRows}</tbody></table></div></section>
  <section class="doc-section"><h2>Build &amp; verify this site</h2>${codeBlockHtml(`# Build NSH web player and static docs into lab-artifacts/showcase-site/\nbun website/scripts/build.ts\n\n# Serve on http://127.0.0.1:4321/\nbun website/serve.ts\n\n# Run pure-Bun catalog / HTML / audit tests\nbun test website`, "docs-build")}</section>`;
  return shellDocument({
    title: `Docs — ${SITE_NAME}`,
    description: "nsh-intelligent-ui architecture, protocol and budgets documentation.",
    canonicalPath: "/docs/",
    activeSlug: "",
    pageHeaderHtml: header,
    bodyHtml: body,
    pageData: { slug: "", demoId: "overview", examples: [] },
  });
}


function renderChatPage(): string {
  const chatPage: PageDef = {
    slug: "chat",
    demoId: "chat",
    group: "chat",
    kindLabel: "Chat host",
    title: "Chat Playground",
    description:
      "A multi-turn chat interface powered by nsh-intelligent-ui: user bubbles, assistant AnswerStore rows, separate reasoning streams, Stop/Retry and live interactive widgets that keep their state across turns.",
    notes: [],
    usageCode: "",
    composition: "",
    examples: [],
    related: ["intelligent-answer", "streaming", "sources"],
    installCode: "nsh run lab",
  };
  const sourceHtml = highlightCode(`// Assistant row pattern (same as lab/app/message-row.tsx)
<IntelligentAnswer
  source={store.text}
  streaming={store.streaming()}
  store={store}
  tools={tools}
  onEvent={onEvent}
/>

// Stream frames in from SSE, direct model or trace:
store.ingest({ type: "answer.delta", text });
store.ingest({ type: "reasoning.delta", text: reasoningText });
store.ingest({ type: "answer.patch", key, data });`);
  const scenarioCards = PAGES.filter((p) => p.group === "scenarios")
    .map((p) => {
      const trace = REPLAY_TRACES[p.slug];
      const prompt = SCENARIO_SHORT_PROMPTS[p.slug] ?? p.description;
      return `<div class="related-card" style="cursor:default"><div class="rc-title"><span>${escapeHtml(p.title)}</span></div><div class="rc-desc" style="margin-bottom:8px">"${escapeHtml(prompt)}"</div><div style="font-size:11px;color:var(--muted-fg);margin-bottom:8px">Model: ${escapeHtml(trace?.model ?? "unknown")}</div><button type="button" class="run-in-player" data-send-chat-prompt="${escapeHtml(prompt)}">Send prompt to chat ↑</button></div>`;
    })
    .join("");
  const body = `<section class="feature-grid">
    <div class="feature-card"><h3>Chat-native layout</h3><p>Right-aligned user bubbles and card assistant rows using the exact layout and tokens of <code>lab/app/message-row.tsx</code>. Conversation auto-scrolls via NSH <code>List</code>.</p></div>
    <div class="feature-card"><h3>Reasoning stays separate</h3><p>Recorded <code>reasoning.delta</code> text is streamed into <code>store.reasoning()</code> and shown only inside a collapsible Reasoning panel — never mixed into the answer.</p></div>
    <div class="feature-card"><h3>Stop &amp; Retry per turn</h3><p>Press <b>Stop</b> mid-stream to abort with partial output preserved, or <b>Retry</b> to rebuild just that turn with a fresh <code>AnswerStore</code>. Press <b>New chat</b> to clear.</p></div>
    <div class="feature-card"><h3>Widgets keep their state</h3><p>Move a slider or press a button in an earlier turn, then send another prompt — earlier answers stay mounted and interactive. Click toolbar <b>Canvas</b>/<b>Chat view</b> on other pages to compare.</p></div>
  </section>
  <section class="doc-section"><h2>Send a scenario prompt into the chat ↑</h2><p class="page-desc" style="margin-bottom:14px">Each button posts a prompt into the live chat above without reloading the player. You can also type freely in the chat composer (keywords like <code>weather</code>, <code>quiz</code>, <code>image</code>, <code>diff</code>, <code>chart</code> route to recorded traces; other text uses an offline template planner).</p><div class="related-grid">${scenarioCards}</div></section>
  <section class="doc-section"><h2>Embed in your own chat host</h2><p class="page-desc" style="margin-bottom:12px">This preview runs offline on recorded model traces and deterministic local tools. To chat with a real model through the gateway, run <code>bun server/gateway.ts</code> and <code>nsh run lab</code>.</p>${codeBlockHtml(`// AnswerStore holds one answer's text, reasoning, state cells, data slots and lifecycle:
const store = new AnswerStore();
store.ingest({ type: "answer.meta", protocol: "iui/1" });
store.ingest({ type: "reasoning.delta", text: reasoningChunk }); // never enters answer text
store.ingest({ type: "answer.delta", text: iuiChunk });
store.ingest({ type: "answer.patch", key: nodeKey, data: toolPayload });

// Inside each assistant message row:
<IntelligentAnswer source={store.text} streaming={store.streaming()} store={store} tools={tools} />

// Interrupt cleanly (partial answer stays mounted, status = Aborted):
store.finish("abort");`, "chat-host-integration")}</section>`;
  return shellDocument({
    title: `Chat Playground — ${SITE_NAME}`,
    description: chatPage.description,
    canonicalPath: "/chat/",
    activeSlug: "chat",
    pageHeaderHtml: `<nav class="breadcrumb" aria-label="Breadcrumb"><a href="/components/" data-spa="true">Components</a><span>›</span><a href="/chat/" data-spa="true">Chat</a><span>›</span><span class="current">Playground</span></nav><header><div class="title-row"><h1 class="page-title">Chat Playground</h1><span class="badge">Chat host</span><span class="badge">iui/1</span><span class="badge">Multi-turn</span><a class="badge" href="${GITHUB_URL}/blob/main/lab/app/chat-screen.tsx" target="_blank" rel="noopener noreferrer">lab source ↗</a></div><p class="page-desc">${escapeHtml(chatPage.description)}</p>${commandBlockHtml(chatPage.installCode!)}</header>`,
    bodyHtml: body,
    playerPage: chatPage,
    sourceHtml,
    chatDefault: true,
    pageData: { slug: "chat", demoId: "chat", chatDefault: true, chatOnly: true, examples: [] },
  });
}

export function renderStaticPages(): Record<string, string> {
  const out: Record<string, string> = {
    "index.html": renderOverviewPage(),
    "chat/index.html": renderChatPage(),
    "components/index.html": renderComponentsIndexPage(),
    "themes/index.html": renderThemesPage(),
    "docs/index.html": renderDocsPage(),
  };
  for (const page of PAGES) {
    out[`components/${page.slug}/index.html`] = renderComponentPage(page);
  }
  return out;
}
