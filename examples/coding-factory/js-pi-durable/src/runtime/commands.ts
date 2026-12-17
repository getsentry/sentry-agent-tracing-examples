// Runs one ticket command and turns the outcome into a result for the ticket machine
// (PRD 6.7). Every command here is safe to send twice.
import { program } from "../agents/program.ts";
import { fixerPrompt, reviewerPrompt, triagerPrompt } from "../agents/roles.ts";
import type { FinishedRun } from "../agents/run.ts";
import type { Step, TicketContext } from "../core/extensions.ts";
import { ZERO_USD_MICROS } from "../core/factory-types.ts";
import type {
  AgentRole,
  CommandId,
  EvidenceBundle,
} from "../core/factory-types.ts";
import { inOrder } from "../core/sequence.ts";
import { hasText, nonEmpty } from "../core/text.ts";
import { ticketKeyToBranchName } from "../machines/command-id.ts";
import type { FixLoopGoal } from "../machines/fix-loop-machine.ts";
import { isCapacityOperation } from "../machines/ticket-machine.ts";
import type {
  CapacityOperation,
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
  evidence: () => Promise<EvidenceBundle | undefined>;
  saveEvidence: (evidence: EvidenceBundle) => Promise<void>;
  triage: () => Promise<string | undefined>;
  saveTriage: (summary: string) => Promise<void>;
}

export interface CommandContext extends TicketContext {
  readonly afterFix: readonly Step[];
  readonly releaseInstructions?: string;
  readonly capacity: DurableObjectStub<CapacityObject>;
  /** Where the ticket came from: its issue is read, claimed and noted there. */
  readonly source: Pick<
    TicketSource,
    "name" | "readIssue" | "gatherEvidence" | "postNote" | "claimIssue"
  >;
  readonly previousDetection?: string;
  readonly eventNotBefore?: string;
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

export const executeCommand = async (
  command: TicketCommand,
  context: CommandContext
): Promise<CommandOutcome> => {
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
};

const openPr = async (
  command: Extract<TicketCommand, { kind: "open_pr" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  const repo = context.targetRepo;
  if (!hasText(repo)) {
    return {
      kind: "needs_you_error",
      reason: "The ticket names no repository to open a pull request in.",
    };
  }
  const evidence = await evidenceOf(context);
  const pull = await context.forge.openDraftPullRequest({
    ...ticketBranch(context, repo),
    ...pullRequestText(context, command.prTitle, command.prSummary, evidence),
  });
  return { kind: "ack", prOpened: true, prNumber: pull.prNumber, repo };
};

const runReviewer = async (
  command: Extract<TicketCommand, { kind: "run_reviewer" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  await context.sandbox.prepareReview(command.commitSha);
  const state = await context.agents.reviewer.start({
    commandId: command.commandId,
    deliveryId: command.deliveryId,
    round: command.round,
    startCommit: command.commitSha,
    prompt: reviewerPrompt({
      instrumentation:
        context.goal === "instrument"
          ? (nonEmpty(await context.notes.triage()) ?? "Add telemetry only")
          : undefined,
      evidence: await evidenceOf(context),
      commitSha: command.commitSha,
      round: command.round,
      hint: command.hint,
    }),
  });
  return await settle<"reviewer">(state, (result) =>
    result.decision === "passed"
      ? {
          kind: "reviewer_passed",
          prTitle: result.prTitle,
          prSummary: result.prSummary,
        }
      : {
          kind: "reviewer_sent_back",
          review: result.review,
          pause: program.review.sent_back === "end",
        }
  );
};

const runFixer = async (
  command: Extract<TicketCommand, { kind: "run_fixer" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  // Does nothing while the checkout is there; after a restart it's cloned again.
  const startCommit = hasText(context.targetRepo)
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
      ...(hasText(command.review) ? { review: command.review } : {}),
      ...(hasText(command.ciOrPrFeedback)
        ? { ciOrPrFeedback: command.ciOrPrFeedback }
        : {}),
      ...(hasText(command.hint) ? { hint: command.hint } : {}),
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
  if (state.status === "done" && state.result.outcome === "change_submitted") {
    const { commitSha } = state.result;
    let patch: Promise<string> | undefined;
    const readPatch = () => (patch ??= context.sandbox.patch(commitSha));
    const checks = inOrder(context.afterFix, async (step) => ({
      step,
      result: await step.run({
        ticketKey: context.ticketKey,
        stage: context.stage,
        secret: context.secret,
        commandId: `${context.stage}:${command.commandId}:step:${step.name}`,
        commitSha,
        patch: readPatch,
      }),
    }));
    for await (const { step, result } of checks) {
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
  return await settle<"fixer">(state, (result) => ({
    kind: "change_submitted",
    commitSha: result.outcome === "change_submitted" ? result.commitSha : "",
  }));
};

const startSandbox = async (
  command: Extract<TicketCommand, { kind: "start_sandbox" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  const repo = context.targetRepo ?? context.repos[0];
  if (!hasText(repo)) {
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
};

const runTriager = async (
  command: Extract<TicketCommand, { kind: "run_triager" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  const state = await context.agents.triager.start({
    commandId: command.commandId,
    deliveryId: command.deliveryId,
    prompt: triagerPrompt({
      evidence: await evidenceOf(context),
      repos: context.repos,
      ...(hasText(command.previousFixContext)
        ? { previousFixContext: command.previousFixContext }
        : {}),
      ...(hasText(command.hint) ? { hint: command.hint } : {}),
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
  return await settle<"triager">(state, async (result) => {
    const triageSummary = () => {
      if (result.verdict === "fix") {
        return `${result.summary}\nRoot cause to confirm: ${result.rootCauseHypothesis}`;
      }
      if (result.verdict === "instrument") {
        return `Missing ${result.missingSignals.join(", ")}. ${result.summary}`;
      }
      return result.summary;
    };
    const findings = triageSummary();
    await context.notes.saveTriage(findings);
    if ("targetRepo" in result && program.triage[result.verdict] === "end") {
      return {
        kind: "triaged",
        verdict: "report",
        summary: result.summary,
        findings,
      };
    }
    return {
      kind: "triaged",
      verdict: result.verdict,
      summary: result.summary,
      ...("targetRepo" in result ? { targetRepo: result.targetRepo } : {}),
      ...("findings" in result ? { findings: result.findings } : {}),
      ...("reason" in result ? { reason: result.reason } : {}),
    };
  });
};

const reconcile = async (
  command: Extract<TicketCommand, { kind: "reconcile" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  const issue = await context.source.readIssue(context.ticketKey);
  if (!hasText(context.targetRepo)) {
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
};

const postNote = async (
  command: Extract<TicketCommand, { kind: "note_issue" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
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
  // sentry-manual: ticket-attributes
  markNote(command.commandId);
  // sentry-manual-end
  await context.source.postNote({
    ticketKey: context.ticketKey,
    body: command.body,
    commandId: command.commandId,
  });
  return { kind: "ack" };
};

const claimIssue = async (
  command: Extract<TicketCommand, { kind: "claim_issue" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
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
};

const runCapacity = async (
  command: CapacityOperation,
  context: CommandContext
): Promise<CommandOutcome> => {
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
      await context.capacity.cancel(command.requestId, context.ticketKey);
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
    default: {
      throw new Error("Unexpected capacity command");
    }
  }
};
const pushBranch = async (
  command: Extract<TicketCommand, { kind: "push_branch" }>,
  context: CommandContext
): Promise<CommandOutcome> => {
  const pushed = hasText(command.commitSha)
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
};

const gatherEvidence = async (
  context: CommandContext
): Promise<CommandOutcome> => {
  const evidence = await context.source.gatherEvidence(
    context.ticketKey,
    context.eventNotBefore
  );
  // Sentry can announce a regression before its latest event is readable.
  if (
    hasText(context.previousDetection) &&
    (!evidence.monitor ||
      evidence.monitor.reading.detectedAt <= context.previousDetection)
  ) {
    return {
      kind: "retryable_error",
      reason: "Waiting for the new monitor reading",
    };
  }
  await context.notes.saveEvidence(evidence);
  return { kind: "ack" };
};

const run = async (
  command: TicketCommand,
  context: CommandContext
): Promise<CommandOutcome> => {
  if (isCapacityOperation(command)) {
    return await runCapacity(command, context);
  }
  switch (command.kind) {
    case "claim_issue": {
      return await claimIssue(command, context);
    }
    case "note_issue": {
      return await postNote(command, context);
    }
    case "reconcile": {
      return await reconcile(command, context);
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
      if (hasText(context.targetRepo)) {
        await context.forge.closePullRequest(
          ticketBranch(context, context.targetRepo)
        );
      }
      return { kind: "ack" };
    }
    case "delete_branch": {
      if (hasText(context.targetRepo)) {
        await context.forge.deleteBranch(
          ticketBranch(context, context.targetRepo)
        );
      }
      return { kind: "ack" };
    }

    case "gather_evidence": {
      return await gatherEvidence(context);
    }

    case "run_triager": {
      return await runTriager(command, context);
    }

    case "start_sandbox": {
      return await startSandbox(command, context);
    }

    case "run_fixer": {
      return await runFixer(command, context);
    }

    case "push_branch": {
      return await pushBranch(command, context);
    }

    case "run_reviewer": {
      return await runReviewer(command, context);
    }

    case "open_pr": {
      return await openPr(command, context);
    }
    default: {
      throw new Error("Unexpected command");
    }
  }
};

const ticketBranch = (context: CommandContext, repo: string): TicketBranch => ({
  repo,
  branch: ticketKeyToBranchName(context.stage, context.ticketKey),
});

/**
 * `Fixes <key>` makes Sentry resolve the issue at merge, which only `prod` may do (PRD 2,
 * "rehearsal"). So a rehearsal's text, the agent's included, never names the key as Sentry reads it.
 */
const pullRequestText = (
  context: CommandContext,
  title: string,
  summary: string,
  evidence: EvidenceBundle
) => {
  const unlinked = (text: string, key: string = context.ticketKey) =>
    text.replaceAll(key, key.replaceAll("-", "\u2011"));
  const original = evidence.trace?.ticket;
  if (context.source.name === "trace" && typeof original === "string") {
    return {
      title: unlinked(title, original),
      body: `${unlinked(summary, original)}\n\n[Source agent trace](${evidence.issueUrl})\n\nReview the regression test before merging. This review is separate from the application ticket.`,
    };
  }
  const issueTitle = evidence.issueTitle.replaceAll(/[[\]]/gu, "");
  const issue = `Issue: [${issueTitle}](${evidence.issueUrl})`;
  if (
    context.writesToSource &&
    context.source.name === "sentry" &&
    context.goal !== "instrument" &&
    !evidence.factoryReview?.stuckTickets
  ) {
    const check =
      context.goal === "fix" && hasText(context.releaseInstructions)
        ? `\n\n${context.releaseInstructions}`
        : "";
    return {
      title,
      body: `${summary}\n\n${issue}${check}\n\nFixes ${context.ticketKey}`,
    };
  }
  const preview = context.writesToSource
    ? ""
    : `A rehearsal by the factory's preview stage \`${context.stage}\`. `;
  const links = evidence.factoryReview?.stuckTickets?.map(
    ({ ticket, cause, traceUrl }) => `- [${ticket}](${traceUrl}) — ${cause}`
  );
  const examples = links ? `### Stuck tickets\n\n${links.join("\n")}\n\n` : "";
  const note = context.goal === "instrument" ? "Instrumentation only. " : "";
  return {
    title: unlinked(title),
    body: `${unlinked(summary)}\n\nIssue: [${unlinked(issueTitle)}](${evidence.issueUrl})\n\n${examples}${preview}${note}Merging this change leaves the issue open.`,
  };
};

/** A settled run becomes its event, with what it cost; a run that ended without a result needs a person. */
const settle = async <R extends AgentRole>(
  state: AgentRunState<R>,
  toEvent: (
    result: Extract<AgentRunState<R>, { status: "done" }>["result"]
  ) => TicketEvent | Promise<TicketEvent>
): Promise<CommandOutcome> => {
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
    default: {
      throw new Error("Unexpected agent state");
    }
  }
};

/** Evidence saved by `gather_evidence`; gathered again if the ticket lost it. */
const evidenceOf = async (context: CommandContext): Promise<EvidenceBundle> => {
  const saved = await context.notes.evidence();
  if (saved) {
    return saved;
  }
  const evidence = await context.source.gatherEvidence(
    context.ticketKey,
    context.eventNotBefore
  );
  await context.notes.saveEvidence(evidence);
  return evidence;
};

const AGENT_COMMAND = /:a\d+:(?<role>triager|fixer|reviewer):\d+$/u;

/** Which agent ran a command, from its id (`<ticket>:a<attempt>:<role>:<seq>`). */
const roleOfCommandId = (commandId: CommandId): AgentRole | undefined => {
  const role = AGENT_COMMAND.exec(commandId)?.groups?.role;
  if (role === "triager" || role === "fixer" || role === "reviewer") {
    return role;
  }
  return undefined;
};
