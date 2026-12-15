// Decodes GitHub repository webhooks into what intake needs (PRD 6.3).

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { asDeliveryId } from "../core/factory-types.ts";
import type { DeliveryId } from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { VerifiedForgeWebhook } from "../seams/code-forge.ts";

/** The events each stage's repository webhook subscribes to (infra/github.ts). */
export const GITHUB_WEBHOOK_EVENTS = [
  "pull_request",
  "check_suite",
  "issue_comment",
  "pull_request_review",
] as const;

/** A person's words on a pull request. GitHub is asked for the branch and whether they may steer it. */
export interface GitHubFeedback {
  readonly deliveryId: DeliveryId;
  readonly repo: string;
  readonly prNumber: number;
  readonly author: string;
  readonly isBotAuthor: boolean;
  readonly body: string;
  /** Set for a review, whose inline comments are read too. */
  readonly reviewId?: number;
}

export type DecodedGitHubWebhook =
  | {
      readonly route: "ticket";
      readonly webhook: Exclude<VerifiedForgeWebhook, { kind: "pr_feedback" }>;
    }
  | { readonly route: "feedback"; readonly feedback: GitHubFeedback }
  | { readonly route: "drop"; readonly reason: string };

const Repo = Schema.Struct({ full_name: Schema.String });
const User = Schema.Struct({ login: Schema.String, type: Schema.String });
const Head = Schema.Struct({ ref: Schema.String, repo: Schema.NullOr(Repo) });

const PullRequestEvent = Schema.Struct({
  action: Schema.String,
  repository: Repo,
  pull_request: Schema.Struct({
    number: Schema.Number,
    merged: Schema.Boolean,
    merge_commit_sha: Schema.NullOr(Schema.String),
    merged_at: Schema.optional(Schema.NullOr(Schema.String)),
    head: Head,
  }),
});

const CheckSuiteEvent = Schema.Struct({
  action: Schema.String,
  repository: Repo,
  check_suite: Schema.Struct({
    id: Schema.Number,
    head_branch: Schema.NullOr(Schema.String),
    head_sha: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
  }),
});

const CommentEvent = Schema.Struct({
  action: Schema.String,
  repository: Repo,
  issue: Schema.Struct({
    number: Schema.Number,
    pull_request: Schema.optional(Schema.Unknown),
  }),
  comment: Schema.Struct({ body: Schema.NullOr(Schema.String), user: User }),
});

const ReviewEvent = Schema.Struct({
  action: Schema.String,
  repository: Repo,
  pull_request: Schema.Struct({ number: Schema.Number }),
  review: Schema.Struct({
    id: Schema.Number,
    state: Schema.String,
    body: Schema.NullOr(Schema.String),
    user: User,
  }),
});

const drop = (reason: string): DecodedGitHubWebhook => ({
  route: "drop",
  reason,
});

export const decodeGitHubWebhook = (
  event: string,
  delivery: string,
  payload: unknown
): DecodedGitHubWebhook => {
  const deliveryId = asDeliveryId(delivery);
  const pullRequest = (): DecodedGitHubWebhook => {
    const decoded = Schema.decodeUnknownOption(PullRequestEvent)(payload);
    if (Option.isNone(decoded)) {
      return drop("unexpected_body");
    }
    const { action, repository, pull_request: pr } = decoded.value;
    if (action !== "closed") {
      return drop(`pull_request ${action}`);
    }
    // A fork's branch can have any name, a ticket's included.
    if (pr.head.repo?.full_name !== repository.full_name) {
      return drop("from_a_fork");
    }
    const common = {
      deliveryId,
      branch: pr.head.ref,
      prNumber: pr.number,
      repo: repository.full_name,
    };
    return {
      route: "ticket",
      webhook: pr.merged
        ? {
            kind: "pr_merged",
            ...common,
            mergeCommitSha: pr.merge_commit_sha ?? undefined,
            mergedAt: pr.merged_at ?? undefined,
          }
        : { kind: "pr_closed", ...common },
    };
  };

  switch (event) {
    case "pull_request": {
      return pullRequest();
    }
    case "check_suite": {
      const decoded = Schema.decodeUnknownOption(CheckSuiteEvent)(payload);
      if (Option.isNone(decoded)) {
        return drop("unexpected_body");
      }
      const { action, repository, check_suite: suite } = decoded.value;
      if (action !== "completed") {
        return drop(`check_suite ${action}`);
      }
      if (!hasText(suite.head_branch)) {
        return drop("no_branch");
      }
      return {
        route: "ticket",
        webhook: {
          kind: "ci_completed",
          deliveryId,
          branch: suite.head_branch,
          repo: repository.full_name,
          conclusion: conclusionOf(suite.conclusion),
          checkSuiteId: suite.id,
          headSha: suite.head_sha,
        },
      };
    }
    case "issue_comment": {
      const decoded = Schema.decodeUnknownOption(CommentEvent)(payload);
      if (Option.isNone(decoded)) {
        return drop("unexpected_body");
      }
      const { action, repository, issue, comment } = decoded.value;
      if (action !== "created") {
        return drop(`issue_comment ${action}`);
      }
      if (issue.pull_request === undefined || issue.pull_request === null) {
        return drop("not_a_pull_request");
      }
      return {
        route: "feedback",
        feedback: {
          deliveryId,
          repo: repository.full_name,
          prNumber: issue.number,
          author: comment.user.login,
          isBotAuthor: comment.user.type === "Bot",
          body: comment.body ?? "",
        },
      };
    }
    case "pull_request_review": {
      const decoded = Schema.decodeUnknownOption(ReviewEvent)(payload);
      if (Option.isNone(decoded)) {
        return drop("unexpected_body");
      }
      const { action, repository, pull_request: pr, review } = decoded.value;
      if (action !== "submitted") {
        return drop(`pull_request_review ${action}`);
      }
      if (review.state !== "changes_requested") {
        return drop(`review_${review.state}`);
      }
      return {
        route: "feedback",
        feedback: {
          deliveryId,
          repo: repository.full_name,
          prNumber: pr.number,
          author: review.user.login,
          isBotAuthor: review.user.type === "Bot",
          body: review.body ?? "",
          reviewId: review.id,
        },
      };
    }
    default: {
      return drop(`event ${event}`);
    }
  }
};

const conclusionOf = (
  conclusion: string | null
): "success" | "failure" | "cancelled" => {
  switch (conclusion ?? "cancelled") {
    case "failure":
    case "timed_out":
    case "startup_failure": {
      return "failure";
    }
    case "success": {
      return "success";
    }
    default: {
      return "cancelled";
    }
  }
};
