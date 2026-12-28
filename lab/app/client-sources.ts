/**
 * Lab Client SourceScheduler (SPEC §3.6, §3.9).
 *
 * Delegates to the shared runtime `ClientSourceScheduler` from
 * `nsh-intelligent-ui`, supplying lab's component specs for the standalone
 * store-text fallback lexer. When driven by `<IntelligentAnswer>` it receives
 * incremental StreamLexer plans via `syncPlans` (no full-text re-lexing).
 */

import {
  ClientSourceScheduler as RuntimeClientSourceScheduler,
  type ClientSourceSchedulerOptions as RuntimeClientSourceSchedulerOptions,
  type ActionTool,
  type SourceScheduler,
} from "nsh-intelligent-ui";
import type { ComponentSpec } from "nsh-intelligent-ui";
import { labComponentSpecs } from "./specs";

export type { SourceScheduler };

export interface ClientSourceSchedulerOptions {
  tools: Record<string, ActionTool>;
  specs?: readonly ComponentSpec[] | Record<string, ComponentSpec>;
  serverManaged?: boolean | (() => boolean | undefined);
}

export class ClientSourceScheduler extends RuntimeClientSourceScheduler {
  constructor(options: ClientSourceSchedulerOptions) {
    const runtimeOptions: RuntimeClientSourceSchedulerOptions = {
      tools: options.tools,
      specs: options.specs ?? labComponentSpecs(),
      ...(options.serverManaged !== undefined
        ? { serverManaged: options.serverManaged }
        : {}),
    };
    super(runtimeOptions);
  }
}
