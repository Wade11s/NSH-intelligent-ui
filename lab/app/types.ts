/** Shared lab host types (SPEC §8.2, §3.9). */

import type { Diagnostic, FinishReason } from "nsh-intelligent-ui";

export type LabMode = "gateway" | "direct";

export type LabView = "showcase" | "chat";

export type ScenarioCategory =
  | "core"
  | "conversation"
  | "form"
  | "domain"
  | "failure";

export interface LabScenarioFault {
  abortAt?: number;
  abortMode?: "clean" | "hard";
  chunk?: number;
  jitter?: number;
  burst?: number;
  maxTokens?: number;
}

export interface LabScenario {
  /** Stable scenario id used by tests, sidebar and direct demo lookup. */
  id: string;
  /** Short human title shown in the sidebar. */
  title: string;
  category: ScenarioCategory;
  /** One-line description shown under the title. */
  description: string;
  /** Golden prompt placed in the composer when the scenario is selected. */
  prompt: string;
  /** Optional extra system guidance for gateway mode. */
  systemHint?: string;
  /** Gateway fault injection passed in the POST /answer body. */
  fault?: LabScenarioFault;
  /** Deterministic IUI Markdown streamed in Direct mode. */
  demoResponse: string;
  /** Deterministic reasoning buffer streamed in Direct mode. */
  demoReasoning?: string;
  /** Expected checkAnswer diagnostics for intentional failure demos. */
  expectedDiagnosticCodes?: string[];
}

export type MessageRole = "user" | "assistant";

export type MessageStatus = "streaming" | "done" | "aborted" | "error";

export interface ChatMessage {
  id: string;
  role: MessageRole;
  /** User prompt text, or the final raw assistant markdown snapshot. */
  text: string;
  createdAt: number;
  scenarioId?: string;
  /** Mode used when this assistant answer was created (gateway vs direct). */
  mode?: LabMode;
  /** Assistant lifecycle fields. */
  status?: MessageStatus;
  finishReason?: FinishReason;
  compacted?: boolean;
  error?: string;
  traceId?: string;
}

export interface CompactedAnswer {
  text: string;
  reasoning: string;
  diagnostics: Diagnostic[];
  traceId?: string;
  finishReason?: FinishReason;
}

export interface TraceInfo {
  status: "loading" | "ready" | "error";
  trace?: GatewayTrace;
  message?: string;
}

export interface GatewayTraceDiagnostic {
  code: string;
  severity: string;
  message: string;
}

export interface GatewayTraceStats {
  valid?: boolean;
  chars?: number;
  tags?: number;
  nodes?: number;
  plans?: number;
  logicBlocks?: number;
  logicFunctions?: number;
}

export type GatewayTraceEntry = Record<string, unknown>;

export interface GatewayTrace {
  id?: string;
  model?: string;
  stats?: GatewayTraceStats;
  diagnostics: GatewayTraceDiagnostic[];
  frames?: number;
  /** Timed trace entries (Frame records + trace.diagnostics) for replay metrics. */
  entries?: GatewayTraceEntry[];
}

export interface LogicFunctionInfo {
  name: string;
  params: number;
  nodes: number;
}

export interface LogicSummary {
  blocks: number;
  functions: LogicFunctionInfo[];
  compileErrors: string[];
}

export interface StateEntry {
  key: string;
  value: string;
}

export interface PlanSummaryEntry {
  key: string;
  name: string;
  kind: string;
}
