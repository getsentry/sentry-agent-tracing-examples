import { DurableObject } from "cloudflare:workers";
import type { AgentRunResult } from "./agent-proto.ts";
import type { ProtoEnv } from "./proto-env.ts";

/** How long a pending command waits before the alarm sends it again. */
const RETRY_AFTER_MS = 5_000;

export interface CommandRecord {
  readonly commandId: string;
  readonly prompt: string;
  readonly status: "pending" | "done";
  /** How many times this object sent the command to the agent. */
  readonly sends: number;
  /** What sent it the last time: a request, or the alarm after a restart. */
  readonly lastSentBy?: "request" | "alarm";
  readonly result?: AgentRunResult;
}

export interface WebhookDelivery {
  readonly receivedAt: string;
  readonly resource: string | null;
  readonly body: string;
}

export interface CommandInput {
  readonly commandId: string;
  readonly prompt: string;
}

/**
 * Prototype P1's ticket: saves a command and its retry alarm in one transaction, then sends it to
 * the ticket's agent. The alarm resends anything still pending, so a crash between the commit and
 * the send loses nothing.
 */
export class TicketProto extends DurableObject<ProtoEnv> {
  ticketKey(): string {
    const name = this.ctx.id.name;
    if (!name) {
      throw new Error("TicketProto must be addressed by name (the ticket key)");
    }
    return name;
  }

  /** Saves the command with its alarm if it is new, then sends it. A finished command is returned as stored. */
  async runCommand(input: CommandInput): Promise<CommandRecord> {
    const existing = await this.ctx.storage.get<CommandRecord>(commandKey(input.commandId));
    if (existing?.status === "done") {
      return existing;
    }
    if (!existing) {
      await this.#savePending(input);
    }
    return this.#send(input.commandId, "request");
  }

  /**
   * Saves the command with its alarm, then resets the object before anything is sent. With
   * `durable`, it first waits until the commit is on disk; without it, the reset can land before
   * the write is flushed, and the command and its alarm are dropped together.
   */
  async crashAfterCommit(input: CommandInput, durable: boolean): Promise<never> {
    await this.#savePending(input);
    if (durable) {
      await this.ctx.storage.sync();
    }
    this.ctx.abort("P1: reset right after the commit, before the command was sent");
    throw new Error("unreachable: ctx.abort() resets the object");
  }

  /** Reads stored state only; it never sends a command or touches the alarm. */
  async status(): Promise<{ ticketKey: string; alarm: number | null; commands: CommandRecord[] }> {
    const commands = await this.ctx.storage.list<CommandRecord>({ prefix: "command:" });
    return {
      ticketKey: this.ticketKey(),
      alarm: await this.ctx.storage.getAlarm(),
      commands: [...commands.values()],
    };
  }

  /** Keeps the newest 50 Sentry webhook deliveries, for the regression question in P1. */
  async recordDelivery(delivery: WebhookDelivery): Promise<void> {
    const deliveries = (await this.ctx.storage.get<WebhookDelivery[]>("deliveries")) ?? [];
    await this.ctx.storage.put("deliveries", [...deliveries, delivery].slice(-50));
  }

  async deliveries(): Promise<WebhookDelivery[]> {
    return (await this.ctx.storage.get<WebhookDelivery[]>("deliveries")) ?? [];
  }

  override async alarm(): Promise<void> {
    const commands = await this.ctx.storage.list<CommandRecord>({ prefix: "command:" });
    for (const command of commands.values()) {
      if (command.status === "pending") {
        await this.#send(command.commandId, "alarm");
      }
    }
  }

  async #savePending(input: CommandInput): Promise<void> {
    const record: CommandRecord = {
      commandId: input.commandId,
      prompt: input.prompt,
      status: "pending",
      sends: 0,
    };
    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(commandKey(input.commandId), record);
      await txn.setAlarm(Date.now() + RETRY_AFTER_MS);
    });
  }

  async #send(commandId: string, sentBy: "request" | "alarm"): Promise<CommandRecord> {
    const pending = await this.ctx.storage.get<CommandRecord>(commandKey(commandId));
    if (!pending) {
      throw new Error(`No command ${commandId}`);
    }
    const sending: CommandRecord = { ...pending, sends: pending.sends + 1, lastSentBy: sentBy };
    await this.ctx.storage.put(commandKey(commandId), sending);
    const agent = this.env.AGENT.getByName(this.ticketKey());
    const result = await agent.run({ commandId, prompt: pending.prompt });
    const done: CommandRecord = { ...sending, status: "done", result };
    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(commandKey(commandId), done);
      const all = await txn.list<CommandRecord>({ prefix: "command:" });
      if (![...all.values()].some((command) => command.status === "pending")) {
        await txn.deleteAlarm();
      }
    });
    return done;
  }
}

function commandKey(commandId: string): string {
  return `command:${commandId}`;
}
