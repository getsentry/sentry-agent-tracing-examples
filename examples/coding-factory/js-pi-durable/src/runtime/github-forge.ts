// GitHub as the code forge: its repository webhooks, and the pull requests and branches a
// ticket asks for, through the factory's GitHub App.
import type { GitHubPull } from "../adapters/github-api.ts";
import { decodeGitHubWebhook } from "../adapters/github-webhooks.ts";
import type { GitHubFeedback } from "../adapters/github-webhooks.ts";
import {
  readLimited,
  validWebhookSignature,
} from "../adapters/webhook-request.ts";
import { asTicketKey } from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import { parseFactoryBranchName } from "../machines/command-id.ts";
import { ForgeCallError } from "../seams/code-forge.ts";
import type {
  CodeForge,
  ForgePullRequestSnapshot,
  OpenPullRequestInput,
  TicketBranch,
  VerifiedForgeWebhook,
} from "../seams/code-forge.ts";
import { markDelivery, recordDrop } from "../sentry/telemetry.ts";
import {
  factoryReposOf,
  gitHubApiOf,
  configuredStage,
  setupStateOf,
  stageOf,
} from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** GitHub's payloads for these events are tens of kilobytes; a long pull request body adds more. */
const MAX_WEBHOOK_BYTES = 2 * 1024 * 1024;

/** How much CI output the fixer is given. */
const MAX_CI_EXCERPT = 8000;

export class GitHubForge implements CodeForge {
  readonly name = "github";
  readonly #env: FactoryWorkerEnv;

  constructor(env: FactoryWorkerEnv) {
    this.#env = env;
  }

  async receiveWebhook(request: Request): Promise<Response> {
    const env = this.#env;
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    const body = await readLimited(request, MAX_WEBHOOK_BYTES);
    if (body === undefined) {
      return new Response("body too large", { status: 413 });
    }
    if (
      !(await validWebhookSignature(
        body,
        signature.replace(/^sha256=/u, ""),
        env.GITHUB_WEBHOOK_SECRET ?? ""
      ))
    ) {
      return new Response("bad signature", { status: 401 });
    }
    const event = request.headers.get("x-github-event") ?? "";
    const delivery = request.headers.get("x-github-delivery");
    if (!hasText(delivery)) {
      return new Response("missing x-github-delivery", { status: 400 });
    }
    markDelivery(delivery, event);
    if (setupStateOf(await configuredStage(env)).kind !== "ready") {
      recordDrop(`github ${event}`, "setup_not_ready");
      return new Response(null, { status: 204 });
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response("body is not JSON", { status: 400 });
    }

    const decoded = decodeGitHubWebhook(event, delivery, payload);
    if (decoded.route === "drop") {
      recordDrop(`github ${event}`, decoded.reason);
      return new Response(null, { status: 204 });
    }
    const repo =
      decoded.route === "ticket" ? decoded.webhook.repo : decoded.feedback.repo;
    if (!factoryReposOf(env).has(repo)) {
      recordDrop(`github ${event}`, "wrong_repo");
      return new Response(null, { status: 204 });
    }
    const webhook =
      decoded.route === "ticket"
        ? decoded.webhook
        : await this.#feedback(decoded.feedback);
    // The branch says which stage and ticket it's for, so nothing is read for another's.
    const branch = webhook ? parseFactoryBranchName(webhook.branch) : null;
    if (!webhook || !branch || branch.stage !== stageOf(env)) {
      recordDrop(`github ${event}`, "not_this_stage");
      return new Response(null, { status: 204 });
    }
    const ticket = env.TICKET.getByName(asTicketKey(branch.branchKey));
    await ticket.receiveForge(await this.#withCiOutput(webhook), this.name);
    return new Response(null, { status: 204 });
  }

  async readPullRequest({
    repo,
    branch,
  }: TicketBranch): Promise<ForgePullRequestSnapshot> {
    const pulls = ownPulls(
      await gitHubApiOf(this.#env).pullsFrom(repo, branch),
      repo
    );
    // A branch is reused by a ticket's next attempt, so an open pull request comes before a past one.
    const pull =
      pulls.find((candidate) => candidate.state === "open") ?? pulls[0];
    if (!pull) {
      return { status: "none" };
    }
    const pullStatus = () => {
      if (hasText(pull.merged_at)) {
        return "merged";
      }
      if (pull.state === "open") {
        return "open";
      }
      return "closed";
    };
    return {
      status: pullStatus(),
      mergedAt: pull.merged_at ?? undefined,
      mergeCommitSha: hasText(pull.merged_at)
        ? (pull.merge_commit_sha ?? undefined)
        : undefined,
      prNumber: pull.number,
      prUrl: pull.html_url,
    };
  }

  async openDraftPullRequest(
    input: OpenPullRequestInput
  ): Promise<{ readonly prNumber: number; readonly prUrl: string }> {
    const api = gitHubApiOf(this.#env);
    const open = await this.#openPull(input);
    if (open) {
      return { prNumber: open.number, prUrl: open.html_url };
    }
    const base = await api.defaultBranch(input.repo);
    try {
      const pull = await api.openDraft(input.repo, {
        head: input.branch,
        base,
        title: input.title.replaceAll(/\s+/gu, " ").slice(0, 200),
        body: withoutMentions(input.body),
      });
      return { prNumber: pull.number, prUrl: pull.html_url };
    } catch (error) {
      // A retry after a lost answer finds the pull request already there.
      const opened =
        error instanceof ForgeCallError && error.status === 422
          ? await this.#openPull(input)
          : undefined;
      if (!opened) {
        throw error;
      }
      return { prNumber: opened.number, prUrl: opened.html_url };
    }
  }

  async closePullRequest(ticket: TicketBranch): Promise<void> {
    const open = await this.#openPull(ticket);
    if (open) {
      await gitHubApiOf(this.#env).closePull(ticket.repo, open.number);
    }
  }

  async deleteBranch({ repo, branch }: TicketBranch): Promise<void> {
    await gitHubApiOf(this.#env).deleteBranch(repo, branch);
  }

  async #openPull({
    repo,
    branch,
  }: TicketBranch): Promise<GitHubPull | undefined> {
    const pulls = await gitHubApiOf(this.#env).pullsFrom(repo, branch);
    return ownPulls(pulls, repo).find((pull) => pull.state === "open");
  }

  /** Adds the branch, and whether the author may steer the factory, to a comment or review. */
  async #feedback(
    feedback: GitHubFeedback
  ): Promise<VerifiedForgeWebhook | null> {
    const api = gitHubApiOf(await configuredStage(this.#env));
    const { repo, prNumber } = feedback;
    const pull = await api.pull(repo, prNumber);
    if (
      pull.head.repo?.full_name !== repo ||
      parseFactoryBranchName(pull.head.ref)?.stage !== stageOf(this.#env)
    ) {
      return null;
    }
    const authorHasWriteAccess =
      !feedback.isBotAuthor && (await api.mayWrite(repo, feedback.author));
    const inline =
      feedback.reviewId === undefined || !authorHasWriteAccess
        ? []
        : await api.reviewComments(repo, prNumber, feedback.reviewId);
    return {
      kind: "pr_feedback",
      deliveryId: feedback.deliveryId,
      branch: pull.head.ref,
      prNumber,
      repo,
      commentBody: [
        feedback.body,
        ...inline.map(
          (comment) => `${comment.path}:${comment.line ?? "?"}: ${comment.body}`
        ),
      ]
        .filter(Boolean)
        .join("\n\n"),
      authorHasWriteAccess,
      isBotAuthor: feedback.isBotAuthor,
    };
  }

  /** Adds what the failed checks reported to a CI failure, for the fixer to read. */
  async #withCiOutput(
    webhook: VerifiedForgeWebhook
  ): Promise<VerifiedForgeWebhook> {
    if (webhook.kind !== "ci_completed" || webhook.conclusion !== "failure") {
      return webhook;
    }
    // The failure itself matters more than its output, so a failed read doesn't lose it.
    const logExcerpt = await this.#ciOutput(webhook).catch(() => "");
    return { ...webhook, logExcerpt: logExcerpt || "CI failed" };
  }

  async #ciOutput(
    webhook: Extract<VerifiedForgeWebhook, { kind: "ci_completed" }>
  ): Promise<string> {
    const api = gitHubApiOf(await configuredStage(this.#env));
    const checks = await api.checkRuns(webhook.repo, webhook.checkSuiteId);
    const failed = checks.filter(
      (check) =>
        check.conclusion === "failure" || check.conclusion === "timed_out"
    );
    const reports = await Promise.all(
      failed.map(async (check) => {
        const annotations = await api.annotations(webhook.repo, check.id);
        return [
          `Check "${check.name}" failed.`,
          check.output.title,
          check.output.summary,
          check.output.text,
          ...annotations.map(
            (note) => `${note.path}:${note.start_line}: ${note.message}`
          ),
        ]
          .filter(Boolean)
          .join("\n");
      })
    );
    return reports.join("\n\n").slice(0, MAX_CI_EXCERPT);
  }
}

/** GitHub ignores a `head` filter it can't read, so keep only the repository's own branches. */
const ownPulls = (
  pulls: readonly GitHubPull[],
  repo: string
): readonly GitHubPull[] =>
  pulls.filter((pull) => pull.head.repo?.full_name === repo);

/** Text an agent wrote must not notify people: a zero-width space after `@` stops the mention. */
const withoutMentions = (text: string): string =>
  text.replaceAll(/@(?=[A-Za-z0-9])/gu, "@​");
