// Runs one ticket command and turns the outcome into a result for the ticket machine
// (PRD 6.7). Every command here is safe to send twice.
import { SentryApiError, type SentryApi } from "../adapters/sentry-api.ts";
import { ZERO_USD_MICROS, type TicketKey } from "../core/factory-types.ts";
import type { CommandExecutionResult, TicketCommand } from "../machines/ticket-machine.ts";
import { recordDrop, reportNeedsYou } from "../sentry/telemetry.ts";
import type { CapacityObject } from "./capacity-object.ts";

export interface CommandContext {
  readonly ticketKey: TicketKey;
  readonly capacity: DurableObjectStub<CapacityObject>;
  readonly sentry: SentryApi;
  readonly writesToSentry: boolean;
  readonly factoryTeamSlug: string;
  /** The issue's numeric id, read once by short ID and kept on the ticket. */
  readonly issueId: () => Promise<string>;
}

/** What a later Step 3 pull request adds, by command. Until then the ticket stops in `stuck`. */
const NOT_BUILT_YET: Partial<Record<TicketCommand["kind"], string>> = {
  gather_evidence: "evidence gathering (PR 3b)",
  run_triager: "the triager agent (PR 3b)",
  run_fixer: "the fixer agent (PR 3b)",
  run_reviewer: "the reviewer agent (PR 3b)",
  start_sandbox: "the sandbox (PR 3b)",
  push_branch: "pushing branches (PR 3c)",
  open_pr: "opening pull requests (PR 3c)",
};

export async function executeCommand(
  command: TicketCommand,
  context: CommandContext,
): Promise<CommandExecutionResult> {
  try {
    return await run(command, context);
  } catch (error) {
    if (error instanceof SentryApiError) {
      return error.retry === "retryable"
        ? { kind: "retryable_error", reason: error.reason }
        : { kind: "needs_you_error", reason: error.reason };
    }
    // Durable Object RPC and network failures pass on retry; the ticket backs off.
    return { kind: "retryable_error", reason: error instanceof Error ? error.message : String(error) };
  }
}

async function run(command: TicketCommand, context: CommandContext): Promise<CommandExecutionResult> {
  switch (command.kind) {
    case "request_capacity":
      await context.capacity.request(command.request);
      return { kind: "ack" };
    case "settle_capacity":
      await context.capacity.settle(command.reservationId, command.actualMicros);
      return { kind: "ack" };
    case "release_capacity":
      await context.capacity.releaseReservation(command.reservationId);
      return { kind: "ack" };
    case "release_slot":
      await context.capacity.releaseSlot(command.slotGrantId);
      return { kind: "ack" };
    case "cancel_capacity_request":
      await context.capacity.cancel(command.requestId);
      return { kind: "ack" };
    case "collect_capacity":
      // No agent runtime is deployed yet, so no paid command can still be running.
      return { kind: "collect_result", finished: true, costMicros: ZERO_USD_MICROS };

    case "claim_issue":
      if (!context.writesToSentry) {
        recordDrop("claim_issue", "preview stage: no writes to Sentry", { "factory.ticket_key": context.ticketKey });
        return { kind: "ack" };
      }
      await context.sentry.assignToTeam(await context.issueId(), context.factoryTeamSlug);
      return { kind: "ack" };
    case "note_issue":
      if (!context.writesToSentry) {
        recordDrop("note_issue", "preview stage: no writes to Sentry", {
          "factory.ticket_key": context.ticketKey,
          "factory.note": command.body.slice(0, 500),
        });
        return { kind: "ack" };
      }
      await context.sentry.postNote(await context.issueId(), command.body, command.commandId);
      return { kind: "ack" };
    case "reconcile": {
      const issue = await context.sentry.getIssueByShortId(context.ticketKey);
      // PR state arrives with the GitHub App (PR 3c); until then no ticket can have a PR.
      return { kind: "reconcile_snapshot", snapshot: { issueStatus: issue.status, prStatus: "none" } };
    }
    case "report_factory_error":
      reportNeedsYou(command.ticketKey, command.reason);
      return { kind: "ack" };

    // Nothing these stop can exist before the agents, sandbox and GitHub App are deployed.
    case "stop_agent":
    case "stop_sandbox":
    case "close_pr":
    case "delete_branch":
      return { kind: "ack" };

    case "gather_evidence":
    case "run_triager":
    case "run_fixer":
    case "run_reviewer":
    case "start_sandbox":
    case "push_branch":
    case "open_pr":
      return {
        kind: "needs_you_error",
        reason: `This stage doesn't run ${NOT_BUILT_YET[command.kind]} yet.`,
      };
  }
}
