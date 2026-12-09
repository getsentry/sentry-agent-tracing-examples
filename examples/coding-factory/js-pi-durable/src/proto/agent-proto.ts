import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { DurableObject } from "cloudflare:workers";
import { useTicketKeyAsConversationId } from "../sentry/conversation-id.ts";
import { protoModel, protoModels } from "./model.ts";
import type { ProtoEnv } from "./proto-env.ts";

export interface AgentRunInput {
  readonly commandId: string;
  readonly prompt: string;
}

export interface AgentRunResult {
  readonly commandId: string;
  /** False when pi-durable already had this command id, so nothing new was submitted. */
  readonly accepted: boolean;
  readonly status: "done" | "unanswered";
  readonly reason?: string;
  readonly text?: string;
  /** User entries in the transcript: one per submitted command, however often it was sent. */
  readonly userEntries: number;
}

/**
 * One pi-durable agent per ticket: the object is named by the ticket key, and its root session is
 * the ticket's conversation. A command id is the pi operation id, so a resent command resumes the
 * same submission instead of starting another.
 */
export class AgentProto extends DurableObject<ProtoEnv> {
  readonly registry = createRegistry();

  readonly harness = new PiHarness({
    harness: ({ storage, context, instrument }) =>
      Harness.open(
        storage,
        instrument({
          models: protoModels(this.env),
          registry: this.registry,
          conversationCreated: useTicketKeyAsConversationId(this.ticketKey()), // sentry-manual: conversation-id-hook
        }),
        context,
      ),
    defaults: { model: protoModel(this.env), maxTurns: 2 },
    agentName: "triager",
  });

  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  ticketKey(): string {
    const name = this.ctx.id.name;
    if (!name) {
      throw new Error("AgentProto must be addressed by name (the ticket key)");
    }
    return name;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const receipt = await this.harness.submit(input.prompt, { operationId: input.commandId });
    const result = await this.harness.wait(receipt.operationId);
    const messages = await this.harness.messages();
    return {
      commandId: input.commandId,
      accepted: receipt.accepted,
      status: result.status,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      ...(result.text === undefined ? {} : { text: result.text }),
      userEntries: messages.filter((entry) => entry.kind === "pi.user").length,
    };
  }
}
