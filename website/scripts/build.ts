/**
 * Build the complete nsh-intelligent-ui showcase site:
 *   1. Verify/regenerate shared trace replay data.
 *   2. `nsh check` the pure TSX player (must be 0 errors, 0 warnings).
 *   3. `nsh package --target web` the player into `<out>/player` and apply player options.
 *   4. Render all static HTML pages + copy shell CSS/JS into `<out>/assets`.
 *
 * Output defaults to gitignored `lab-artifacts/showcase-site/`.
 *
 * Usage: bun website/scripts/build.ts [--out <dir>]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  extractReplayTraces,
  renderReplayModule,
} from "./generate-replay-traces";
import { applyPlayerOptions } from "./player-options";
import { renderStaticPages } from "./render-site";

export const DEFAULT_OUT_DIR = path.resolve(import.meta.dir, "../../lab-artifacts/showcase-site");

function run(cmd: string[], cwd: string): string {
  const result = spawnSync(cmd[0], cmd.slice(1), { cwd, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd.join(" ")}\n${output}`);
  }
  return output;
}

export function buildSite(outDir: string = DEFAULT_OUT_DIR): void {
  const root = path.resolve(import.meta.dir, "../..");
  const playerDir = path.join(root, "website/player");

  // 1. Keep replay-traces.ts synced with tests/traces/*.jsonl
  const replayTarget = path.join(root, "website/shared/replay-traces.ts");
  const freshReplay = renderReplayModule(extractReplayTraces(root));
  if (!fs.existsSync(replayTarget) || fs.readFileSync(replayTarget, "utf8") !== freshReplay) {
    fs.writeFileSync(replayTarget, freshReplay);
    console.log("✓ Updated website/shared/replay-traces.ts");
  }

  // 2. Strict player type/NSH check
  const checkRaw = run(["nsh", "check", "--format", "json", "."], playerDir);
  const checkJson = JSON.parse(checkRaw.trim().split("\n").pop() ?? "{}") as {
    ok?: boolean;
    errors?: number;
    warnings?: number;
    diagnostics?: unknown[];
  };
  if (checkJson.ok !== true || (checkJson.warnings ?? 0) > 0) {
    throw new Error(`Player nsh check failed: ${checkRaw}`);
  }
  console.log("✓ Player nsh check: 0 errors, 0 warnings");

  // 3. Package player for web and apply host post-message bridge
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const pkgOut = run(
    ["nsh", "package", "App.tsx", "--target", "web", "--out", outDir, "--name", "player"],
    playerDir,
  );
  process.stdout.write(pkgOut);
  const playerOut = path.join(outDir, "player");
  if (!fs.existsSync(path.join(playerOut, "index.html"))) {
    throw new Error(`Player package did not write ${path.join(playerOut, "index.html")}`);
  }
  applyPlayerOptions(playerOut);
  console.log("✓ Packaged and configured /player/ (idiom, theme, palette, demo, example, postMessage)");

  // 4. Render static docs shell
  const pages = renderStaticPages();
  for (const [rel, html] of Object.entries(pages)) {
    const target = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, html);
  }
  const assetsDir = path.join(outDir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.copyFileSync(path.join(root, "website/src/shell.css"), path.join(assetsDir, "shell.css"));
  fs.copyFileSync(path.join(root, "website/src/shell.js"), path.join(assetsDir, "shell.js"));
  console.log(`✓ Wrote ${Object.keys(pages).length} HTML pages → ${path.relative(root, outDir)}`);
}

if (import.meta.main) {
  const idx = process.argv.indexOf("--out");
  const out = idx >= 0 && process.argv[idx + 1] ? path.resolve(process.argv[idx + 1]) : DEFAULT_OUT_DIR;
  const t0 = performance.now();
  buildSite(out);
  console.log(`Build finished in ${Math.round(performance.now() - t0)} ms`);
}
