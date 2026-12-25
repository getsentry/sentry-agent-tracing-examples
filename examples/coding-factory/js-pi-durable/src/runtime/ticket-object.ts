// One Ticket Durable Object per ticket key (PRD 5.2, 9.2): the imperative shell around the
// pure ticket machine. Each event is saved with the new state, its commands and the alarm
// that sends them, in one transaction; the alarm sends the commands and saves each result
// the same way. A crash after a commit loses nothing: the alarm is part of the commit.
import { isDeepStrictEqual } from "node:util";

import { DurableObject } from "cloudflare:workers";
import { range } from "effect/Iterable";

import { parseUsdToMicros } from "../core/factory-config.ts";
import type { ActivityPage, TicketActivity } from "../core/factory-screen.ts";
import { asDeliveryId, asTicketKey } from "../core/factory-types.ts";
import type {
  CommandId,
  EvidenceBundle,
  TicketKey,
} from "../core/factory-types.ts";
import type { MonitorReading } from "../core/monitor.ts";
import {
  needsAcknowledgment,
  verify,
  watchRelease,
} from "../core/production.ts";
import type { ReleaseCheck, Verification } from "../core/production.ts";
import { inOrder } from "../core/sequence.ts";
import { hasText } from "../core/text.ts";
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
import { traceSource } from "./trace-review.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const stepFor = (
  before: TicketRecord,
  input: Exclude<TicketInput, { kind: "dispatch" }>
) => ({ ...decide(before, input), before, input });

const META_KEY = "meta";
const activityKey = (sequence: number) =>
  `activity:${sequence.toString().padStart(12, "0")}`;
const EVIDENCE_KEY = "evidence";
const TRIAGE_KEY = "triage";
/** Early CI failures, one per commit: an older commit's slow check must not replace a newer one's. */
const EARLY_CI_PREFIX = "early-ci:";

/** How often the ticket asks a running agent whether it has finished. */
const AGENT_POLL_MS = 15_000;

/** The most commands one alarm sends before handing over to the next alarm. */
const MAX_COMMANDS_PER_ALARM = 20;

/** Backoff for a command that failed and may pass later: 5 s, 10 s, 20 s, 40 s, 80 s. */
const retryDelayMs = (retries: number): number =>
  5000 * 2 ** Math.max(0, retries - 1);

/** What the ticket knows about its issue beyond the machine's state. */
interface TicketMeta {
  readonly issueTraceId?: string;
  readonly reviewNote?: string;
  readonly verification?: Verification;
  readonly monitor?: MonitorReading;
  readonly missing?: readonly string[];
  readonly sourceWarning?: string;
  readonly activityCount?: number;
  readonly activity?: readonly TicketActivity[];
  readonly projectSlug?: string;
  readonly loop?: string;
  readonly issueUrl?: string;
  readonly title?: string;
}

const releaseCheckFor = (meta: TicketMeta, repo?: string) => {
  // Tickets opened before custom sources only stored a Sentry project.
  const name =
    meta.loop ??
    (hasText(meta.projectSlug) ? loopOfProject(meta.projectSlug) : undefined);
  const loop = hasText(name) ? factoryConfig.loops[name] : undefined;
  const check = loop?.releaseCheck;
  return check &&
    loop.source.kind === "sentry" &&
    meta.projectSlug === check.project &&
    repo === check.repo
    ? check
    : undefined;
};

const evidenceSummary = (evidence: EvidenceBundle | undefined) => ({
  issueTraceId:
    typeof evidence?.trace?.traceId === "string" &&
    /^[a-f0-9]{32}$/u.test(evidence.trace.traceId)
      ? evidence.trace.traceId
      : undefined,
  monitor: evidence?.monitor?.reading,
  missing: evidence?.missingSignals.filter((signal) =>
    ["trace", "logs", "trend"].includes(signal)
  ),
  sourceWarning: evidence?.sourceWarning,
});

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
  /** Set when an agent finishes, because a running alarm sets its own next time. */
  #agentSettled = false;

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
    let { event } = decision;
    if (event.kind === "issue_regressed") {
      const meta = await this.ctx.storage.get<TicketMeta>(META_KEY);
      if (meta?.monitor) {
        event = { ...event, previousDetection: meta.monitor.detectedAt };
      }
    }
    const step = stepFor(record, {
      kind: "delivery",
      event,
      deliveryId: decision.deliveryId,
    });
    if (step.duplicateDelivery) {
      recordDrop(`${source.name} ${webhook.kind}`, "duplicate_delivery", {
        "factory.ticket_key": this.#key(),
      });
      await this.#ensureAlarm(record);
      return { accepted: false, reason: "duplicate_delivery" };
    }
    await this.#commit(step, event.kind, decision.deliveryId);
    return { accepted: true };
  }

  /** Concurrent submissions for one trace share the first review and its budget. */
  async reviewTrace(
    projectSlug: string,
    evidence: EvidenceBundle
  ): Promise<void> {
    const key = this.#key();
    if (!key.startsWith("trace:") || key !== evidence.ticketKey) {
      throw new Error("Trace review addressed to the wrong ticket");
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      const record = await this.#load();
      if (record.state.kind !== "none") {
        return;
      }
      const deliveryId = asDeliveryId(key);
      const step = stepFor(record, {
        kind: "delivery",
        deliveryId,
        event: {
          kind: "assigned",
          title: evidence.issueTitle,
          issueUrl: evidence.issueUrl,
        },
      });
      await this.#commit(step, "assigned", deliveryId, undefined, {
        projectSlug,
        evidence,
      });
    });
  }

  /** A pull request or CI webhook for this ticket's branch. Returns once the event is saved. */
  async receiveForge(
    webhook: VerifiedForgeWebhook,
    sender: string
  ): Promise<void> {
    const meta = await this.ctx.storage.get<TicketMeta>(META_KEY);
    const forge = hasText(meta?.loop)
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
        [key]: { kind, ...(hasText(targetRepo) ? { repo: targetRepo } : {}) },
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

  /** An agent finished this command's run. The alarm collects the result instead of waiting for its next poll. */
  async agentSettled(commandId: CommandId): Promise<void> {
    const { pendingCommands } = await this.#load();
    if (
      pendingCommands.some((entry) => entry.command.commandId === commandId)
    ) {
      this.#agentSettled = true;
      await this.ctx.storage.setAlarm(Date.now());
    }
  }

  /** An old tab or a double submit must never authorize a later budget or abandon a new attempt. */
  async control(command: TicketControl): Promise<boolean> {
    const { action, ticket, revision } = command;
    if (ticket !== this.#key()) {
      return false;
    }
    if (action === "acknowledge") {
      return await this.ctx.storage.transaction(async (txn) => {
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
      ...(hasText(record.state.stuckReason)
        ? { stuckReason: record.state.stuckReason }
        : {}),
      ...(record.state.prNumber === undefined
        ? {}
        : { prNumber: record.state.prNumber }),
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
    const pages = async (before: number): Promise<typeof runs> => {
      if (before <= 1) {
        return runs;
      }
      const page = await this.activityBefore(before);
      for (const entry of page.entries) {
        if (entry.at < since) {
          return runs;
        }
        if (entry.run) {
          runs.push(entry.run);
        }
      }
      return await pages(page.before ?? 0);
    };
    return await pages(meta.activityCount + 1);
  }

  /** Sends every pending command, saving each result with the transition it causes. */
  override async alarm(): Promise<void> {
    this.#agentSettled = false;
    const tried = new Set<string>();
    let agentRunning = false;
    const sendNext = async () => {
      const record = await this.#load();
      const entry = record.pendingCommands.find(
        (pending) => !tried.has(pending.command.commandId)
      );
      if (!entry) {
        return false;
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
        return true;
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
          ? ` - ${result.reason.slice(0, 300)}`
          : "";
      const resultEvent = () => {
        if (result.kind === "event") {
          return result.event.kind;
        }
        if (result.kind === "ack" && result.prOpened === true) {
          return "draft_opened";
        }
        if (result.kind === "ack" && entry.command.kind === "gather_evidence") {
          return "evidence_gathered";
        }
        return "transition";
      };
      const event = resultEvent();
      await this.#commit(step, event, undefined, {
        reason: `${entry.command.kind}: ${result.kind === "event" ? event : result.kind}${why}`,
        run,
      });
      if (entry.command.kind === "open_pr" && result.kind === "ack") {
        await this.#deliverEarlyCi();
      }
      return true;
    };
    for await (const sent of inOrder(
      range(1, MAX_COMMANDS_PER_ALARM),
      sendNext
    )) {
      if (!sent) {
        break;
      }
    }
    await this.#scheduleAfterAlarm(agentRunning);
  }

  /** Hands the ticket the CI failure of the commit its pull request just opened with, if any. */
  async #deliverEarlyCi(): Promise<void> {
    const record = await this.#load();
    const sha = record.state.lastCommitSha;
    const event = hasText(sha)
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
    const { name } = this.ctx.id;
    if (!hasText(name)) {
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
    alarm?: { readonly reason: string; readonly run?: TicketActivity["run"] },
    review?: { readonly projectSlug: string; readonly evidence: EvidenceBundle }
  ): Promise<void> {
    const transition =
      step.transition?.from === step.transition?.to
        ? undefined
        : step.transition;
    const meta = await this.ctx.storage.transaction(async (txn) => {
      if (step.applied) {
        await appendDecision(txn, step.before, step.input, step.record);
      }
      if (step.record.pendingCommands.length > 0) {
        await txn.setAlarm(alarm ? nextRetryAt(step.record) : Date.now());
      }
      const saved: TicketMeta = review
        ? {
            projectSlug: review.projectSlug,
            loop: "factory",
            title: review.evidence.issueTitle,
            issueUrl: review.evidence.issueUrl,
          }
        : ((await txn.get<TicketMeta>(META_KEY)) ?? {});
      if (review) {
        await txn.put(EVIDENCE_KEY, review.evidence);
      }
      // Keep only the event and public run fields. Agent text, command errors and hints stay private.
      if (
        step.applied &&
        (transition || alarm?.run || (alarm && event !== "transition"))
      ) {
        const saveActivity = async () => {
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
            const seed: Record<string, TicketActivity> = {};
            for (const old of recent.toReversed()) {
              count += 1;
              seed[activityKey(count)] = old;
            }
            if (count > 0) {
              await txn.put(seed);
            }
          }
          count += 1;
          await txn.put(activityKey(count), entry);
          const activity = [entry, ...recent].slice(0, 20);
          return { activity, count, at: entry.at };
        };

        const {
          activity: latest,
          count: activityCount,
          at,
        } = await saveActivity();
        const evidence =
          event === "evidence_gathered"
            ? await txn.get<EvidenceBundle>(EVIDENCE_KEY)
            : undefined;
        const reset =
          step.before.state.attempt !== step.record.state.attempt || !!evidence;
        const releaseCheck = async () => {
          let verification = reset ? undefined : saved.verification;
          const { input } = step;
          const mergedPull = () => {
            if (input.kind === "delivery" && input.event.kind === "pr_merged") {
              return input.event;
            }
            return input.kind === "result" &&
              input.result.kind === "reconcile_snapshot"
              ? input.result.snapshot
              : undefined;
          };
          const merge = mergedPull();
          const sha = merge?.mergeCommitSha;
          const path = releaseCheckFor(saved, step.before.state.targetRepo);
          if (
            hasText(sha) &&
            /^[a-f0-9]{40}$/u.test(sha) &&
            step.before.state.triageVerdict === "fix" &&
            !verification &&
            path &&
            stageOf(this.env) === "prod" &&
            transition &&
            ["merged", "resolved"].includes(transition.to)
          ) {
            // A delayed webhook or reconciliation can arrive after the first requests.
            const mergedAt = Date.parse(merge?.mergedAt ?? "");
            verification = watchRelease(
              sha,
              Number.isFinite(mergedAt) ? mergedAt : at,
              path.label
            );
            if (
              !step.record.pendingCommands.length &&
              verification.nextCheck !== undefined
            ) {
              await txn.setAlarm(verification.nextCheck);
            }
          }
          return verification;
        };

        const check = await releaseCheck();
        const from = reactionState(step.before.state);
        const to = reactionState(step.record.state);
        if (from !== to && hasText(saved.loop)) {
          await enqueueReactions(
            txn,
            saved.loop,
            stageOf(this.env),
            {
              ticketKey: this.#key(),
              from,
              to,
              attempt: step.record.state.attempt,
              repo: step.record.state.targetRepo,
              prNumber: step.record.state.prNumber,
            },
            activityCount,
            !step.record.pendingCommands.length
          );
        }
        await txn.put(META_KEY, {
          ...saved,
          activity: latest,
          activityCount,
          ...(reset ? evidenceSummary(evidence) : {}),
          verification: check,
        });
      }
      return saved;
    });
    const ticket = this.#attributes(step.record, meta, deliveryId);
    if (transition) {
      recordTransition(
        ticket,
        transition.from,
        alarm?.reason ?? event,
        transition.stopReason
      );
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
    const details = await this.ctx.storage.get<TicketMeta>(META_KEY);
    const saved = details?.verification;
    if (!details || saved?.nextCheck === undefined) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (saved.nextCheck > Date.now()) {
      await this.ctx.storage.setAlarm(saved.nextCheck);
      return;
    }
    const ticket = await this.#load();
    const path = releaseCheckFor(details, ticket.state.targetRepo);
    const readResult = async (check: ReleaseCheck) => {
      const api = sentryApiOf(await configuredStage(this.env));
      const rows = await api.releaseCounts(
        check,
        saved.release,
        saved.startedAt
      );
      return check.evaluate(rows);
    };
    const check: Verification = path
      ? verify(saved, await readResult(path).catch(() => null), Date.now())
      : { ...saved, status: "removed", nextCheck: undefined };
    await this.ctx.storage.transaction(async (txn) => {
      const meta = await txn.get<TicketMeta>(META_KEY);
      // A regression can start another attempt while Explore is responding.
      if (meta?.verification?.startedAt !== saved.startedAt) {
        return;
      }
      await txn.put(META_KEY, { ...meta, verification: check });
      const record = await txn.get<TicketRecord>(RECORD_KEY);
      if (
        check.nextCheck !== undefined &&
        (record?.pendingCommands.length ?? 0) === 0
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
      const waitingOnAgent =
        agentRunning &&
        record.pendingCommands.every((entry) => entry.retries === 0);
      const pollAt = waitingOnAgent
        ? Date.now() + AGENT_POLL_MS
        : nextRetryAt(record);
      await this.ctx.storage.setAlarm(this.#agentSettled ? Date.now() : pollAt);
    }
    await dispatchReactions(this.ctx, this.env, idle);
  }

  async #commandContext(record: TicketRecord): Promise<CommandContext> {
    const key = this.#key();
    const meta = (await this.ctx.storage.get<TicketMeta>(META_KEY)) ?? {};
    const env = await configuredStage(this.env);
    const loop = hasText(meta.loop)
      ? factoryConfig.loops[meta.loop]
      : undefined;
    const source = async () => {
      if (!key.startsWith("trace:")) {
        return ticketSourceOf(env, key);
      }
      const evidence = await this.#notes().evidence();
      if (!evidence || !hasText(meta.projectSlug)) {
        throw new Error("Missing trace review evidence");
      }
      return traceSource(meta.projectSlug, evidence, (reviewNote) =>
        this.#saveMeta({ reviewNote })
      );
    };
    const context = { ...extensionContext(env), ticketKey: key };
    const sandbox =
      loop?.runner.kind === "custom"
        ? loop.runner.open(context)
        : env.SANDBOX.getByName(key);
    const forge = codeForgeNamed(
      env,
      loop?.forge.kind === "custom" ? loop.forge.name : "github"
    );
    if (!forge) {
      throw new Error("Missing code forge");
    }
    return {
      ...context,
      afterFix: loop?.afterFix ?? [],
      releaseInstructions: releaseCheckFor(meta, record.state.targetRepo)
        ?.instructions,
      capacity: this.env.CAPACITY.getByName("capacity"),
      source: await source(),
      previousDetection: record.state.previousDetection,
      eventNotBefore: record.state.eventNotBefore,
      writesToSource: writesToSource(this.env),
      forge,
      factoryTeamSlug: this.env.FACTORY_TEAM_SLUG,
      repos: loop?.forge.repos ?? [],
      ...(hasText(record.state.targetRepo)
        ? { targetRepo: record.state.targetRepo }
        : {}),
      goal: record.state.triageVerdict,
      hasBranch: record.state.hasBranch,
      ...(hasText(record.state.lastCommitSha)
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
    const { storage } = this.ctx;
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
      stage: stageOf(this.env),
      ...(hasText(meta.loop) ? { loop: meta.loop } : {}),
      ...(hasText(record.state.targetRepo)
        ? { repo: record.state.targetRepo }
        : {}),
      ...(hasText(deliveryId ?? record.state.triggerDeliveryId)
        ? { deliveryId: deliveryId ?? record.state.triggerDeliveryId }
        : {}),
    };
  }
}

const revisionOf = (record: TicketRecord): string =>
  `${record.state.attempt}-${record.state.commandSeq}`;

const nextRetryAt = (record: TicketRecord): number => {
  const retries = Math.max(
    ...record.pendingCommands.map((entry) => entry.retries)
  );
  return Date.now() + retryDelayMs(retries);
};
