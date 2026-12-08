import type { CommandId, TicketKey, UsdMicros } from "../core/factory-types.ts";

/** Handle pointing to an active sandbox environment for a single ticket. */
export interface SandboxHandle {
  readonly sandboxId: string;
  readonly ticketKey: TicketKey;
  readonly branch: string;
  readonly repo: string;
}

/** Parameters for starting or resuming a ticket sandbox from the default or ticket branch. */
export interface EnsureSandboxInput {
  readonly ticketKey: TicketKey;
  readonly repo: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly cloneFrom: "default" | "ticket_branch";
  readonly commandId: CommandId;
}

/** Execution options passed when running a shell command inside a sandbox. */
export interface SandboxExecOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}

/** Captured exit code and output from running a command inside a sandbox. */
export interface SandboxExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Parameters for pushing a verified commit from a sandbox to the ticket branch. */
export interface PushBranchInput {
  readonly sandboxId: string;
  readonly repo: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly commandId: CommandId;
}

/** Final cost status polled by Capacity collect commands after a sandbox start is retired or times out. */
export interface CollectedSandboxCost {
  readonly commandId: CommandId;
  readonly finished: boolean;
  readonly costMicros: UsdMicros;
}

/** Seam interface for isolated code execution environments (default: @cloudflare/sandbox). */
export interface SandboxRunner {
  readonly name: string;
  ensureSandbox(input: EnsureSandboxInput): Promise<SandboxHandle>;
  execCommand(
    sandboxId: string,
    command: string,
    options?: SandboxExecOptions,
  ): Promise<SandboxExecResult>;
  pushBranch(input: PushBranchInput): Promise<void>;
  stopSandbox(ticketKey: TicketKey, commandId: CommandId): Promise<void>;
  collectSandboxCost(commandId: CommandId): Promise<CollectedSandboxCost>;
}
