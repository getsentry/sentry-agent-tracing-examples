import type { Transport, TransportEvents } from "@earendil-works/pi-env";

export interface PrepareSandboxInput {
  readonly repo: string;
  readonly branch: string;
  readonly resumeBranch: boolean;
}

/** One isolated checkout per ticket. Reopening it must preserve unpushed work. */
export interface SandboxRunner {
  prepare: (input: PrepareSandboxInput) => Promise<string>;
  prepareReview: (commitSha: string) => Promise<void>;
  patch: (commitSha: string) => Promise<string>;
  push: (commitSha: string) => Promise<boolean>;
  stop: () => Promise<void>;
}

/** Supply the pi-env daemon transport when using the built-in agents. */
export interface CustomSandbox extends SandboxRunner {
  connect?: (token: string, events: TransportEvents) => Promise<Transport>;
}
