// The three agents (PRD 7): what each is told, what it may use, and the `submit_*` tool that
// ends its run with a typed result. A run ends when the agent calls its submit tool, and the
// tool hands its result to the agent object, never the model's free text.

import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  section,
} from "@earendil-works/pi-durable";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";

import type {
  AgentResultByRole,
  AgentRole,
  EvidenceBundle,
  FixerResult,
  ReviewerResult,
  TriagerResult,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { FixLoopGoal } from "../machines/fix-loop-machine.ts";
import { program } from "./program.ts";

/** The fixer's checkout inside the ticket's sandbox. */
export const REPO_DIR = "/workspace/repo";
/** The reviewer's own clone of the commit it reviews, so nothing it runs touches the fixer's checkout. */
export const REVIEW_DIR = "/workspace/review";

export const SUBMIT_TOOL: Record<AgentRole, string> = {
  triager: "submit_triage",
  fixer: "submit_fix",
  reviewer: "submit_review",
};

const toTriagerResult = (args: {
  readonly verdict: TriagerResult["verdict"];
  readonly summary: string;
  readonly targetRepo?: string;
  readonly rootCauseHypothesis?: string;
  readonly missingSignal?: "trace" | "logs";
  readonly findings?: string;
  readonly reason?: string;
}): TriagerResult => {
  switch (args.verdict) {
    case "fix":
    case "instrument": {
      if (args.targetRepo === undefined || args.targetRepo === "") {
        throw new Error(`targetRepo is required for ${args.verdict}`);
      }
      if (args.verdict === "fix") {
        return {
          verdict: "fix",
          summary: args.summary,
          targetRepo: args.targetRepo,
          rootCauseHypothesis: args.rootCauseHypothesis ?? "",
        };
      }
      if (!args.missingSignal) {
        throw new Error("For instrument set missingSignal to trace or logs");
      }
      return {
        verdict: "instrument",
        summary: args.summary,
        targetRepo: args.targetRepo,
        missingSignals: [args.missingSignal],
      };
    }
    case "report": {
      return {
        verdict: "report",
        summary: args.summary,
        findings: args.findings ?? args.summary,
      };
    }
    case "decline": {
      return {
        verdict: "decline",
        summary: args.summary,
        reason: args.reason ?? args.summary,
      };
    }
    default: {
      throw new Error("Unexpected triage verdict");
    }
  }
};

const shell = async (
  env: ExecutionEnv,
  command: string,
  context: Context
): Promise<string> => {
  let output = "";
  const result = getOrThrow(
    await env.exec(
      command,
      {
        onOutput: (text) => {
          output += text;
        },
      },
      context
    )
  );
  if (result.exitCode !== 0) {
    throw new Error(`\`${command}\` exited with ${result.exitCode}: ${output}`);
  }
  return output;
};

const recoverableError = (message: string) => ({
  output: [{ type: "text" as const, text: message }],
  isError: true,
});

type SubmissionTools = {
  [Role in AgentRole]: (
    onSubmit: (result: AgentResultByRole[Role]) => Promise<void>
  ) => ToolRegistration;
};

const submissionTools: SubmissionTools = {
  triager: (onSubmit) =>
    defineTool({
      name: SUBMIT_TOOL.triager,
      description: "Submit the triage decision for the issue. Ends your work.",
      parameters: obj({
        verdict: oneOf(["fix", "instrument", "report", "decline"] as const),
        summary: str({
          description:
            "One or two sentences: what is wrong and why you decided this.",
        }),
        targetRepo: opt(
          str({
            description:
              "owner/name of the repository to change; required for fix and instrument.",
          })
        ),
        rootCauseHypothesis: opt(
          str({ description: "For fix: the cause the fixer should confirm." })
        ),
        missingSignal: opt(oneOf(["trace", "logs"] as const)),
        findings: opt(
          str({
            description: "For report: what a person needs to know and do.",
          })
        ),
        reason: opt(
          str({ description: "For decline: why the factory should not act." })
        ),
      }),
      execute: async (args) => {
        const result = toTriagerResult(args);
        await onSubmit(result);
        return {
          output: [{ type: "text", text: `Recorded: ${result.verdict}.` }],
          details:
            result.verdict === "instrument"
              ? { ...result, missingSignals: [...result.missingSignals] }
              : result,
          control: { terminate: true },
        };
      },
    }),

  fixer: (onSubmit) =>
    defineTool({
      name: SUBMIT_TOOL.fixer,
      description:
        "Submit your fix after committing it, or say why you can't. Ends your work.",
      parameters: obj({
        outcome: oneOf(["change_submitted", "needs_you"] as const),
        summary: str({
          description: "What you changed and how it meets the requested goal.",
        }),
        testCommand: opt(
          str({
            description: "The test command you ran, for change_submitted.",
          })
        ),
        reason: opt(str({ description: "For needs_you: what stops you." })),
      }),
      execute: async (args, api, context) => {
        if (args.outcome === "needs_you") {
          const result: FixerResult = {
            outcome: "needs_you",
            summary: args.summary,
            reason: args.reason ?? args.summary,
          };
          await onSubmit(result);
          return {
            output: [{ type: "text", text: "Recorded." }],
            details: result,
            control: { terminate: true },
          };
        }
        // The commit is read from git, not from the model, so the reviewer and push get the real one.
        const { env } = api;
        if (!env) {
          throw new Error("No sandbox is attached to this run");
        }
        const dirty = await shell(
          env,
          `git -C ${REPO_DIR} status --porcelain`,
          context
        );
        if (dirty.trim()) {
          // Keep the file list in the sandbox. Tool results can appear in telemetry.
          return recoverableError(
            "Run `git status`, commit your remaining changes, then call submit_fix again."
          );
        }
        const head = await shell(
          env,
          `git -C ${REPO_DIR} rev-parse HEAD`,
          context
        );
        const commitSha = head.trim();
        // A commit already on the default branch means nothing was committed.
        // `--is-ancestor` exits 0 when HEAD is already on the default branch (nothing committed),
        // 1 when it isn't, and anything else when git can't tell.
        const check = await shell(
          env,
          `git -C ${REPO_DIR} merge-base --is-ancestor ${commitSha} origin/HEAD; echo "status=$?"`,
          context
        );
        const status = /status=(?<exit>\d+)\s*$/u.exec(check)?.groups?.exit;
        if (status === "0") {
          return recoverableError(
            "HEAD is already on the default branch. Commit your change before calling submit_fix again."
          );
        }
        if (status !== "1") {
          throw new Error(
            `Couldn't check the commit against the default branch: ${check}`
          );
        }
        const result: FixerResult = {
          outcome: "change_submitted",
          commitSha,
          summary: args.summary,
          testCommand: args.testCommand ?? "",
        };
        await onSubmit(result);
        return {
          output: [{ type: "text", text: `Recorded commit ${commitSha}.` }],
          details: result,
          control: { terminate: true },
        };
      },
    }),

  reviewer: (onSubmit) =>
    defineTool({
      name: SUBMIT_TOOL.reviewer,
      description: "Submit your review of the commit. Ends your work.",
      parameters: obj({
        decision: oneOf(["passed", "sent_back"] as const),
        summary: str({
          description:
            "For passed: what the change does, for the pull request body.",
        }),
        prTitle: opt(
          str({
            description:
              "For passed: the pull request title, under 70 characters.",
          })
        ),
        review: opt(
          str({
            description:
              "For sent_back: what the fixer must change, specifically.",
          })
        ),
      }),
      execute: async (args) => {
        const result: ReviewerResult =
          args.decision === "passed"
            ? {
                decision: "passed",
                summary: args.summary,
                prTitle: args.prTitle ?? args.summary.slice(0, 70),
                prSummary: args.summary,
              }
            : { decision: "sent_back", review: args.review ?? args.summary };
        await onSubmit(result);
        return {
          output: [{ type: "text", text: `Recorded: ${result.decision}.` }],
          details: result,
          control: { terminate: true },
        };
      },
    }),
};

/**
 * The role's own extension: its instructions and its submit tool. `onSubmit` gets each
 * accepted submission, so the agent object can hand the run's result to the ticket.
 */
export const roleExtension = <R extends AgentRole>(
  role: R,
  onSubmit: (result: AgentResultByRole[R]) => Promise<void>
): Extension =>
  defineExtension({
    name: role,
    // Sonnet 5.5 rejects forced tool choice. Both models must still submit a typed result.
    hooks:
      role === "triager" &&
      program.workers.triager.model === "anthropic/claude-haiku-5.5"
        ? [
            hook(GenerationTask, {
              beforeProviderRequest({ model, payload }) {
                if (
                  payload === null ||
                  typeof payload !== "object" ||
                  !("tools" in payload)
                ) {
                  return { payload };
                }
                const name = SUBMIT_TOOL.triager;
                const choice =
                  model.api === "anthropic-messages"
                    ? { type: "tool", name }
                    : { type: "function", function: { name } };
                return { payload: { ...payload, tool_choice: choice } };
              },
            }),
          ]
        : [],
    sections: [
      section("role", () => program.workers[role].instructions, { tag: false }),
    ],
    tools: [submissionTools[role](onSubmit)],
  });

/** Sentry resolves an issue whose key follows "Fix" in a commit, so a trace review never tells the agents that key. */
const withoutAppTicket = (evidence: EvidenceBundle, prompt: string) => {
  const ticket = evidence.trace?.ticket;
  return evidence.ticketKey.startsWith("trace:") && typeof ticket === "string"
    ? prompt.replaceAll(ticket, "the application ticket")
    : prompt;
};

const evidenceForPrompt = (evidence: EvidenceBundle) => {
  const data = JSON.stringify(evidence, null, 2);
  if (!evidence.factoryReview) {
    return data;
  }
  const focus = evidence.factoryReview.stuckTickets
    ? "Look for a shared cause across the stopped tickets. Report unrelated causes. A budget_spent stop means the next paid step exceeded the budget, even if the preceding command succeeded."
    : "Investigate this single run or error. A successful outcome can hide a workaround. Treat operator observations as leads to verify.";
  return `Investigate the Factory itself. ${focus}
Only propose a change for a reproducible problem. Otherwise report what you found. Work only in examples/coding-factory/js-pi-durable/, including runtime and infrastructure. Before you commit, run "export NODE_EXTRA_CA_CERTS=/etc/cloudflare/certs/cloudflare-containers-ca.crt && npx --yes pnpm@12 --dir tools/checker install --frozen-lockfile && node tools/checker/src/cli.ts ledger report" from the repository root, and include docs/system/ledger-table.md and docs/system/metrics.csv if it changed them. Never turn off certificate verification. Include a regression test in a .test.ts file or a replay in scenarios/run.ts or emulate.yaml. Prove it fails before and passes after. Preserve budgets, permissions, security checks and human merge approval. Never include private inputs or transcripts.
${data}`;
};

export const triagerPrompt = (input: {
  readonly evidence: EvidenceBundle;
  readonly repos: readonly string[];
  readonly previousFixContext?: string;
  readonly hint?: string;
}): string =>
  withoutAppTicket(
    input.evidence,
    [
      `Issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle}`,
      `Repositories the factory may change: ${input.repos.join(", ")}`,
      hasText(input.hint) ? `A person added: ${input.hint}` : "",
      hasText(input.previousFixContext)
        ? `An earlier attempt: ${input.previousFixContext}`
        : "",
      `Evidence:\n${evidenceForPrompt(input.evidence)}`,
    ]
      .filter(Boolean)
      .join("\n\n")
  );

export const fixerPrompt = (input: {
  readonly goal: FixLoopGoal;
  readonly evidence: EvidenceBundle;
  readonly triage: string;
  readonly round: number;
  readonly review?: string;
  readonly ciOrPrFeedback?: string;
  readonly hint?: string;
}): string =>
  withoutAppTicket(
    input.evidence,
    [
      `${input.goal === "instrument" ? "Instrumentation only for" : "Fix"} issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle} (round ${input.round}).`,
      `Triage: ${input.triage}`,
      hasText(input.review)
        ? `The reviewer sent your last commit back:\n${input.review}`
        : "",
      hasText(input.ciOrPrFeedback)
        ? `Feedback from CI or the pull request:\n${input.ciOrPrFeedback}`
        : "",
      hasText(input.hint) ? `A person added: ${input.hint}` : "",
      input.round === 1
        ? `Evidence:\n${evidenceForPrompt(input.evidence)}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
  );

export const reviewerPrompt = (input: {
  readonly instrumentation?: string;
  readonly evidence: EvidenceBundle;
  readonly commitSha: string;
  readonly round: number;
  readonly hint?: string;
}): string =>
  withoutAppTicket(
    input.evidence,
    [
      hasText(input.hint) ? `A person added: ${input.hint}` : "",
      hasText(input.instrumentation)
        ? `Instrumentation only. Verify the requested signal: ${input.instrumentation}`
        : "",
      `Review commit ${input.commitSha} for issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle} (round ${input.round}).`,
      input.round === 1
        ? `Evidence:\n${evidenceForPrompt(input.evidence)}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
  );
