#!/usr/bin/env bun
/**
 * Validate `nsh check --format json .` output from stdin, failing (exit 1) on
 * errors OR warnings (`nsh check` itself exits 0 when warnings > 0).
 * Prints the JSON summary line through unchanged.
 */

let raw = "";
for await (const chunk of Bun.stdin.stream()) {
  raw += new TextDecoder().decode(chunk);
}
const lines = raw.trim().split("\n").filter(Boolean);
const lastLine = lines[lines.length - 1] ?? "";
let parsed: { ok?: boolean; errors?: number; warnings?: number };
try {
  parsed = JSON.parse(lastLine);
} catch (error) {
  console.error(`check-nsh-warnings: expected JSON on last line, got: ${lastLine}`);
  process.exit(1);
}
if (lastLine) process.stdout.write(`${lastLine}\n`);
if (parsed.ok !== true || (parsed.warnings ?? 0) > 0 || (parsed.errors ?? 0) > 0) {
  console.error(`check-nsh-warnings: failed (errors=${parsed.errors}, warnings=${parsed.warnings})`);
  process.exit(1);
}
