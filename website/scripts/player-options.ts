/**
 * Post-process the `nsh package --target web` output in `player/` so the player
 * page supports:
 *   ?demo=<id>&example=<n>&idiom=phone|desktop&theme=light|dark&palette=<id>
 * plus live `postMessage` from the outer docs page (same origin):
 *   { demo, example?, chat? } -> player.hostEvent("iui-nav", ...)
 *   { chatPrompt }     -> player.hostEvent("iui-chat-send", ...)
 *   { theme }          -> player.setDark + chrome paint + hostEvent("iui-theme")
 *   { palette }        -> chrome paint + hostEvent("iui-palette")
 *
 * Also seeds `<script id="nsh-params" type="application/json">` before the module
 * entry runs so `host.params` in `App.tsx` has initial values on the very first
 * render (no loading flash, no remount on first demo).
 */

import fs from "node:fs";
import path from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { PALETTES } from "../shared/palettes";

function scriptData(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function applyPlayerOptions(outDir: string): void {
  const indexPath = path.join(outDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`player-options: missing ${indexPath}`);
  }

  const backgrounds: Record<string, { light: string; dark: string }> = {};
  for (const p of PALETTES) {
    backgrounds[p.id] = {
      light: p.theme.cssVars.light.background,
      dark: p.theme.cssVars.dark.background,
    };
  }

  const headScript = `  <script>
    // nsh-intelligent-ui showcase player options (generated — see scripts/player-options.ts)
    (() => {
      const BACKGROUNDS = ${scriptData(backgrounds)};
      const params = new URLSearchParams(location.search);
      const rawTheme = params.get("theme");
      const theme = rawTheme === "dark" ? "dark" : "light";
      const rawIdiom = params.get("idiom");
      const idiom = rawIdiom === "phone" ? "phone" : "desktop";
      const demo = params.get("demo") || "";
      const rawPalette = params.get("palette") || "";
      const palette = Object.prototype.hasOwnProperty.call(BACKGROUNDS, rawPalette) ? rawPalette : "${PALETTES[0].id}";
      const rawExample = params.get("example");
      const parsedExample = rawExample === null ? -1 : Number(rawExample);
      const example = Number.isFinite(parsedExample) ? Math.floor(parsedExample) : -1;
      const chat = params.get("chat") === "1";
      const initial = { demo, example, idiom, theme, palette, chat };
      window.nshShowcase = initial;

      // Native NSH served-params element: read by nsh-start into host.params.
      const paramsEl = document.createElement("script");
      paramsEl.type = "application/json";
      paramsEl.id = "nsh-params";
      paramsEl.textContent = JSON.stringify(initial);
      document.head.appendChild(paramsEl);

      let currentTheme = theme;
      let currentPalette = palette;
      const paint = () => {
        const bg = BACKGROUNDS[currentPalette][currentTheme];
        document.documentElement.style.backgroundColor = bg;
        if (document.body) document.body.style.backgroundColor = bg;
        document.documentElement.style.colorScheme = currentTheme;
      };
      window.nshSetShowcaseTheme = (next) => {
        currentTheme = next;
        paint();
      };
      window.nshSetShowcasePalette = (next) => {
        if (Object.prototype.hasOwnProperty.call(BACKGROUNDS, next)) currentPalette = next;
        paint();
      };
      paint();
    })();
  </script>
`;

  let html = fs.readFileSync(indexPath, "utf8");
  if (!html.includes("nshShowcase")) {
    if (!html.includes("</head>")) throw new Error("player index.html missing </head>");
    html = html.replace("</head>", `${headScript}</head>`);
    fs.writeFileSync(indexPath, html);
    rewriteCompressed(outDir, path.basename(indexPath), html);
  }

  const startFiles = fs.readdirSync(outDir).filter((f) => /^nsh-start\..+\.js$/.test(f));
  if (startFiles.length !== 1) {
    throw new Error(`Expected one nsh-start.*.js in ${outDir}, found ${startFiles.length}`);
  }
  const startName = startFiles[0];
  let start = fs.readFileSync(path.join(outDir, startName), "utf8");
  if (!start.includes("// --- iui showcase bridge ---")) {
    const overlayMarker = "      overlay: false,\n";
    if (!start.includes(overlayMarker)) {
      throw new Error("player-options: `overlay: false,` marker missing from nsh-start (NSH template changed)");
    }
    start = start.replace(
      overlayMarker,
      `${overlayMarker}      idiom: window.nshShowcase ? window.nshShowcase.idiom : undefined,\n      dark: window.nshShowcase && (window.nshShowcase.theme === "dark" || window.nshShowcase.theme === "light") ? window.nshShowcase.theme === "dark" : undefined,\n`,
    );

    const loadedMarker = "  player = loaded;\n";
    if (!start.includes(loadedMarker)) {
      throw new Error("player-options: `player = loaded;` marker missing from nsh-start");
    }
    const bridge = `  player = loaded;
  // --- iui showcase bridge ---
  addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (typeof data.demo === "string" || typeof data.example === "number" || typeof data.chat === "boolean") {
      const currentDemo = window.nshShowcase ? window.nshShowcase.demo : "";
      const nextDemo = typeof data.demo === "string" ? data.demo : currentDemo;
      if (window.nshShowcase) window.nshShowcase.demo = nextDemo;
      const nextExample = typeof data.example === "number" ? data.example : -1;
      if (window.nshShowcase) window.nshShowcase.example = nextExample;
      const nextChat = typeof data.chat === "boolean" ? data.chat : !!(window.nshShowcase && window.nshShowcase.chat);
      if (window.nshShowcase) window.nshShowcase.chat = nextChat;
      player.hostEvent("iui-nav", { demo: nextDemo, example: nextExample, chat: nextChat });
    }
    if (typeof data.chatPrompt === "string" && data.chatPrompt.length > 0 && data.chatPrompt.length < 4000) {
      player.hostEvent("iui-chat-send", data.chatPrompt);
    }
    if (data.theme === "dark" || data.theme === "light") {
      if (window.nshShowcase) window.nshShowcase.theme = data.theme;
      player.setDark(data.theme === "dark");
      if (window.nshSetShowcaseTheme) window.nshSetShowcaseTheme(data.theme);
      player.hostEvent("iui-theme", data.theme);
    }
    if (typeof data.palette === "string") {
      if (window.nshShowcase) window.nshShowcase.palette = data.palette;
      if (window.nshSetShowcasePalette) window.nshSetShowcasePalette(data.palette);
      player.hostEvent("iui-palette", data.palette);
    }
  });
  // --- end iui showcase bridge ---
`;
    start = start.replace(loadedMarker, bridge);

    const readyMarker = "  player.preloadSides(app.sides);\n";
    if (!start.includes(readyMarker)) {
      throw new Error("player-options: preloadSides marker missing from nsh-start");
    }
    start = start.replace(
      readyMarker,
      `${readyMarker}  if (parent !== window) parent.postMessage({ player: "ready" }, location.origin);\n`,
    );
    fs.writeFileSync(path.join(outDir, startName), start);
    rewriteCompressed(outDir, startName, start);
  }
}

function rewriteCompressed(dir: string, name: string, text: string): void {
  const buf = Buffer.from(text, "utf8");
  for (const suffix of [".br", ".gz"]) {
    const file = path.join(dir, name + suffix);
    if (fs.existsSync(file)) {
      fs.writeFileSync(file, suffix === ".br" ? brotliCompressSync(buf) : gzipSync(buf));
    }
  }
}
