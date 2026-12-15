import type { ExampleManifest } from "../manifest.ts";
import type { RecordedHttpCall, ScenarioCapture } from "../receiver/types.ts";
import type { SpanTree } from "./tree.ts";

export type CheckOutcomeStatus = "pass" | "fail" | "skipped" | "inconclusive";

export interface HostedOutcome {
  status: "pass" | "gap" | "inconclusive";
  detail: string;
}

export interface CheckResult {
  id: string;
  level: "required" | "pending" | "advice";
  status: CheckOutcomeStatus;
  expectedFailure: boolean;
  ledgerId?: string;
  app?: string[];
  workarounds?: string[];
  hosted?: HostedOutcome;
  hostedOnly?: boolean;
  observation?: boolean;
  detail: string;
  spanIds: string[];
  /** On a fail: the attributes or signals the check found missing, for `missing:` on expected-failures. */
  missing?: string[];
}

export interface ScenarioEvaluation {
  cell: string;
  row: string;
  scenario: string;
  mode: "emulated" | "live";
  didHappen: boolean;
  blocked: boolean;
  exitCode: number | null;
  recordedModelCalls: number;
  strictModeMisses: number;
  costUsd: number;
  checks: CheckResult[];
  unexpectedFailures: string[];
  unexpectedPasses: string[];
  inconclusiveChecks: string[];
  passed: boolean;
}

export interface ServerScrubReadback {
  checked: boolean;
  masked: boolean;
  detail: string;
}

export interface EvaluationContext {
  cell: string;
  manifest: ExampleManifest;
  scenarioName: string;
  mode: "emulated" | "live";
  capture: ScenarioCapture;
  tree: SpanTree;
  recordedCalls: RecordedHttpCall[];
  emulateCalls?: unknown[];
  evidence?: import("../evidence.ts").Evidence;
  serverScrubReadback?: ServerScrubReadback;
}
