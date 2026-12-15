// One Ticket Durable Object per ticket key (PRD 5.2, 9.2): the imperative shell around the
// pure ticket machine. Each event is saved with the new state, its commands and the alarm
// that sends them, in one transaction; the alarm sends the commands and saves each result
// the same way. A crash after a commit loses nothing: the alarm is part of the commit.
import { isDeepStrictEqual } from "node:util";

import { DurableObject } from "cloudflare:workers";

import { pagination } from "../../factory.config.ts";
import { parseUsdToMicros } from "../core/factory-config.ts";
import type { ActivityPage, TicketActivity } from "../core/factory-screen.ts";
import { asDeliveryId, asTicketKey } from "../core/factory-types.ts";
import type { EvidenceBundle, TicketKey } from "../core/factory-types.ts";
import type { MonitorReading } from "../core/monitor.ts";
import {
  needsAcknowledgment,
  verify,
  watchRelease,
} from "../core/production.ts";
import type { Verification } from "../core/production.ts";
import type { TicketControl } from "../core/ticket-control.ts";
import type { CapacityGrant } from "../machines/capacity-machine.ts";
import { ticketKeyToBranchName } from "../machines/command-id.ts";
import type { FixLoopGoal } from "../machines/fix-loop-machine.ts";
import { intakeWebhook } from "../machines/intake.ts";
import { decide } from "../machines/ticket-history.ts";
import type { TicketInput } from "../machines/ticket-history.ts";
import {
  capacityGrantToTicketEvent,
  createTicketRecord,
  markCommandsDispatched,
} from "../machines/ticket-machine.ts";
import type {
  TicketEvent,
  TicketRecord,
  TicketStateKind,
} from "../machines/ticket-machine.ts";
import type { VerifiedForgeWebhook } from "../seams/code-forge.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";
import {
  markTicket,
  recordDrop,
  recordTransition,
} from "../sentry/telemetry.ts";
import type { TicketAttributes } from "../sentry/telemetry.ts";
import { executeCommand } from "./commands.ts";
import type { CommandContext, TicketNotes } from "./commands.ts";
import { codeForgeNamed } from "./forges.ts";
import {
  dispatchReactions,
  enqueueReactions,
  reactionState,
} from "./reactions.ts";
import { ticketSourceOf } from "./sources.ts";
import {
  configuredStage,
  extensionContext,
  factoryConfig,
  sentryApiOf,
  loopOfProject,
  setupStateOf,
  stageOf,
  writesToSource,
} from "./stage.ts";
import { appendDecision, RECORD_KEY, replayHistory } from "./ticket-journal.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

function stepFor(
  before: TicketRecord,
  input: Exclude<TicketInput, { kind: "dispatch" }>
) {
  return { ...decide(before, input), before, input };
}

const META_KEY = "meta";
const activityKey = (sequence: number) =>
  "activity:" + sequence.toString().padStart(12, "0");
const EVIDENCE_KEY = "evidence";
const TRIAGE_KEY = "triage";
/** Early CI failures, one per commit: an older commit's slow check must not replace a newer one's. */
const EARLY_CI_PREFIX = "early-ci:";

/** How often the ticket asks a running agent whether it has finished. */
const AGENT_POLL_MS = 15_000;

/** The most commands one alarm sends before handing over to the next alarm. */
const MAX_COMMANDS_PER_ALARM = 20;

/** Backoff for a command that failed and may pass later: 5 s, 10 s, 20 s, 40 s, 80 s. */
function retryDelayMs(retries: number): number {
  return 5000 * 2 ** Math.max(0, retries - 1);
}

/** What the ticket knows about its issue beyond the machine's state. */
interface TicketMeta {
  readonly verification?: Verification;
  readonly monitor?: MonitorReading;
  readonly missing?: readonly string[];
  readonly activityCount?: number;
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
  readonly goal?: FixLoopGoal;
  readonly step?: string;
  readonly pendingCommands: readonly {
    readonly commandId: string;
    readonly kind: string;
    readonly retries: number;
  }[];
  readonly alarm: number | null;
  readonly meta: TicketMeta;
}

export class TicketObject extends DurableObject<FactoryWorkerEnv> {
  /** A webhook from this ticket's source. Returns once the event is saved (PRD 6.3). */
  async receive(
    webhook: SourceWebhook
  ): Promise<{ readonly accepted: boolean; readonly reason?: string }> {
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
      recordDrop(`${source.name} ${webhook.kind}`, decision.reason, {
        "factory.ticket_key": this.#key(),
      });
      await this.#ensureAlarm(record);
      return { accepted: false, reason: decision.reason };
    }

    if (record.state.kind === "none") {
      await this.#saveMeta({
        projectSlug: webhook.projectSlug,
        loop: loopOfProject(webhook.projectSlug, source.name),
        ...("issueUrl" in webhook ? { issueUrl: webhook.issueUrl } : {}),
        ...("title" in webhook ? { title: webhook.title } : {}),
      });
    }
    const step = stepFor(record, {
      kind: "delivery",
      event: decision.event,
      deliveryId: decision.deliveryId,
    });
    if (step.duplicateDelivery) {
      recordDrop(`${source.name} ${webhook.kind}`, "duplicate_delivery", {
        "factory.ticket_key": this.#key(),
      });
      await this.#ensureAlarm(record);
      return { accepted: false, reason: "duplicate_delivery" };
    }
    await this.#commit(step, decision.event.kind, decision.deliveryId);
    return { accepted: true };
  }

  /** A pull request or CI webhook for this ticket's branch. Returns once the event is saved. */
  async receiveForge(
    webhook: VerifiedForgeWebhook,
    sender: string
  ): Promise<void> {
    const meta = await this.ctx.storage.get<TicketMeta>(META_KEY);
    const forge = meta?.loop
      ? factoryConfig.loops[meta.loop]?.forge
      : undefined;
    if (sender !== (forge?.kind === "custom" ? forge.name : "github")) {
      return;
    }
    const env = await configuredStage(this.env);
    const record = await this.#load();
    const key = this.#key();
    const { kind, targetRepo } = record.state;
    const decision = intakeWebhook({
      setupState: setupStateOf(env),
      stage: stageOf(this.env),
      configuredProjects: [],
      knownTickets: {
        [key]: { kind, ...(targetRepo ? { repo: targetRepo } : {}) },
      },
      ticketKeyByBranch: {
        [ticketKeyToBranchName(stageOf(this.env), key)]: key,
      },
      webhook: { from: "forge", payload: webhook },
    });
    const step =
      decision.kind === "deliver"
        ? stepFor(record, {
            kind: "delivery",
            event: decision.event,
            deliveryId: decision.deliveryId,
          })
        : undefined;
    if (decision.kind === "drop" || !step || step.duplicateDelivery) {
      const reason =
        decision.kind === "drop" ? decision.reason : "duplicate_delivery";
      recordDrop(`forge ${webhook.kind}`, reason, {
        "factory.ticket_key": key,
      });
      await this.#ensureAlarm(record);
      return;
    }
    // The branch is pushed before its review, so a check can fail before the ticket has a pull
    // request; the machine has no use for that yet.
    if (decision.event.kind === "ci_failed" && kind !== "pr_open") {
      await this.ctx.storage.put(
        `${EARLY_CI_PREFIX}${decision.event.headSha}`,
        decision.event
      );
    }
    await this.#commit(step, decision.event.kind, decision.deliveryId);
  }

  /** Capacity granted a request this ticket made. Capacity may tell twice; the second is dropped. */
  async capacityGranted(grant: CapacityGrant): Promise<void> {
    const record = await this.#load();
    const event = capacityGrantToTicketEvent({
      kind: "notify_capacity_granted",
      grant,
    });
    // Keyed like a webhook delivery, so a repeated grant is dropped instead of reconciled.
    const step = stepFor(record, {
      kind: "delivery",
      event,
      deliveryId: asDeliveryId(`grant:${grant.requestId}`),
    });
    if (step.duplicateDelivery) {
      await this.#ensureAlarm(record);
      return;
    }
    await this.#commit(step, "capacity_granted");
  }

  /** An old tab or a double submit must never authorize a later budget or abandon a new attempt. */
  async control(command: TicketControl): Promise<boolean> {
    const { action, ticket, revision } = command;
    if (ticket !== this.#key()) {
      return false;
    }
    if (action === "acknowledge") {
      return this.ctx.storage.transaction(async (txn) => {
        const record = await txn.get<TicketRecord>(RECORD_KEY);
        const meta = await txn.get<TicketMeta>(META_KEY);
        if (
          !record ||
          revision !== revisionOf(record) ||
          !meta?.verification ||
          !needsAcknowledgment(meta.verification)
        ) {
          return false;
        }
        await txn.put(META_KEY, {
          ...meta,
          verification: { ...meta.verification, acknowledgedAt: Date.now() },
        });
        return true;
      });
    }
    const record = await this.#load();
    if (record.state.kind !== "stuck" || revision !== revisionOf(record)) {
      return false;
    }
    const event: TicketEvent =
      action === "resume"
        ? { kind: "assigned", comment: command.hint }
        : { kind: "issue_ignored" };
    const id = asDeliveryId(`operator:${revision}:${action}`);
    const step = stepFor(record, { kind: "delivery", event, deliveryId: id });
    if (!step.applied || step.duplicateDelivery) {
      return false;
    }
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
      ...(record.state.stuckReason
        ? { stuckReason: record.state.stuckReason }
        : {}),
      ...(record.state.prNumber !== undefined
        ? { prNumber: record.state.prNumber }
        : {}),
      spendMicros: record.totalSpendMicros,
      budgetMicros: record.state.budgetLimitMicros,
      budgetSpentMicros: record.state.budgetSpentMicros,
      goal: record.state.triageVerdict,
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

  /** Internal diagnostic for a settled ticket. No raw history is returned to the caller. */
  async matchesReplay(): Promise<boolean> {
    const saved = await this.ctx.storage.get<TicketRecord>(RECORD_KEY);
    return (
      !!saved && isDeepStrictEqual(saved, await replayHistory(this.ctx.storage))
    );
  }

  /** Only public activity is paged. Sequence numbers stay stable as new events arrive. */
  async activityBefore(before: number): Promise<ActivityPage> {
    const page = await this.ctx.storage.list<TicketActivity>({
      prefix: "activity:",
      end: activityKey(before),
      reverse: true,
      limit: 20,
    });
    const entries = [...page.values()];
    return {
      entries,
      before:
        before > entries.length + 1 && entries.length
          ? before - entries.length
          : undefined,
    };
  }

  /** Read completed runs without exposing the private journal, hints or evidence. */
  async runsSince(since: number) {
    const runs: NonNullable<TicketActivity["run"]>[] = [];
    const meta = await this.ctx.storage.get<TicketMeta>(META_KEY);
    if (meta?.activityCount === undefined) {
      return (
        meta?.activity?.flatMap((entry) =>
          entry.at >= since && entry.run ? [entry.run] : []
        ) ?? []
      );
    }
    let before = meta.activityCount + 1;
    while (before > 1) {
      const page = await this.activityBefore(before);
      for (const entry of page.entries) {
        if (entry.at < since) {
          return runs;
        }
        if (entry.run) {
          runs.push(entry.run);
        }
      }
      before = page.before ?? 0;
    }
    return runs;
  }

  /** Sends every pending command, saving each result with the transition it causes. */
  override async alarm(): Promise<void> {
    const tried = new Set<string>();
    let agentRunning = false;
    for (let sent = 0; sent < MAX_COMMANDS_PER_ALARM; sent++) {
      const record = await this.#load();
      const entry = record.pendingCommands.find(
        (pending) => !tried.has(pending.command.commandId)
      );
      if (!entry) {
        break;
      }
      const { commandId } = entry.command;
      tried.add(commandId);
      // Polls of a running agent have already recorded this dispatch.
      if (!entry.dispatched) {
        await this.ctx.storage.transaction((txn) =>
          appendDecision(
            txn,
            record,
            { kind: "dispatch", commandId },
            markCommandsDispatched(record, [commandId])
          )
        );
      }

      const result = await executeCommand(
        entry.command,
        await this.#commandContext(record)
      );
      if (result.kind === "in_progress") {
        // The agent's run goes on in its own object; nothing to save until it settles.
        agentRunning = true;
        continue;
      }

      // Re-read: a webhook may have changed the ticket while the command ran.
      const { run, ...outcome } = result;
      const step = stepFor(await this.#load(), {
        kind: "result",
        commandId,
        attempt: entry.attempt,
        result: outcome,
      });
      if (!step.applied) {
        recordDrop(
          `result of ${entry.command.kind}`,
          step.droppedReason ?? "not_applied",
          {
            "factory.ticket_key": this.#key(),
            "factory.command_id": commandId,
          }
        );
      }
      const why =
        "reason" in result && result.reason
          ? ` - ${String(result.reason).slice(0, 300)}`
          : "";
      const event =
        result.kind === "event"
          ? result.event.kind
          : result.kind === "ack" && result.prOpened
            ? "draft_opened"
            : result.kind === "ack" && entry.command.kind === "gather_evidence"
              ? "evidence_gathered"
              : "transition";
      await this.#commit(step, event, undefined, {
        reason: `${entry.command.kind}: ${result.kind}${why}`,
        run,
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
      ? await this.ctx.storage.get<Extract<TicketEvent, { kind: "ci_failed" }>>(
          `${EARLY_CI_PREFIX}${sha}`
        )
      : undefined;
    if (event) {
      const step = stepFor(record, {
        kind: "delivery",
        event,
        deliveryId: asDeliveryId(`early-ci:${event.checkSuiteId}`),
      });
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
      throw new Error(
        "TicketObject must be addressed by name (the ticket key)"
      );
    }
    return asTicketKey(name);
  }

  async #load(): Promise<TicketRecord> {
    return (
      (await this.ctx.storage.get<TicketRecord>(RECORD_KEY)) ??
      createTicketRecord(this.#key(), {
        budgetLimitMicros: parseUsdToMicros(factoryConfig.rules.ticketBudget),
      })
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
    step: ReturnType<typeof stepFor>,
    event:
      | TicketEvent["kind"]
      | "draft_opened"
      | "resume"
      | "ignore"
      | "transition",
    deliveryId?: string,
    alarm?: { readonly reason: string; readonly run?: TicketActivity["run"] }
  ): Promise<void> {
    const transition =
      step.transition?.from !== step.transition?.to
        ? step.transition
        : undefined;
    const meta = await this.ctx.storage.transaction(async (txn) => {
      if (step.applied) {
        await appendDecision(txn, step.before, step.input, step.record);
      }
      if (step.record.pendingCommands.length > 0) {
        await txn.setAlarm(alarm ? nextRetryAt(step.record) : Date.now());
      }
      const saved = (await txn.get<TicketMeta>(META_KEY)) ?? {};
      // Keep only the event and public run fields. Agent text, command errors and hints stay private.
      if (
        step.applied &&
        (transition || alarm?.run || (alarm && event !== "transition"))
      ) {
        const run = alarm?.run;
        const entry: TicketActivity = {
          ...(run
            ? {
                run: {
                  id: run.id,
                  role: run.role,
                  model: run.model,
                  provider: run.provider,
                  version: run.version,
                  outcome: run.outcome,
                  costMicros: run.costMicros,
                  round: run.round,
                  startedAt: run.startedAt,
                  finishedAt: run.finishedAt,
                  startCommit: run.startCommit,
                  commit: run.commit,
                },
              }
            : {}),
          at: Date.now(),
          attempt: step.record.state.attempt,
          event,
          state: step.record.state.kind,
          spendMicros: step.record.totalSpendMicros,
        };
        // Seed older objects with the public entries that survived the old rolling limit.
        const recent = saved.activity ?? [];
        let count = saved.activityCount ?? 0;
        if (saved.activityCount === undefined) {
          for (const old of [...recent].reverse()) {
            await txn.put(activityKey(++count), old);
          }
        }
        await txn.put(activityKey(++count), entry);
        const activity = [entry, ...recent].slice(0, 20);
        const evidence =
          event === "evidence_gathered"
            ? await txn.get<EvidenceBundle>(EVIDENCE_KEY)
            : undefined;
        const reset =
          step.before.state.attempt !== step.record.state.attempt || !!evidence;
        const monitor = reset ? evidence?.monitor?.reading : saved.monitor;
        const missing = reset
          ? evidence?.missingSignals.filter((s) =>
              ["trace", "logs", "trend"].includes(s)
            )
          : saved.missing;
        let verification = reset ? undefined : saved.verification;
        const input = step.input;
        const merge =
          input.kind === "delivery" && input.event.kind === "pr_merged"
            ? input.event
            : input.kind === "result" &&
                input.result.kind === "reconcile_snapshot"
              ? input.result.snapshot
              : undefined;
        const sha = merge?.mergeCommitSha;
        if (
          sha &&
          /^[a-f0-9]{40}$/.test(sha) &&
          step.before.state.triageVerdict === "fix" &&
          !verification &&
          saved.projectSlug === pagination.project &&
          step.before.state.targetRepo === pagination.repo &&
          stageOf(this.env) === "prod" &&
          transition &&
          ["merged", "resolved"].includes(transition.to)
        ) {
          // A delayed webhook or reconciliation can arrive after the first requests.
          const mergedAt = Date.parse(merge?.mergedAt ?? "");
          verification = watchRelease(
            sha,
            Number.isFinite(mergedAt) ? mergedAt : entry.at
          );
          if (!step.record.pendingCommands.length) {
            await txn.setAlarm(verification.nextCheck!);
          }
        }
        const from = reactionState(step.before.state);
        const to = reactionState(step.record.state);
        if (from !== to && saved.loop) {
          await enqueueReactions(
            txn,
            saved.loop,
            stageOf(this.env),
            {
              ticketKey: this.#key(),
              from,
              to,
              attempt: entry.attempt,
              repo: step.record.state.targetRepo,
              prNumber: step.record.state.prNumber,
            },
            count,
            !step.record.pendingCommands.length
          );
        }
        await txn.put(META_KEY, {
          ...saved,
          activity,
          activityCount: count,
          monitor,
          missing,
          verification,
        });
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
    if (
      record.pendingCommands.length > 0 &&
      (await this.ctx.storage.getAlarm()) === null
    ) {
      await this.ctx.storage.setAlarm(Date.now());
    }
  }

  // The release check has no authority to change a ticket, grant spend or resolve an issue.
  async #observeRelease() {
    const saved = (await this.ctx.storage.get<TicketMeta>(META_KEY))
      ?.verification;
    if (!saved?.nextCheck) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (saved.nextCheck > Date.now()) {
      await this.ctx.storage.setAlarm(saved.nextCheck);
      return;
    }
    const api = sentryApiOf(await configuredStage(this.env));
    const rows = await api
      .pageCounts(pagination, saved.release, saved.startedAt)
      .catch(() => undefined);
    const check = verify(saved, rows, Date.now());
    await this.ctx.storage.transaction(async (txn) => {
      const meta = await txn.get<TicketMeta>(META_KEY);
      // A regression can start another attempt while Explore is responding.
      if (meta?.verification?.startedAt !== saved.startedAt) {
        return;
      }
      await txn.put(META_KEY, { ...meta, verification: check });
      if (
        check.nextCheck &&
        !(await txn.get<TicketRecord>(RECORD_KEY))?.pendingCommands.length
      ) {
        await txn.setAlarm(check.nextCheck);
      }
    });
  }

  async #scheduleAfterAlarm(agentRunning: boolean): Promise<void> {
    const record = await this.#load();
    const idle = record.pendingCommands.length === 0;
    if (idle) {
      await this.#observeRelease();
    } else {
      const retryAt = nextRetryAt(record);
      await this.ctx.storage.setAlarm(
        agentRunning ? Math.min(retryAt, Date.now() + AGENT_POLL_MS) : retryAt
      );
    }
    await dispatchReactions(this.ctx, this.env, idle);
  }

  async #commandContext(record: TicketRecord): Promise<CommandContext> {
    const key = this.#key();
    const meta = (await this.ctx.storage.get<TicketMeta>(META_KEY)) ?? {};
    const env = await configuredStage(this.env);
    const loop = meta.loop ? factoryConfig.loops[meta.loop] : undefined;
    const context = { ...extensionContext(env), ticketKey: key };
    const sandbox =
      loop?.runner.kind === "custom"
        ? loop.runner.open(context)
        : env.SANDBOX.getByName(key);
    return {
      ...context,
      afterFix: loop?.afterFix ?? [],
      capacity: this.env.CAPACITY.getByName("capacity"),
      source: ticketSourceOf(env, key),
      writesToSource: writesToSource(this.env),
      forge: codeForgeNamed(
        env,
        loop?.forge.kind === "custom" ? loop.forge.name : "github"
      )!,
      factoryTeamSlug: this.env.FACTORY_TEAM_SLUG,
      repos: loop?.forge.repos ?? [],
      ...(record.state.targetRepo
        ? { targetRepo: record.state.targetRepo }
        : {}),
      goal: record.state.triageVerdict,
      hasBranch: record.state.hasBranch,
      ...(record.state.lastCommitSha
        ? { lastCommitSha: record.state.lastCommitSha }
        : {}),
      notes: this.#notes(),
      agents: loop?.runtime?.open({
        ...context,
        runner: sandbox,
        tools: factoryConfig.tools ?? [],
      }) ?? {
        triager: this.env.TRIAGER.getByName(key),
        fixer: this.env.FIXER.getByName(key),
        reviewer: this.env.REVIEWER.getByName(key),
      },
      sandbox,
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

  #attributes(
    record: TicketRecord,
    meta: TicketMeta,
    deliveryId?: string
  ): TicketAttributes {
    return {
      ticketKey: this.#key(),
      attempt: record.state.attempt,
      state: record.state.kind,
      spendMicros: record.totalSpendMicros,
      ...(meta.loop ? { loop: meta.loop } : {}),
      ...(record.state.targetRepo ? { repo: record.state.targetRepo } : {}),
      ...((deliveryId ?? record.state.triggerDeliveryId)
        ? { deliveryId: deliveryId ?? record.state.triggerDeliveryId }
        : {}),
    };
  }
}

function revisionOf(record: TicketRecord): string {
  return `${record.state.attempt}-${record.state.commandSeq}`;
}

function nextRetryAt(record: TicketRecord): number {
  const retries = Math.max(
    ...record.pendingCommands.map((entry) => entry.retries)
  );
  return Date.now() + retryDelayMs(retries);
}
