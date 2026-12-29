/**
 * Static demo registry for the player. One component per page demoId.
 */

import type { Component } from "nsh";
import { SCENARIO_TRACE_BY_DEMO } from "../shared/catalog";
import { makeBuiltinDemo } from "./demos-builtins";
import { makeRuntimeDemo, makeSpecialDemo } from "./demos-runtime";
import { makeTraceReplayDemo } from "./demos-scenarios";

const BUILTIN_SLUGS = [
  "box",
  "text",
  "canvas",
  "card",
  "row",
  "slider",
  "switch",
  "checkbox",
  "input",
  "select",
  "button",
  "stat",
  "progress",
  "chart",
  "diff",
  "image",
] as const;

const RUNTIME_SLUGS = [
  "streaming",
  "intelligent-answer",
  "logic",
  "expressions",
  "sources",
  "actions-state",
  "custom-components",
  "guardrails",
] as const;

export const demoCatalog: Record<string, Component> = {
  overview: makeSpecialDemo("overview"),
  themes: makeSpecialDemo("themes"),
};

for (const slug of BUILTIN_SLUGS) {
  demoCatalog[slug] = makeBuiltinDemo(slug);
}
for (const slug of RUNTIME_SLUGS) {
  demoCatalog[slug] = makeRuntimeDemo(slug);
}
for (const [demoId, traceKey] of Object.entries(SCENARIO_TRACE_BY_DEMO)) {
  demoCatalog[demoId] = makeTraceReplayDemo(traceKey);
}

export const ALL_DEMO_IDS: readonly string[] = Object.keys(demoCatalog);
