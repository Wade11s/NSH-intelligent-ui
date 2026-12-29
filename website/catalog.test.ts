/**
 * Pure Bun tests for the showcase catalog, API tables, static HTML generator,
 * palettes and dynamic-code safety (run by `bun test website` and dev-check.sh).
 */

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { checkAnswer } from "../src/prompt/check";
import { isAllowedImageUrl } from "../src/answer/url";
import { builtinSpecs } from "../src/prompt/builtin-specs";
import { ANSWER_THEME_COLOR_TOKENS } from "../src/theme/index";
import { PAGES, PAGE_MAP, SCENARIO_TRACE_BY_DEMO, GROUPS, apiTableForSpec } from "./shared/catalog";
import { PALETTES } from "./shared/palettes";
import { REPLAY_TRACES } from "./shared/replay-traces";
import { stockQuoteSpec } from "./shared/stock-spec";
import { planLocalReply } from "./shared/chat-planner";
import {
  escapeHtml,
  highlightCode,
  jsonScriptData,
  renderStaticPages,
} from "./scripts/render-site";
import {
  extractReplayTraces,
  renderReplayModule,
} from "./scripts/generate-replay-traces";
import { acceptsEncoding, safeResolve } from "./serve";

const ROOT = path.resolve(import.meta.dir, "..");

describe("showcase catalog integrity", () => {
  test("32 unique pages with valid groups and related slugs", () => {
    expect(PAGES.length).toBe(32);
    const slugs = new Set<string>();
    const demoIds = new Set<string>();
    for (const p of PAGES) {
      expect(slugs.has(p.slug)).toBe(false);
      expect(demoIds.has(p.demoId)).toBe(false);
      slugs.add(p.slug);
      demoIds.add(p.demoId);
      expect(GROUPS.some((g) => g.id === p.group)).toBe(true);
      for (const rel of p.related) {
        expect(PAGE_MAP.has(rel) || rel === "themes" || rel === "overview").toBe(true);
      }
    }
  });

  test("all 16 built-ins and all 8 scenario traces are represented", () => {
    const specNames = builtinSpecs().map((s) => s.name);
    for (const name of specNames) {
      expect(PAGES.some((p) => p.specName === name)).toBe(true);
      expect(apiTableForSpec(name)?.props.length).toBeGreaterThan(0);
    }
    expect(Object.keys(SCENARIO_TRACE_BY_DEMO).length).toBe(8);
    for (const traceKey of Object.values(SCENARIO_TRACE_BY_DEMO)) {
      expect(REPLAY_TRACES[traceKey]).toBeDefined();
      expect(REPLAY_TRACES[traceKey].frames.some((f) => f.type === "answer.done")).toBe(true);
    }
  });

  test("every page demoId is wired in the player demoCatalog", () => {
    const playerCatalogSource = fs.readFileSync(
      path.join(ROOT, "website/player/catalog.ts"),
      "utf8",
    );
    expect(playerCatalogSource).toContain("Object.entries(SCENARIO_TRACE_BY_DEMO)");
    for (const p of PAGES) {
      if (SCENARIO_TRACE_BY_DEMO[p.demoId]) continue;
      expect(playerCatalogSource).toContain(`"${p.demoId}"`);
    }
  });
});

describe("examples and API validation with checkAnswer", () => {
  test("all non-guardrail Examples snippets validate with ZERO diagnostics", () => {
    const specs = [...builtinSpecs(), stockQuoteSpec];
    for (const p of PAGES) {
      if (p.slug === "guardrails") continue;
      for (const ex of p.examples) {
        const result = checkAnswer(ex.code, { specs });
        expect(
          result.diagnostics.map((d) => `${p.slug}/${ex.title}: ${d.code} ${d.message}`),
        ).toEqual([]);
      }
    }
  });

  test("guardrail Examples and URL allowlist trigger expected guardrails", () => {
    const codes = new Set<string>();
    for (const ex of PAGES.find((p) => p.slug === "guardrails")!.examples) {
      for (const d of checkAnswer(ex.code, { specs: builtinSpecs() }).diagnostics) codes.add(d.code);
    }
    expect(codes.has("W_UNKNOWN_COMPONENT")).toBe(true);
    // Runtime W_URL_BLOCKED check uses the pure URL allowlist predicate.
    expect(isAllowedImageUrl("https://evil.example/tracker.png", [])).toBe(false);
    expect(isAllowedImageUrl("https://commons.wikimedia.org/a.jpg", ["commons.wikimedia.org"])).toBe(true);
  });
});

describe("offline chat planner", () => {
  test("routes known intents to recorded traces and validates custom IUI output", () => {
    expect(planLocalReply("How is the weather in Seattle?").traceKey).toBe("weather-compare");
    expect(planLocalReply("Find an image of Paris").traceKey).toBe("image-search");
    expect(planLocalReply("create a quiz form").traceKey).toBe("quiz-form");

    const specs = [...builtinSpecs(), stockQuoteSpec];
    const customInputs = [
      "panel settings with a slider and switch",
      "build me a dashboard about solar panels",
      '<script>alert("x")</script> {state.secret} `inline` <Marquee>bad</Marquee>',
      "",
    ];
    for (const input of customInputs) {
      const reply = planLocalReply(input);
      expect(reply.traceKey).toBeUndefined();
      expect(reply.customSource).toBeTruthy();
      const code = reply.customSource!;
      expect(code).not.toContain("<script");
      expect(code).not.toContain("<Marquee");
      const check = checkAnswer(code, { specs });
      expect(check.diagnostics.map((d) => `${d.code}:${d.message}`)).toEqual([]);
    }
  });
});

describe("palettes and trace data", () => {
  test("every palette supplies all 23 color tokens + radius in light and dark", () => {
    for (const p of PALETTES) {
      expect(p.theme.cssVars.theme.radius).toBeTruthy();
      for (const token of ANSWER_THEME_COLOR_TOKENS) {
        expect(p.theme.cssVars.light[token]).toBeTruthy();
        expect(p.theme.cssVars.dark[token]).toBeTruthy();
      }
    }
  });

  test("committed replay-traces.ts is in sync with tests/traces/*.jsonl", () => {
    const expected = renderReplayModule(extractReplayTraces(ROOT));
    const actual = fs.readFileSync(path.join(ROOT, "website/shared/replay-traces.ts"), "utf8");
    expect(actual).toBe(expected);
  });
});

describe("static HTML rendering and escaping", () => {
  const pages = renderStaticPages();

  test("emits 37 standalone pages (32 component/scenario pages + 5 top pages including chat)", () => {
    expect(Object.keys(pages).length).toBe(37);
  });

  test("chat playground page and scenario chat defaults are wired", () => {
    const chatHtml = pages["chat/index.html"];
    expect(chatHtml).toBeTruthy();
    expect(chatHtml).toContain("Chat Playground");
    expect(chatHtml).toContain('id="chat-view-seg" hidden');
    expect(chatHtml).toContain("data-send-chat-prompt=");
    expect(chatHtml).toContain("&chat=1");
    expect(chatHtml).toContain('"chatOnly":true');

    for (const p of PAGES) {
      const html = pages[`components/${p.slug}/index.html`];
      expect(html).toContain("data-chat-toggle");
      if (p.group === "scenarios") {
        expect(html).toContain('"chatDefault":true');
        expect(html).toContain("&chat=1");
      } else {
        expect(html).not.toContain("&chat=1");
      }
    }
  });

  test("component pages include the shadcn-nsh display logic landmarks", () => {
    for (const p of PAGES) {
      const html = pages[`components/${p.slug}/index.html`];
      expect(html).toBeTruthy();
      expect(html).toContain('id="player-panel"');
      expect(html).toContain(`id="demo-iframe"`);
      expect(html).toContain(`data-initial-src="/player/`);
      expect(html).toContain("Preview");
      expect(html).toContain("Source");
      expect(html).toContain("Phone");
      expect(html).toContain("Desktop");
      expect(html).toContain("Light");
      expect(html).toContain("Dark");
      expect(html).toContain("Open alone");
      expect(html).toContain('id="examples"');
      expect(html).toContain("API reference");
      expect(html).toContain("Composition");
      expect(html).toContain('type="application/json" id="iui-page-data"');
      expect(html).toContain('type="application/json" id="search-index"');
    }
  });

  test("shell.js delegates every toolbar and chat prompt control", () => {
    const shellJs = fs.readFileSync(path.join(ROOT, "website/src/shell.js"), "utf8");
    for (const marker of [
      'closest("[data-chat-toggle]")',
      'closest("[data-send-chat-prompt]")',
      'closest("[data-run-example]")',
      'matches("select[data-player-palette]")',
    ]) {
      expect(shellJs).toContain(marker);
    }
    // updateChatToggleUi runs in init() and after SPA navigation.
    const calls = shellJs.split("updateChatToggleUi();").length - 1;
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  test("code and JSON script payloads escape tags against HTML breakout", () => {
    const hostile = '</script><script>alert("x")</script>';
    const highlighted = highlightCode(`<Card title=${hostile}>`);
    expect(highlighted).not.toContain("<script>");
    expect(highlighted).toContain("&lt;");
    expect(highlighted).toContain("tok-tag");

    const json = jsonScriptData({ code: hostile });
    expect(json).not.toContain("</script>");
    expect(escapeHtml("<b>")).toBe("&lt;b&gt;");
  });
});

describe("dynamic-code safety in website sources", () => {
  test("no eval / Function / string setTimeout in non-test website code", () => {
    const files = [
      "website/src/shell.js",
      "website/src/shell.css",
      "website/scripts/build.ts",
      "website/scripts/render-site.ts",
      "website/scripts/player-options.ts",
      "website/scripts/generate-replay-traces.ts",
      "website/serve.ts",
    ];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name === ".nsh") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) files.push(path.relative(ROOT, full));
      }
    };
    walk(path.join(ROOT, "website/shared"));
    walk(path.join(ROOT, "website/player"));

    const pat = new RegExp(
      "(^|[^A-Za-z0-9_$])(" + "ev" + "al|new\\s+Function|AsyncFunction|GeneratorFunction)\\s*\\(",
    );
    const stringTimer = /setTimeout\s*\(\s*["'`]/;
    for (const rel of new Set(files)) {
      const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(pat.test(text), `dynamic code pattern in ${rel}`).toBe(false);
      expect(stringTimer.test(text), `string setTimeout in ${rel}`).toBe(false);
    }
  });
});

describe("static server safety helpers and CI warning gate", () => {
  test("safeResolve rejects malformed encoding, traversal and symlinks outside root", () => {
    const tmp = fs.mkdtempSync(path.join("/private/tmp", "iui-serve-test-"));
    try {
      fs.mkdirSync(path.join(tmp, "sub"));
      fs.writeFileSync(path.join(tmp, "sub/index.html"), "ok");
      expect(safeResolve(tmp, "/%ZZ")).toBeNull();
      const traversed = safeResolve(tmp, "/..%2f..%2fetc/passwd");
      if (traversed !== null) expect(traversed.startsWith(tmp + path.sep)).toBe(true);
      expect(safeResolve(tmp, "/sub/")).toBe(path.join(tmp, "sub"));
      fs.symlinkSync("/etc", path.join(tmp, "evil-link"));
      expect(safeResolve(tmp, "/evil-link/passwd")).toBeNull();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("acceptsEncoding respects q=0 and lists all tokens", () => {
    expect(acceptsEncoding("br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("gzip, br;q=0.8", "br")).toBe(true);
    expect(acceptsEncoding("gzip", "br")).toBe(false);
  });

  test("check-nsh-warnings rejects warnings>0 and accepts clean summary", () => {
    const ok = Bun.spawnSync({
      cmd: ["bun", "scripts/check-nsh-warnings.ts"],
      cwd: ROOT,
      stdin: Buffer.from(JSON.stringify({ ok: true, errors: 0, warnings: 0 }) + "\n"),
    });
    expect(ok.exitCode).toBe(0);
    const warn = Bun.spawnSync({
      cmd: ["bun", "scripts/check-nsh-warnings.ts"],
      cwd: ROOT,
      stdin: Buffer.from(JSON.stringify({ ok: true, errors: 0, warnings: 1 }) + "\n"),
    });
    expect(warn.exitCode).toBe(1);
  });
});

describe("shell.js click delegation and popstate behavior (DOM stub harness)", () => {
  test("Chat view toggle, chatPrompt buttons and popstate /chat/ execute their real handlers", async () => {
    const posted: Array<{ msg: Record<string, unknown>; origin: string }> = [];
    const docListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const winListeners: Record<string, Array<(ev: unknown) => void>> = {};
    const fetchCalls: string[] = [];

    const makeClassList = () => {
      const set = new Set<string>();
      return {
        toggle(cls: string, force?: boolean) {
          const on = force === undefined ? !set.has(cls) : force;
          if (on) set.add(cls); else set.delete(cls);
          return on;
        },
        add(cls: string) { set.add(cls); },
        contains(cls: string) { return set.has(cls); },
      };
    };
    class FakeElement {
      tagName = "DIV";
      classList = makeClassList();
      dataset: Record<string, string> = {};
      children: FakeElement[] = [];
      childNodes: unknown[] = [];
      textContent = "";
      hidden = false;
      href = "";
      title = "";
      value = "";
      style: Record<string, string> = {};
      constructor(public selectorHit?: string, public attrValue?: string) {}
      closest(sel: string) {
        if (this.selectorHit && this.selectorHit === sel) return this;
        return null;
      }
      matches(sel: string) {
        if (sel === "select[data-player-palette]" || sel === "select[data-content-select]" || sel === ".mobile-page-select") {
          return this.tagName === "SELECT" && this.value !== "__never__";
        }
        return false;
      }
      getAttribute(name: string) {
        if (name === "src") return (this as { srcVal?: string }).srcVal ?? null;
        if (name === "data-send-chat-prompt") return this.attrValue ?? null;
        return null;
      }
      setAttribute(name: string, v: string) {
        if (name === "src") (this as { srcVal?: string }).srcVal = v;
      }
      appendChild(c: unknown) { this.children.push(c as FakeElement); return c; }
      replaceChildren(...args: unknown[]) { this.children = args as FakeElement[]; }
      addEventListener() {}
      querySelector(sel: string) { return sel === "[data-chat-toggle]" ? new FakeElement("[data-chat-toggle]") : null; }
      querySelectorAll() { return []; }
      scrollIntoView() {}
      focus() {}
    }

    const iframeWin = { postMessage: (msg: Record<string, unknown>, origin: string) => posted.push({ msg, origin }) };
    const fakeIframe = new FakeElement();
    (fakeIframe as { contentWindow?: unknown }).contentWindow = iframeWin;
    const seg = new FakeElement();
    const previewPanel = new FakeElement();
    const sourcePanel = new FakeElement();
    const pageHeader = new FakeElement();
    const pageBody = new FakeElement();
    const pageJson = new FakeElement();
    pageJson.textContent = JSON.stringify({ slug: "card", demoId: "card", examples: [], sourceHtml: "", chatDefault: false, chatOnly: false });
    const loc = { pathname: "/components/card/", origin: "http://127.0.0.1:4321" };

    const fakeDoc = {
      readyState: "complete",
      title: "Initial",
      documentElement: new FakeElement(),
      getElementById(id: string) {
        const map: Record<string, FakeElement> = {
          "iui-page-data": pageJson,
          "demo-iframe": fakeIframe,
          "chat-view-seg": seg,
          "player-preview-panel": previewPanel,
          "player-source-panel": sourcePanel,
          "page-header": pageHeader,
          "page-body": pageBody,
          "player-panel": new FakeElement(),
        };
        return map[id] ?? null;
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        (docListeners[type] ||= []).push(fn);
      },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      createElement(tag: string) { const e = new FakeElement(); e.tagName = tag.toUpperCase(); return e; },
    };

    const saved = {
      window: (globalThis as Record<string, unknown>).window,
      document: (globalThis as Record<string, unknown>).document,
      Element: (globalThis as Record<string, unknown>).Element,
      location: (globalThis as Record<string, unknown>).location,
      navigator: (globalThis as Record<string, unknown>).navigator,
      DOMParser: (globalThis as Record<string, unknown>).DOMParser,
    };

    try {
      const winObj: Record<string, unknown> = {
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        location: loc,
        matchMedia: () => ({ matches: true }),
        scrollTo: () => {},
        scrollBy: () => {},
        history: { pushState: () => {} },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          (winListeners[type] ||= []).push(fn);
        },
        setTimeout: (fn: () => void) => setTimeout(fn, 0),
        clearTimeout: (id: unknown) => clearTimeout(id as number),
        fetch: async (u: string) => {
          fetchCalls.push(String(u));
          return {
            ok: true,
            text: async () => "<html></html>",
          };
        },
      };
      (globalThis as Record<string, unknown>).window = winObj;
      (globalThis as Record<string, unknown>).document = fakeDoc;
      (globalThis as Record<string, unknown>).Element = FakeElement;
      (globalThis as Record<string, unknown>).location = loc;
      (globalThis as Record<string, unknown>).DOMParser = class {
        parseFromString() {
          const nextJson = new FakeElement();
          nextJson.textContent = JSON.stringify({ slug: "chat", demoId: "chat", examples: [], sourceHtml: "", chatDefault: true, chatOnly: true });
          return {
            title: "Chat Playground",
            getElementById(id: string) {
              const map: Record<string, FakeElement> = {
                "player-panel": new FakeElement(),
                "page-header": new FakeElement(),
                "page-body": new FakeElement(),
                "iui-page-data": nextJson,
              };
              return map[id] ?? null;
            },
          };
        }
      };

      await import("./src/shell.js?dom-stub-test");
      expect(docListeners.click?.length).toBe(1);

      // Simulate player ready handshake
      for (const fn of winListeners.message ?? []) fn({ source: iframeWin, data: { player: "ready" } });
      posted.length = 0;

      const clickHandler = docListeners.click[0];
      // 1. Chat view toggle posts { demo, chat } with explicit origin and flips state
      clickHandler({ target: new FakeElement("[data-chat-toggle]"), button: 0, preventDefault() {} });
      expect(posted.length).toBe(1);
      expect(posted[0].origin).toBe("http://127.0.0.1:4321");
      expect(posted[0].msg.chat).toBe(true);
      clickHandler({ target: new FakeElement("[data-chat-toggle]"), button: 0, preventDefault() {} });
      expect(posted[1].msg.chat).toBe(false);

      // 2. Send-to-chat button posts chatPrompt and does not trigger example loading
      posted.length = 0;
      clickHandler({ target: new FakeElement("[data-send-chat-prompt]", "Try weather now"), button: 0, preventDefault() {} });
      expect(posted.length).toBe(1);
      expect(posted[0].msg.chatPrompt).toBe("Try weather now");
      expect(posted[0].msg.example).toBeUndefined();

      // 3. popstate on /chat/ runs navigateTo and posts updated chat nav state
      posted.length = 0;
      loc.pathname = "/chat/";
      for (const fn of winListeners.popstate ?? []) fn({});
      await new Promise((r) => setTimeout(r, 20));
      expect(fetchCalls).toContain("/chat/");
      expect(posted.some((p) => p.msg.demo === "chat" && p.msg.chat === true)).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
    }
  });
});
