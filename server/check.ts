#!/usr/bin/env bun
/**
 * checkAnswer CLI (SPEC §7.4, IU-014).
 *
 * Usage: bun server/check.ts [--spec <json|builtin>] [--no-logic] [--json] <file.md|->
 * The pure argument/validation logic lives in src/prompt/cli.ts so it can be
 * unit-tested under `nsh test` without process or filesystem side effects.
 */

import { readFileSync } from "node:fs";
import { runCheckCli } from "../src/prompt/index.tsx";

const result = runCheckCli(process.argv.slice(2), {
  readFile: (path: string) => readFileSync(path, "utf8"),
  readStdin: () => readFileSync(0, "utf8"),
});

if (result.stdout.length > 0) process.stdout.write(result.stdout);
if (result.stderr.length > 0) process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
