// One Ticket Durable Object per ticket key (PRD 5.2, 9.2): the imperative shell around the
// pure ticket machine. Each event is saved with the new state, its commands and the alarm
// that sends them, in one transaction; the alarm sends the commands and saves each result
// the same way. A crash after a commit loses nothing: the alarm is part of the commit.
import { DurableObject } from "cloudflare:workers";
import type { TicketActivity } from "../core/factory-screen.ts";
import { asDeliveryId, asTicketKey, type TicketKey } from "../core/factory-types.ts";
import type { CapacityGrant } from "../machines/capacity-machine.ts";
import { ticketKeyToBranchName } from "../machines/command-id.ts";
import { intakeWebhook } from "../machines/intake.ts";
import {
  applyCommandResult,
  capacityGrantToTicketEvent,
  createTicketRecord,
  markCommandsDispatched,
  receiveTicketEvent,
  type TicketControllerStepResult,
  type TicketEvent,
  type TicketRecord,
  type TicketStateKind,
} from "../machines/ticket-machine.ts";
import type { VerifiedForgeWebhook } from "../seams/code-forge.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";
import { parseUsdToMicros } from "../core/factory-config.ts";
import { markTicket, recordDrop, recordTransition, type TicketAttributes } from "../sentry/telemetry.ts";
import type { EvidenceBundle } from "../core/factory-types.ts";
import { codeForgeOf } from "./forges.ts";
import { executeCommand, type CommandContext, type TicketNotes } from "./commands.ts";
import { ticketSourceOf } from "./sources.ts";
import { configuredStage, factoryConfig, loopOfProject, setupStateOf, stageOf, writesToSource } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const RECORD_KEY = "record";
const META_KEY = "meta";
const EVIDENCE_KEY = "evidence";
const TRIAGE_KEY = "triage";
/** A CI failure that arrived before the pull request opened, kept until it has. */
/** Early CI failures, one per commit: an older commit's slow check must not replace a newer one's. */
const EARLY_CI_PREFIX = "early-ci:";

/** How often the ticket asks a running agent whether it has finished. */
const AGENT_POLL_MS = 15_000;

/** The most commands one alarm sends before handing over to the next alarm. */
const MAX_COMMANDS_PER_ALARM = 20;

/** Backoff for a command that failed and may pass later: 5 s, 10 s, 20 s, 40 s, 80 s. */
function retryDelayMs(retries: number): number {
  return 5_000 * 2 ** Math.max(0, retries - 1);
}

/** What the ticket knows about its issue beyond the machine's state. */
interface TicketMeta {
  readonly activity?: readonly TicketActivity[];
  readonly projectSlug?: string;
  readonly loop?: string;
  readonly issueUrl?: string;
  readonly title?: string;
}

/** A ticket as the Factory UI and tests read it: stored state only, nothing is sent. */
export interface TicketView {
  readonly ticketKey: string;
  readonly state: TicketStateKind;
  readonly attempt: number;
  readonly stuckReason?: string;
  readonly revision: string;
  readonly targetRepo?: string;
  readonly lastPull?: string;
  readonly prNumber?: number;
  readonly spendMicros: number;
  readonly budgetMicros: number;
  readonly budgetSpentMicros: number;
  readonly phase: string;
  readonly step?: string;
  readonly pendingCommands: readonly { readonly commandId: string; readonly kind: string; readonly retries: number }[];
  readonly alarm: number | null;
  readonly meta: TicketMeta;
}

export class TicketObject extends DurableObject<FactoryWorkerEnv> {
  /** A webhook from this ticket's source. Returns once the event is saved (PRD 6.3). */
  async receive(webhook: SourceWebhook): Promise<{ readonly accepted: boolean; readonly reason?: string }> {
    const env = await configuredStage(this.env);
    const record = await this.#load();
    const source = ticketSourceOf(this.env, this.#key());
    const decision = intakeWebhook({
      setupState: setupStateOf(env),
      stage: stageOf(this.env),
      configuredProjects: source.projects,
      knownTickets: { [this.#key()]: { kind: record.state.kind } },
      ticketKeyByBranch: {},
      factoryTeamSlug: this.env.FACTORY_TEAM_SLUG,
      webhook: { from: "source", payload: webhook },
    });
    if (decision.kind === "drop") {
      recordDrop(`${source.name} ${webhook.kind}`, decision.reason, { "factory.ticket_key": this.#key() });
      await this.#ensureAlarm(record);
      return { accepted: false, reason: decision.reason };
    }

    if (record.state.kind === "none") {
      await this.#saveMeta({
        projectSlug: webhook.projectSlug,
        loop: loopOfProject(webhook.projectSlug),
        ...("issueUrl" in webhook ? { issueUrl: webhook.issueUrl } : {}),
        ...("title" in webhook ? { title: webhook.title } : {}),
      });
    }
    const step = receiveTicketEvent(record, decision.event, decision.deliveryId);
    if (step.duplicateDelivery) {
      recordDrop(`${source.name} ${webhook.kind}`, "duplicate_delivery", { "factory.ticket_key": this.#key() });
      await this.#ensureAlarm(record);
      return { accepted: false, reason: "duplicate_delivery" };
    }
    await this.#commit(step, decision.event.kind, decision.deliveryId);
    return { accepted: true };
  }

  /** A pull request or CI webhook for this ticket's branch. Returns once the event is saved. */
  async receiveForge(webhook: VerifiedForgeWebhook): Promise<void> {
    const env = await configuredStage(this.env);
    const record = await this.#load();
    const key = this.#key();
    const { kind, targetRepo } = record.state;
    const decision = intakeWebhook({
      setupState: setupStateOf(env),
      stage: stageOf(this.env),
      configuredProjects: [],
      knownTickets: { [key]: { kind, ...(targetRepo ? { repo: targetRepo } : {}) } },
      ticketKeyByBranch: { [ticketKeyToBranchName(stageOf(this.env), key)]: key },
      webhook: { from: "forge", payload: webhook },
    });
    const step =
      decision.kind === "deliver" ? receiveTicketEvent(record, decision.event, decision.deliveryId) : undefined;
    if (decision.kind === "drop" || !step || step.duplicateDelivery) {
      const reason = decision.kind === "drop" ? decision.reason : "duplicate_delivery";
      recordDrop(`forge ${webhook.kind}`, reason, { "factory.ticket_key": key });
      await this.#ensureAlarm(record);
      return;
    }
    // The branch is pushed before its review, so a check can fail before the ticket has a pull
    // request; the machine has no use for that yet.
    if (decision.event.kind === "ci_failed" && kind !== "pr_open") {
      await this.ctx.storage.put(`${EARLY_CI_PREFIX}${decision.event.headSha}`, decision.event);
    }
    await this.#commit(step, decision.event.kind, decision.deliveryId);
  }

  /** Capacity granted a request this ticket made. Capacity may tell twice; the second is dropped. */
  async capacityGranted(grant: CapacityGrant): Promise<void> {
    const record = await this.#load();
    const event = capacityGrantToTicketEvent({ kind: "notify_capacity_granted", grant });
    // Keyed like a webhook delivery, so a repeated grant is dropped instead of reconciled.
    const step = receiveTicketEvent(record, event, asDeliveryId(`grant:${grant.requestId}`));
    if (step.duplicateDelivery) {
      await this.#ensureAlarm(record);
      return;
    }
    await this.#commit(step, "capacity_granted");
  }

  /** An old tab or a double submit must never authorize a later budget or abandon a new attempt. */
  async control(revision: string, action: "resume" | "ignore", hint?: string): Promise<boolean> {
    const record = await this.#load();
    if (record.state.kind !== "stuck" || revision !== revisionOf(record)) return false;
    const event: TicketEvent = action === "resume" ? { kind: "assigned", comment: hint } : { kind: "issue_ignored" };
    const id = asDeliveryId(`operator:${revision}:${action}`);
    const step = receiveTicketEvent(record, event, id);
    if (!step.applied || step.duplicateDelivery) return false;
    await this.#commit(step, action, id);
    return true;
  }

  /** Stored state only; it never sends a command or touches the alarm. */
  async view(): Promise<TicketView> {
    const record = await this.#load();
    return {
      ticketKey: this.#key(),
      state: record.state.kind,
      attempt: record.state.attempt,
      revision: revisionOf(record),
      targetRepo: record.state.targetRepo,
      lastPull: record.state.retiredPrKeys?.at(-1),
      ...(record.state.stuckReason ? { stuckReason: record.state.stuckReason } : {}),
      ...(record.state.prNumber !== undefined ? { prNumber: record.state.prNumber } : {}),
      spendMicros: record.totalSpendMicros,
      budgetMicros: record.state.budgetLimitMicros,
      budgetSpentMicros: record.state.budgetSpentMicros,
      phase: record.state.resumeState ?? record.state.kind,
      step: record.state.stoppedAt?.kind ?? record.state.fixLoop?.kind,
      pendingCommands: record.pendingCommands.map((entry) => ({
        commandId: entry.command.commandId,
        kind: entry.command.kind,
        retries: entry.retries,
      })),
      alarm: await this.ctx.storage.getAlarm(),
      meta: (await this.ctx.storage.get<TicketMeta>(META_KEY)) ?? {},
    };
  }

  /** Sends every pending command, saving each result with the transition it causes. */
  override async alarm(): Promise<void> {
    const tried = new Set<string>();
    let agentRunning = false;
    for (let sent = 0; sent < MAX_COMMANDS_PER_ALARM; sent++) {
      const record = await this.#load();
      const entry = record.pendingCommands.find((pending) => !tried.has(pending.command.commandId));
      if (!entry) {
        break;
      }
      const { commandId } = entry.command;
      tried.add(commandId);
      await this.ctx.storage.put(RECORD_KEY, markCommandsDispatched(record, [commandId]));

      const result = await executeCommand(entry.command, await this.#commandContext(record));
      if (result.kind === "in_progress") {
        // The agent's run goes on in its own object; nothing to save until it settles.
        agentRunning = true;
        continue;
      }

      // Re-read: a webhook may have changed the ticket while the command ran.
      const step = applyCommandResult(await this.#load(), commandId, entry.attempt, result);
      if (!step.applied) {
        recordDrop(`result of ${entry.command.kind}`, step.droppedReason ?? "not_applied", {
          "factory.ticket_key": this.#key(),
          "factory.command_id": commandId,
        });
      }
      const why = "reason" in result && result.reason ? ` - ${String(result.reason).slice(0, 300)}` : "";
      const event = result.kind === "event" ? result.event.kind
        : result.kind === "ack" && result.prOpened ? "draft_opened"
        : result.kind === "ack" && entry.command.kind === "gather_evidence" ? "evidence_gathered"
        : "transition";
      await this.#commit(step, event, undefined, {
        reason: `${entry.command.kind}: ${result.kind}${why}`, run: result.run,
      });
      if (entry.command.kind === "open_pr" && result.kind === "ack") {
        await this.#deliverEarlyCi();
      }
    }
    await this.#scheduleAfterAlarm(agentRunning);
  }

  /** Hands the ticket the CI failure of the commit its pull request just opened with, if any. */
  async #deliverEarlyCi(): Promise<void> {
    const record = await this.#load();
    const sha = record.state.lastCommitSha;
    const event = sha
      ? await this.ctx.storage.get<Extract<TicketEvent, { kind: "ci_failed" }>>(`${EARLY_CI_PREFIX}${sha}`)
      : undefined;
    if (event) {
      const step = receiveTicketEvent(record, event, asDeliveryId(`early-ci:${event.checkSuiteId}`));
      if (!step.duplicateDelivery) {
        await this.#commit(step, event.kind, undefined, { reason: event.kind });
      }
    }
    const saved = await this.ctx.storage.list({ prefix: EARLY_CI_PREFIX });
    await this.ctx.storage.delete([...saved.keys()]);
  }

  #key(): TicketKey {
    const name = this.ctx.id.name;
    if (!name) {
      throw new Error("TicketObject must be addressed by name (the ticket key)");
    }
    return asTicketKey(name);
  }

  async #load(): Promise<TicketRecord> {
    return (
      (await this.ctx.storage.get<TicketRecord>(RECORD_KEY)) ??
      createTicketRecord(this.#key(), { budgetLimitMicros: parseUsdToMicros(factoryConfig.rules.ticketBudget) })
    );
  }

  async #saveMeta(update: TicketMeta): Promise<void> {
    const meta = (await this.ctx.storage.get<TicketMeta>(META_KEY)) ?? {};
    await this.ctx.storage.put(META_KEY, { ...meta, ...update });
  }

  /**
   * Saves a step and, in the same transaction, the alarm that sends its commands (PRD 6.7).
   * Outside an alarm the alarm is set to now. Inside one it's set to the retry time, so work
   * saved here still runs if the object stops before the loop ends; `#scheduleAfterAlarm`
   * then sets the real next wake-up.
   */
  async #commit(
    step: TicketControllerStepResult,
    event: TicketEvent["kind"] | "draft_opened" | "resume" | "ignore" | "transition",
    deliveryId?: string,
    alarm?: { readonly reason: string; readonly run?: TicketActivity["run"] },
  ): Promise<void> {
    const transition = step.transition?.from !== step.transition?.to ? step.transition : undefined;
    const meta = await this.ctx.storage.transaction(async (txn) => {
      await txn.put(RECORD_KEY, step.record);
      if (step.record.pendingCommands.length > 0) {
        await txn.setAlarm(alarm ? nextRetryAt(step.record) : Date.now());
      }
      const saved = (await txn.get<TicketMeta>(META_KEY)) ?? {};
      // Keep only the event and public run fields. Agent text, command errors and hints stay private.
      if (step.applied && (transition || alarm?.run || (alarm && event !== "transition"))) {
        const run = alarm?.run;
        const entry: TicketActivity = {
          ...(run ? { run: {
            id: run.id, role: run.role, model: run.model, provider: run.provider, version: run.version,
            outcome: run.outcome, costMicros: run.costMicros, round: run.round, startedAt: run.startedAt,
            finishedAt: run.finishedAt, startCommit: run.startCommit, commit: run.commit,
          } } : {}),
          at: Date.now(),
          attempt: step.record.state.attempt,
          event,
          state: step.record.state.kind,
          spendMicros: step.record.totalSpendMicros,
        };
        // A flurry of capacity events should not evict the runs that explain the spend.
        // Older settlements remain on the agent, outside the board's polling response.
        const history = [entry, ...(saved.activity ?? [])];
        let runs = 0;
        const activity = history.filter((item, index) => item.run ? ++runs <= 20 : index < 20);
        await txn.put(META_KEY, { ...saved, activity });
      }
      return saved;
    });
    const ticket = this.#attributes(step.record, meta, deliveryId);
    if (transition) {
      recordTransition(ticket, transition.from, alarm?.reason ?? event);
    } else {
      markTicket(ticket);
    }
  }

  async #ensureAlarm(record: TicketRecord): Promise<void> {
    // Every call re-arms the alarm while work is pending, as a second guard (PRD 6.7).
    if (record.pendingCommands.length > 0 && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now());
    }
  }

  async #scheduleAfterAlarm(agentRunning: boolean): Promise<void> {
    const record = await this.#load();
    if (record.pendingCommands.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const retryAt = nextRetryAt(record);
    await this.ctx.storage.setAlarm(agentRunning ? Math.min(retryAt, Date.now() + AGENT_POLL_MS) : retryAt);
  }

  async #commandContext(record: TicketRecord): Promise<CommandContext> {
    const key = this.#key();
    const meta = (await this.ctx.storage.get<TicketMeta>(META_KEY)) ?? {};
    const env = await configuredStage(this.env);
    const loop = meta.loop ? factoryConfig.loops[meta.loop] : undefined;
    return {
      ticketKey: key,
      stage: stageOf(this.env),
      capacity: this.env.CAPACITY.getByName("capacity"),
      source: ticketSourceOf(env, key),
      writesToSource: writesToSource(this.env),
      forge: codeForgeOf(env),
      factoryTeamSlug: this.env.FACTORY_TEAM_SLUG,
      repos: loop?.forge.repos ?? [],
      ...(record.state.targetRepo ? { targetRepo: record.state.targetRepo } : {}),
      hasBranch: record.state.hasBranch,
      ...(record.state.lastCommitSha ? { lastCommitSha: record.state.lastCommitSha } : {}),
      notes: this.#notes(),
      agents: {
        triager: this.env.TRIAGER.getByName(key),
        fixer: this.env.FIXER.getByName(key),
        reviewer: this.env.REVIEWER.getByName(key),
      },
      sandbox: this.env.SANDBOX.getByName(key),
    };
  }

  #notes(): TicketNotes {
    const storage = this.ctx.storage;
    return {
      evidence: () => storage.get<EvidenceBundle>(EVIDENCE_KEY),
      saveEvidence: (evidence) => storage.put(EVIDENCE_KEY, evidence),
      triage: () => storage.get<string>(TRIAGE_KEY),
      saveTriage: (summary) => storage.put(TRIAGE_KEY, summary),
    };
  }

  #attributes(record: TicketRecord, meta: TicketMeta, deliveryId?: string): TicketAttributes {
    return {
      ticketKey: this.#key(),
      attempt: record.state.attempt,
      state: record.state.kind,
      spendMicros: record.totalSpendMicros,
      ...(meta.loop ? { loop: meta.loop } : {}),
      ...(record.state.targetRepo ? { repo: record.state.targetRepo } : {}),
      ...(deliveryId ?? record.state.triggerDeliveryId
        ? { deliveryId: deliveryId ?? record.state.triggerDeliveryId }
        : {}),
    };
  }
}

function revisionOf(record: TicketRecord): string {
  return `${record.state.attempt}-${record.state.commandSeq}`;
}

function nextRetryAt(record: TicketRecord): number {
  const retries = Math.max(...record.pendingCommands.map((entry) => entry.retries));
  return Date.now() + retryDelayMs(retries);
}
