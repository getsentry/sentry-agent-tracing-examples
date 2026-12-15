// Runs one ticket command and turns the outcome into a result for the ticket machine
// (PRD 6.7). Every command here is safe to send twice.
import { pagination } from "../../factory.config.ts";
import { fixerPrompt, reviewerPrompt, triagerPrompt } from "../agents/roles.ts";
import type { FinishedRun } from "../agents/run.ts";
import type { Step, TicketContext } from "../core/extensions.ts";
import { ZERO_USD_MICROS } from "../core/factory-types.ts";
import type {
  AgentRole,
  CommandId,
  EvidenceBundle,
} from "../core/factory-types.ts";
import { ticketKeyToBranchName } from "../machines/command-id.ts";
import type { FixLoopGoal } from "../machines/fix-loop-machine.ts";
import type {
  CommandExecutionResult,
  TicketCommand,
  TicketEvent,
} from "../machines/ticket-machine.ts";
import type { AgentRunState, AgentRuntime } from "../seams/agent-runtime.ts";
import { ForgeCallError } from "../seams/code-forge.ts";
import type { CodeForge, TicketBranch } from "../seams/code-forge.ts";
import type { SandboxRunner } from "../seams/sandbox-runner.ts";
import { SourceCallError } from "../seams/ticket-source.ts";
import type { TicketSource } from "../seams/ticket-source.ts";
import { markNote, recordDrop, reportNeedsYou } from "../sentry/telemetry.ts";
import type { CapacityObject } from "./capacity-object.ts";

/** What the ticket keeps between commands for its agents to read. */
export interface TicketNotes {
  evidence(): Promise<EvidenceBundle | undefined>;
  saveEvidence(evidence: EvidenceBundle): Promise<void>;
  triage(): Promise<string | undefined>;
  saveTriage(summary: string): Promise<void>;
}

export interface CommandContext extends TicketContext {
  readonly afterFix: readonly Step[];
  readonly capacity: DurableObjectStub<CapacityObject>;
  /** Where the ticket came from: its issue is read, claimed and noted there. */
  readonly source: TicketSource;
  readonly writesToSource: boolean;
  /** Where the ticket's branch and pull request live. */
  readonly forge: CodeForge;
  readonly factoryTeamSlug: string;
  /** The repositories the ticket's loop may change, and the one the triager chose. */
  readonly repos: readonly string[];
  readonly targetRepo?: string;
  readonly goal?: FixLoopGoal;
  /** The ticket's branch has been pushed. */
  readonly hasBranch: boolean;
  /** The fixer's last submitted commit, which a new round must move past. */
  readonly lastCommitSha?: string;
  readonly notes: TicketNotes;
  readonly agents: AgentRuntime;
  readonly sandbox: SandboxRunner;
}

/**
 * A command's outcome: a result for the ticket machine, or `in_progress` for an agent run that
 * hasn't settled. The ticket keeps that command pending, without counting a retry, and asks again.
 */
export type CommandOutcome =
  | (CommandExecutionResult & { readonly run?: FinishedRun })
  | { readonly kind: "in_progress" };

export async function executeCommand(
  command: TicketCommand,
  context: CommandContext
): Promise<CommandOutcome> {
  try {
    return await run(command, context);
  } catch (error) {
    if (error instanceof SourceCallError || error instanceof ForgeCallError) {
      return error.retry === "retryable"
        ? { kind: "retryable_error", reason: error.reason }
        : { kind: "needs_you_error", reason: error.reason };
    }
    // Durable Object RPC and network failures pass on retry; the ticket backs off.
    return {
      kind: "retryable_error",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function run(
  command: TicketCommand,
  context: CommandContext
): Promise<CommandOutcome> {
  switch (command.kind) {
    case "request_capacity": {
      await context.capacity.request(command.request);
      return { kind: "ack" };
    }
    case "settle_capacity": {
      await context.capacity.settle(
        command.reservationId,
        command.actualMicros
      );
      return { kind: "ack" };
    }
    case "release_capacity": {
      await context.capacity.releaseReservation(command.reservationId);
      return { kind: "ack" };
    }
    case "release_slot": {
      await context.capacity.releaseSlot(command.slotGrantId);
      return { kind: "ack" };
    }
    case "cancel_capacity_request": {
      await context.capacity.cancel(command.requestId);
      return { kind: "ack" };
    }
    case "collect_capacity": {
      const role = roleOfCommandId(command.targetCommandId);
      if (!role) {
        // A sandbox start: container time isn't metered per ticket yet.
        return {
          kind: "collect_result",
          finished: true,
          costMicros: ZERO_USD_MICROS,
        };
      }
      const collected = await context.agents[role].collect(
        command.targetCommandId
      );
      return { kind: "collect_result", ...collected };
    }

    case "claim_issue": {
      if (!context.writesToSource) {
        recordDrop(
          "claim_issue",
          `preview stage: no writes to ${context.source.name}`,
          {
            "factory.ticket_key": context.ticketKey,
          }
        );
        return { kind: "ack" };
      }
      await context.source.claimIssue({
        ticketKey: context.ticketKey,
        teamSlug: context.factoryTeamSlug,
      });
      return { kind: "ack" };
    }
    case "note_issue": {
      if (!context.writesToSource) {
        recordDrop(
          "note_issue",
          `preview stage: no writes to ${context.source.name}`,
          {
            "factory.ticket_key": context.ticketKey,
            "factory.note": command.body.slice(0, 500),
          }
        );
        return { kind: "ack" };
      }
      markNote(command.commandId); // sentry-manual: ticket-attributes
      await context.source.postNote({
        ticketKey: context.ticketKey,
        body: command.body,
        commandId: command.commandId,
      });
      return { kind: "ack" };
    }
    case "reconcile": {
      const issue = await context.source.readIssue(context.ticketKey);
      if (!context.targetRepo) {
        return {
          kind: "reconcile_snapshot",
          snapshot: { issueStatus: issue.status, prStatus: "none" },
        };
      }
      const { status, ...pull } = await context.forge.readPullRequest(
        ticketBranch(context, context.targetRepo)
      );
      return {
        kind: "reconcile_snapshot",
        snapshot: {
          issueStatus: issue.status,
          prStatus: status,
          repo: context.targetRepo,
          ...pull,
        },
      };
    }
    case "report_factory_error": {
      reportNeedsYou(command.ticketKey, command.reason);
      return { kind: "ack" };
    }

    case "stop_agent": {
      const role = roleOfCommandId(command.targetCommandId);
      if (role) {
        await context.agents[role].stop(command.targetCommandId);
      }
      return { kind: "ack" };
    }
    case "stop_sandbox": {
      await context.sandbox.stop();
      return { kind: "ack" };
    }
    case "close_pr": {
      if (context.targetRepo) {
        await context.forge.closePullRequest(
          ticketBranch(context, context.targetRepo)
        );
      }
      return { kind: "ack" };
    }
    case "delete_branch": {
      if (context.targetRepo) {
        await context.forge.deleteBranch(
          ticketBranch(context, context.targetRepo)
        );
      }
      return { kind: "ack" };
    }

    case "gather_evidence": {
      await context.notes.saveEvidence(
        await context.source.gatherEvidence(context.ticketKey)
      );
      return { kind: "ack" };
    }

    case "run_triager": {
      const state = await context.agents.triager.start({
        commandId: command.commandId,
        deliveryId: command.deliveryId,
        prompt: triagerPrompt({
          evidence: await evidenceOf(context),
          repos: context.repos,
          ...(command.previousFixContext
            ? { previousFixContext: command.previousFixContext }
            : {}),
          ...(command.hint ? { hint: command.hint } : {}),
        }),
      });
      if (
        state.status === "done" &&
        "targetRepo" in state.result &&
        !context.repos.includes(state.result.targetRepo)
      ) {
        return {
          kind: "needs_you_error",
          reason: `The triager chose ${state.result.targetRepo}, which isn't one of this loop's repositories (${context.repos.join(", ")}).`,
          costMicros: state.costMicros,
          run: state.run,
        };
      }
      return settle<"triager">(state, async (result) => {
        await context.notes.saveTriage(
          result.verdict === "fix"
            ? `${result.summary}\nRoot cause to confirm: ${result.rootCauseHypothesis}`
            : result.verdict === "instrument"
              ? `Missing ${result.missingSignals.join(", ")}. ${result.summary}`
              : result.summary
        );
        return {
          kind: "triaged",
          verdict: result.verdict,
          summary: result.summary,
          ...("targetRepo" in result ? { targetRepo: result.targetRepo } : {}),
          ...("findings" in result ? { findings: result.findings } : {}),
          ...("reason" in result ? { reason: result.reason } : {}),
        };
      });
    }

    case "start_sandbox": {
      const repo = context.targetRepo ?? context.repos[0];
      if (!repo) {
        return {
          kind: "needs_you_error",
          reason: "The ticket's loop names no repository to change.",
        };
      }
      await context.sandbox.prepare({
        ...ticketBranch(context, repo),
        resumeBranch: command.hasExistingBranch,
      });
      return {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: ZERO_USD_MICROS,
      };
    }

    case "run_fixer": {
      // Does nothing while the checkout is there; after a restart it's cloned again.
      const startCommit = context.targetRepo
        ? await context.sandbox.prepare({
            ...ticketBranch(context, context.targetRepo),
            resumeBranch: context.hasBranch,
          })
        : context.lastCommitSha;
      const state = await context.agents.fixer.start({
        commandId: command.commandId,
        deliveryId: command.deliveryId,
        round: command.round,
        startCommit,
        prompt: fixerPrompt({
          goal: command.goal,
          evidence: await evidenceOf(context),
          triage: (await context.notes.triage()) ?? command.goal,
          round: command.round,
          ...(command.review ? { review: command.review } : {}),
          ...(command.ciOrPrFeedback
            ? { ciOrPrFeedback: command.ciOrPrFeedback }
            : {}),
          ...(command.hint ? { hint: command.hint } : {}),
        }),
      });
      if (state.status === "done" && state.result.outcome === "needs_you") {
        return {
          kind: "needs_you_error",
          reason: `The fixer needs you: ${state.result.reason}`,
          costMicros: state.costMicros,
          run: state.run,
        };
      }
      if (
        state.status === "done" &&
        state.result.outcome === "change_submitted" &&
        state.result.commitSha === context.lastCommitSha
      ) {
        return {
          kind: "needs_you_error",
          reason: `The fixer resubmitted ${context.lastCommitSha} without a new commit.`,
          costMicros: state.costMicros,
          run: state.run,
        };
      }
      // A rejected commit never enters ticket state. Resume reruns the fixer with the
      // operator's hint, and the completed run still settles its original reservation.
      if (
        state.status === "done" &&
        state.result.outcome === "change_submitted"
      ) {
        const { commitSha } = state.result;
        let patch: Promise<string> | undefined;
        for (const step of context.afterFix) {
          const result = await step.run({
            ticketKey: context.ticketKey,
            stage: context.stage,
            secret: context.secret,
            commandId: `${context.stage}:${command.commandId}:step:${step.name}`,
            commitSha,
            patch: () => (patch ??= context.sandbox.patch(commitSha)),
          });
          if (!result.pass) {
            return {
              kind: "needs_you_error",
              reason: `${step.name}: ${result.reason}`,
              costMicros: state.costMicros,
              run: state.run,
            };
          }
        }
      }
      return settle<"fixer">(state, async (result) => ({
        kind: "change_submitted",
        commitSha:
          result.outcome === "change_submitted" ? result.commitSha : "",
      }));
    }

    case "push_branch": {
      const pushed = command.commitSha
        ? await context.sandbox.push(command.commitSha)
        : false;
      if (command.purpose === "save_stuck") {
        return { kind: "ack", branchPushed: pushed };
      }
      return pushed
        ? { kind: "event", event: { kind: "pushed" } }
        : {
            kind: "needs_you_error",
            reason:
              "The sandbox restarted and lost the commit before it was pushed.",
          };
    }

    case "run_reviewer": {
      await context.sandbox.prepareReview(command.commitSha);
      const state = await context.agents.reviewer.start({
        commandId: command.commandId,
        deliveryId: command.deliveryId,
        round: command.round,
        startCommit: command.commitSha,
        prompt: reviewerPrompt({
          instrumentation:
            context.goal === "instrument"
              ? (await context.notes.triage()) || "Add telemetry only"
              : undefined,
          evidence: await evidenceOf(context),
          commitSha: command.commitSha,
          round: command.round,
          hint: command.hint,
        }),
      });
      return settle<"reviewer">(state, async (result) =>
        result.decision === "passed"
          ? {
              kind: "reviewer_passed",
              prTitle: result.prTitle,
              prSummary: result.prSummary,
            }
          : { kind: "reviewer_sent_back", review: result.review }
      );
    }

    case "open_pr": {
      const repo = context.targetRepo;
      if (!repo) {
        return {
          kind: "needs_you_error",
          reason: "The ticket names no repository to open a pull request in.",
        };
      }
      const evidence = await evidenceOf(context);
      const pull = await context.forge.openDraftPullRequest({
        ...ticketBranch(context, repo),
        ...pullRequestText(
          context,
          command.prTitle,
          command.prSummary,
          evidence
        ),
      });
      return { kind: "ack", prOpened: true, prNumber: pull.prNumber, repo };
    }
  }
}

function ticketBranch(context: CommandContext, repo: string): TicketBranch {
  return {
    repo,
    branch: ticketKeyToBranchName(context.stage, context.ticketKey),
  };
}

/**
 * `Fixes <key>` makes Sentry resolve the issue at merge, which only `prod` may do (PRD 2,
 * "rehearsal"). So a rehearsal's text, the agent's included, never names the key as Sentry reads it.
 */
function pullRequestText(
  context: CommandContext,
  title: string,
  summary: string,
  evidence: EvidenceBundle
) {
  const issueTitle = evidence.issueTitle.replace(/[[\]]/g, "");
  const issue = `Issue: [${issueTitle}](${evidence.issueUrl})`;
  if (
    context.writesToSource &&
    context.source.name === "sentry" &&
    context.goal !== "instrument"
  ) {
    const check =
      context.targetRepo === pagination.repo && context.goal === "fix"
        ? "\n\nEvery fixture fix gets a pagination check. After deployment, probe the first and last book pages on the merge SHA. Both must return the expected books. An empty page with HTTP 200 also fails."
        : "";
    return {
      title,
      body: `${summary}\n\n${issue}${check}\n\nFixes ${context.ticketKey}`,
    };
  }
  const unlinked = (text: string) =>
    text.replaceAll(
      context.ticketKey,
      context.ticketKey.replaceAll("-", "\u2011")
    );
  const preview = context.writesToSource
    ? ""
    : `A rehearsal by the factory's preview stage \`${context.stage}\`. `;
  const note = context.goal === "instrument" ? "Instrumentation only. " : "";
  return {
    title: unlinked(title),
    body: `${unlinked(summary)}\n\nIssue: [${unlinked(issueTitle)}](${evidence.issueUrl})\n\n${preview}${note}Merging this change leaves the issue open.`,
  };
}

/** A settled run becomes its event, with what it cost; a run that ended without a result needs a person. */
async function settle<R extends AgentRole>(
  state: AgentRunState<R>,
  toEvent: (
    result: Extract<AgentRunState<R>, { status: "done" }>["result"]
  ) => Promise<TicketEvent>
): Promise<CommandOutcome> {
  switch (state.status) {
    case "running": {
      return { kind: "in_progress" };
    }
    case "failed": {
      return {
        kind: "needs_you_error",
        reason: state.reason,
        costMicros: state.costMicros,
        run: state.run,
      };
    }
    case "done": {
      return {
        kind: "event",
        event: await toEvent(state.result),
        costMicros: state.costMicros,
        run: state.run,
      };
    }
  }
}

/** Evidence saved by `gather_evidence`; gathered again if the ticket lost it. */
async function evidenceOf(context: CommandContext): Promise<EvidenceBundle> {
  const saved = await context.notes.evidence();
  if (saved) {
    return saved;
  }
  const evidence = await context.source.gatherEvidence(context.ticketKey);
  await context.notes.saveEvidence(evidence);
  return evidence;
}

const AGENT_COMMAND = /:a\d+:(triager|fixer|reviewer):\d+$/;

/** Which agent ran a command, from its id (`<ticket>:a<attempt>:<role>:<seq>`). */
function roleOfCommandId(commandId: CommandId): AgentRole | undefined {
  return AGENT_COMMAND.exec(commandId)?.[1] as AgentRole | undefined;
}
