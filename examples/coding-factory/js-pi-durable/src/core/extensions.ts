import type { z } from "zod";

import type { TicketStateKind } from "../machines/ticket-machine.ts";
import type { AgentRuntime } from "../seams/agent-runtime.ts";
import type { CodeForge, VerifiedForgeWebhook } from "../seams/code-forge.ts";
import type { CustomSandbox, SandboxRunner } from "../seams/sandbox-runner.ts";
import type { SourceWebhook, TicketSource } from "../seams/ticket-source.ts";
import type { FactoryStage, TicketKey } from "./factory-types.ts";

export interface ExtensionContext {
  readonly stage: FactoryStage;
  /** Only names explicitly listed in the factory's extensionSecrets are available. */
  secret: (name: string) => string;
}

export interface TicketContext extends ExtensionContext {
  readonly ticketKey: TicketKey;
}

export interface Step {
  readonly name: string;
  run: (
    input: TicketContext & {
      readonly commandId: string;
      readonly commitSha: string;
      patch: () => Promise<string>;
    }
  ) => Promise<{ pass: true } | { pass: false; reason: string }>;
}

/** Check the submitted commit before the machine accepts it for push and review. */
export const defineStep = (step: Step): Step => step;

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly roles: readonly ("fixer" | "reviewer")[];
  readonly args: z.ZodObject;
  execute: (args: unknown, context: TicketContext) => Promise<string>;
}

/** Parse at the call boundary, including refinements not expressible in JSON Schema. */
export const defineTool = <A extends z.ZodObject>(
  tool: Omit<Tool, "args" | "execute"> & {
    readonly args: A;
    execute: (args: z.output<A>, context: TicketContext) => Promise<string>;
  }
): Tool => ({
  ...tool,
  execute: async (args, context) =>
    await tool.execute(await tool.args.parseAsync(args), context),
});

export interface TransitionNotice extends TicketContext {
  readonly id: string;
  readonly signal: AbortSignal;
  readonly from: TicketStateKind;
  readonly to: TicketStateKind;
  readonly attempt: number;
  readonly repo?: string;
  readonly prNumber?: number;
}

export interface Reaction {
  readonly name: string;
  readonly to: TicketStateKind;
  run: (notice: TransitionNotice) => Promise<void>;
}

export const on = (
  to: TicketStateKind,
  name: string,
  run: Reaction["run"]
): Reaction => ({ to, name, run });

interface Incoming<T> {
  /** Authenticate the raw request first. Return a Response to reject or skip a delivery. */
  decode: (request: Request) => Promise<T | Response>;
}

export interface Source {
  readonly name: string;
  readonly projects: readonly string[];
  connect: (
    context: ExtensionContext
  ) => Incoming<SourceWebhook> &
    Omit<TicketSource, "receiveWebhook" | "name" | "projects">;
}

export interface Forge {
  readonly name: string;
  readonly repos: readonly string[];
  connect: (
    context: ExtensionContext
  ) => Incoming<VerifiedForgeWebhook> &
    Omit<CodeForge, "receiveWebhook" | "name">;
  pullUrl: (repo: string, number: number) => string;
}

export const defineSource = (source: Source) => ({
  ...source,
  kind: "custom" as const,
});

export const defineForge = (forge: Forge) => ({
  ...forge,
  kind: "custom" as const,
});

export const defineRunner = (
  open: (context: TicketContext) => CustomSandbox
) => ({ kind: "custom" as const, open });

export const defineAgentRuntime = (
  open: (
    context: TicketContext & {
      readonly runner: SandboxRunner;
      readonly tools: readonly Tool[];
    }
  ) => AgentRuntime
) => ({ open });
