#!/usr/bin/env node
// Generate lab-artifacts/qa/index.json from PNG screenshots in lab-artifacts/qa/.
// Run after capturing screenshots: node scripts/qa-index.mjs
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.cwd(), "lab-artifacts", "qa");
mkdirSync(dir, { recursive: true });
const files = readdirSync(dir)
  .filter((name) => name.endsWith(".png"))
  .sort((a, b) => a.localeCompare(b));

const screenshots = [];
for (const file of files) {
  const bytes = readFileSync(join(dir, file));
  if (bytes.length < 24 || bytes.readUInt32BE(12) !== 0x49484452) continue;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const viewport = file.includes("-phone-") ? "phone" : "desktop";
  const colorScheme = file.includes("-dark") ? "dark" : "light";
  const base = file.replace(/\.png$/, "");
  const harness = base
    .replace(/-(desktop|phone)-(light|dark)$/, "")
    .replace(/-focus$/, "");
  const state = base.includes("-focus-") ? "focus-visible" : "default";
  screenshots.push({
    file,
    path: `lab-artifacts/qa/${file}`,
    harness,
    state,
    viewport,
    size: `${width}x${height}`,
    colorScheme,
    bytes: bytes.length,
    pngSignature: true,
  });
}

const index = {
  generatedBy: "IU-023 design QA screenshot matrix",
  command:
    "(cd lab && nsh test design-qa.test.tsx --target web --headless) && node scripts/qa-index.mjs",
  count: screenshots.length,
  screenshots,
};
writeFileSync(join(dir, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
console.log(`Wrote ${dir}/index.json (${screenshots.length} screenshots)`);
