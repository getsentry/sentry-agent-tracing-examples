// The three agents (PRD 7): what each is told, what it may use, and the `submit_*` tool that
// ends its run with a typed result. A run ends when the agent calls its submit tool, and the
// tool hands its result to the agent object, never the model's free text.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineExtension, defineTool, section, type Extension } from "@earendil-works/pi-durable";
import { getOrThrow, type ExecutionEnv } from "@earendil-works/pi-durable/env";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type {
  AgentResultByRole,
  AgentRole,
  EvidenceBundle,
  FixerResult,
  ReviewerResult,
  TriagerResult,
} from "../core/factory-types.ts";

/** The fixer's checkout inside the ticket's sandbox. */
export const REPO_DIR = "/workspace/repo";
/** The reviewer's own clone of the commit it reviews, so nothing it runs touches the fixer's checkout. */
export const REVIEW_DIR = "/workspace/review";

export const SUBMIT_TOOL: Record<AgentRole, string> = {
  triager: "submit_triage",
  fixer: "submit_fix",
  reviewer: "submit_review",
};

/** Tool rounds one run may take before pi ends it `unanswered` (PRD 7.2). */
export const MAX_TURNS: Record<AgentRole, number> = { triager: 4, fixer: 30, reviewer: 15 };

const TRIAGER_INSTRUCTIONS = `You are the triager of a coding factory that fixes production errors reported by Sentry.
Read the evidence about one Sentry issue and decide what the factory does with it:
- "fix": the evidence shows the cause well enough that a code change in one of the listed repositories can fix it.
- "instrument": it looks fixable, but the evidence lacks a signal (logs, a trace) needed to find the cause.
- "report": a person must act, such as a configuration or infrastructure problem outside the code; write what you found.
- "decline": not a real defect, or nothing the factory can do.
Call submit_triage exactly once with your decision. Don't write anything else.`;

const FIXER_INSTRUCTIONS = `You are the fixer of a coding factory. The repository is checked out at ${REPO_DIR} on the ticket's branch.
Fix the production error described in the task with the smallest change that removes its cause:
1. Read the code named by the stack trace and find the cause.
2. Change the code, and add or update one test that fails without your change.
3. Run the repository's tests and make them pass.
4. Commit everything with git (one commit, a short message naming the issue).
5. Call submit_fix with outcome "change_submitted" and the test command you ran.
If you can't fix it safely, call submit_fix with outcome "needs_you" and say why. Don't push; the factory pushes.`;

const REVIEWER_INSTRUCTIONS = `You are the reviewer of a coding factory. Another agent committed a fix; ${REVIEW_DIR} is a clone checked out at that commit.
Review the commit named in the task as a careful senior engineer would: does it fix the cause shown by the evidence,
is it the smallest sensible change, does its test fail without it, and does it break anything else?
Read the diff with \`git show\`, read the code around it, and run the tests. Never edit files or commit.
Call submit_review once: "passed" with a pull request title and summary, or "sent_back" with what the fixer must change.`;

const submitTriage = defineTool({
  name: SUBMIT_TOOL.triager,
  description: "Submit the triage decision for the issue. Ends your work.",
  parameters: obj({
    verdict: oneOf(["fix", "instrument", "report", "decline"] as const),
    summary: str({ description: "One or two sentences: what is wrong and why you decided this." }),
    targetRepo: opt(str({ description: "owner/name of the repository to change; required for fix and instrument." })),
    rootCauseHypothesis: opt(str({ description: "For fix: the cause the fixer should confirm." })),
    findings: opt(str({ description: "For report: what a person needs to know and do." })),
    reason: opt(str({ description: "For decline: why the factory should not act." })),
  }),
  execute: async (args) => {
    const result = toTriagerResult(args);
    return { output: [{ type: "text", text: `Recorded: ${result.verdict}.` }], details: asJsonDetails(result), control: { terminate: true } };
  },
});

const submitFix = defineTool({
  name: SUBMIT_TOOL.fixer,
  description: "Submit your fix after committing it, or say why you can't. Ends your work.",
  parameters: obj({
    outcome: oneOf(["change_submitted", "needs_you"] as const),
    summary: str({ description: "What you changed and why it fixes the cause." }),
    testCommand: opt(str({ description: "The test command you ran, for change_submitted." })),
    reason: opt(str({ description: "For needs_you: what stops you." })),
  }),
  execute: async (args, api, context) => {
    if (args.outcome === "needs_you") {
      const result: FixerResult = { outcome: "needs_you", summary: args.summary, reason: args.reason ?? args.summary };
      return { output: [{ type: "text", text: "Recorded." }], details: asJsonDetails(result), control: { terminate: true } };
    }
    // The commit is read from git, not from the model, so the reviewer and push get the real one.
    const env = api.env;
    if (!env) throw new Error("No sandbox is attached to this run");
    const dirty = await shell(env, `git -C ${REPO_DIR} status --porcelain`, context);
    if (dirty.trim()) {
      throw new Error(`Uncommitted changes remain; commit them first:\n${dirty}`);
    }
    const commitSha = (await shell(env, `git -C ${REPO_DIR} rev-parse HEAD`, context)).trim();
    // A commit already on the default branch means nothing was committed.
    // `--is-ancestor` exits 0 when HEAD is already on the default branch (nothing committed),
    // 1 when it isn't, and anything else when git can't tell.
    const check = await shell(
      env,
      `git -C ${REPO_DIR} merge-base --is-ancestor ${commitSha} origin/HEAD; echo "status=$?"`,
      context,
    );
    const status = /status=(\d+)\s*$/.exec(check)?.[1];
    if (status === "0") {
      throw new Error("HEAD is the default branch's commit; commit your change first");
    }
    if (status !== "1") {
      throw new Error(`Couldn't check the commit against the default branch: ${check}`);
    }
    const result: FixerResult = {
      outcome: "change_submitted",
      commitSha,
      summary: args.summary,
      testCommand: args.testCommand ?? "",
    };
    return { output: [{ type: "text", text: `Recorded commit ${commitSha}.` }], details: asJsonDetails(result), control: { terminate: true } };
  },
});

const submitReview = defineTool({
  name: SUBMIT_TOOL.reviewer,
  description: "Submit your review of the commit. Ends your work.",
  parameters: obj({
    decision: oneOf(["passed", "sent_back"] as const),
    summary: str({ description: "For passed: what the change does, for the pull request body." }),
    prTitle: opt(str({ description: "For passed: the pull request title, under 70 characters." })),
    review: opt(str({ description: "For sent_back: what the fixer must change, specifically." })),
  }),
  execute: async (args) => {
    const result: ReviewerResult =
      args.decision === "passed"
        ? { decision: "passed", summary: args.summary, prTitle: args.prTitle ?? args.summary.slice(0, 70), prSummary: args.summary }
        : { decision: "sent_back", review: args.review ?? args.summary };
    return { output: [{ type: "text", text: `Recorded: ${result.decision}.` }], details: asJsonDetails(result), control: { terminate: true } };
  },
});

function toTriagerResult(args: {
  readonly verdict: TriagerResult["verdict"];
  readonly summary: string;
  readonly targetRepo?: string;
  readonly rootCauseHypothesis?: string;
  readonly findings?: string;
  readonly reason?: string;
}): TriagerResult {
  switch (args.verdict) {
    case "fix":
    case "instrument":
      if (!args.targetRepo) throw new Error(`targetRepo is required for ${args.verdict}`);
      return args.verdict === "fix"
        ? { verdict: "fix", summary: args.summary, targetRepo: args.targetRepo, rootCauseHypothesis: args.rootCauseHypothesis ?? "" }
        : { verdict: "instrument", summary: args.summary, targetRepo: args.targetRepo, missingSignals: [] };
    case "report":
      return { verdict: "report", summary: args.summary, findings: args.findings ?? args.summary };
    case "decline":
      return { verdict: "decline", summary: args.summary, reason: args.reason ?? args.summary };
  }
}

/** A result type is plain JSON; its readonly arrays just don't satisfy JsonValue's mutable ones. */
function asJsonDetails(result: TriagerResult | FixerResult | ReviewerResult): JsonValue {
  return result as unknown as JsonValue;
}

async function shell(env: ExecutionEnv, command: string, context: Context): Promise<string> {
  let output = "";
  const result = getOrThrow(await env.exec(command, { onOutput: (text) => (output += text) }, context));
  if (result.exitCode !== 0) throw new Error(`\`${command}\` exited with ${result.exitCode}: ${output}`);
  return output;
}

/**
 * The role's own extension: its instructions and its submit tool. `onSubmit` gets each
 * accepted submission, so the agent object can hand the run's result to the ticket.
 */
export function roleExtension<R extends AgentRole>(
  role: R,
  onSubmit: (result: AgentResultByRole[R]) => Promise<void>,
): Extension {
  const [instructions, tool] = (
    role === "triager"
      ? [TRIAGER_INSTRUCTIONS, submitTriage]
      : role === "fixer"
        ? [FIXER_INSTRUCTIONS, submitFix]
        : [REVIEWER_INSTRUCTIONS, submitReview]
  ) as [string, typeof submitTriage];
  return defineExtension({
    name: role,
    sections: [section("role", () => instructions, { tag: false })],
    tools: [
      defineTool({
        ...tool,
        execute: async (args, api, context) => {
          const result = await tool.execute(args, api, context);
          if (!("kind" in result && result.kind) && !result.isError && result.details) {
            await onSubmit(result.details as unknown as AgentResultByRole[R]);
          }
          return result;
        },
      }),
    ],
  });
}

const asJson = (value: unknown) => JSON.stringify(value, null, 2);

export function triagerPrompt(input: {
  readonly evidence: EvidenceBundle;
  readonly repos: readonly string[];
  readonly previousFixContext?: string;
  readonly hint?: string;
}): string {
  return [
    `Issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle}`,
    `Repositories the factory may change: ${input.repos.join(", ")}`,
    input.hint ? `A person added: ${input.hint}` : "",
    input.previousFixContext ? `An earlier attempt: ${input.previousFixContext}` : "",
    `Evidence:\n${asJson(input.evidence)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function fixerPrompt(input: {
  readonly evidence: EvidenceBundle;
  readonly triage: string;
  readonly round: number;
  readonly review?: string;
  readonly ciOrPrFeedback?: string;
  readonly hint?: string;
}): string {
  return [
    `Fix issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle} (round ${input.round}).`,
    `Triage: ${input.triage}`,
    input.review ? `The reviewer sent your last commit back:\n${input.review}` : "",
    input.ciOrPrFeedback ? `Feedback from CI or the pull request:\n${input.ciOrPrFeedback}` : "",
    input.hint ? `A person added: ${input.hint}` : "",
    input.round === 1 ? `Evidence:\n${asJson(input.evidence)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function reviewerPrompt(input: {
  readonly evidence: EvidenceBundle;
  readonly commitSha: string;
  readonly round: number;
  readonly hint?: string;
}): string {
  return [
    input.hint ? `A person added: ${input.hint}` : "",
    `Review commit ${input.commitSha} for issue ${input.evidence.ticketKey}: ${input.evidence.issueTitle} (round ${input.round}).`,
    input.round === 1 ? `Evidence:\n${asJson(input.evidence)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
