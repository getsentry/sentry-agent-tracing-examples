// The GitHub REST calls the factory makes as its GitHub App: it signs in as the App, gets a
// token for one repository, and reads or writes pull requests, branches and checks there.
import { createSign } from "node:crypto";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { hasText } from "../core/text.ts";
import { ForgeCallError } from "../seams/code-forge.ts";

export interface GitHubApiOptions {
  readonly baseUrl: string;
  readonly appId: string | undefined;
  /** The App's PEM private key. */
  readonly privateKey: string | undefined;
}

const InstallationBody = Schema.Struct({ id: Schema.Number });
const TokenBody = Schema.Struct({
  token: Schema.String,
  expires_at: Schema.String,
});
const RepoBody = Schema.Struct({ default_branch: Schema.String });
const PullBody = Schema.Struct({
  number: Schema.Number,
  html_url: Schema.String,
  state: Schema.String,
  merge_commit_sha: Schema.optional(Schema.NullOr(Schema.String)),
  merged_at: Schema.optional(Schema.NullOr(Schema.String)),
  head: Schema.Struct({
    ref: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
  }),
});
const PermissionBody = Schema.Struct({ permission: Schema.String });
const ReviewCommentsBody = Schema.Array(
  Schema.Struct({
    path: Schema.String,
    line: Schema.optional(Schema.NullOr(Schema.Number)),
    body: Schema.String,
  })
);
const CheckRunsBody = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      output: Schema.Struct({
        title: Schema.NullOr(Schema.String),
        summary: Schema.NullOr(Schema.String),
        text: Schema.NullOr(Schema.String),
      }),
    })
  ),
});
const AnnotationsBody = Schema.Array(
  Schema.Struct({
    path: Schema.String,
    start_line: Schema.Number,
    message: Schema.String,
  })
);

export type GitHubPull = typeof PullBody.Type;

const REQUEST_TIMEOUT = Duration.seconds(10);
/** A token is replaced this long before GitHub expires it. */
const TOKEN_MARGIN_MS = 5 * 60_000;

/** Tokens by App and repository, kept as long as this Worker isolate lives. */
const tokens = new Map<
  string,
  { readonly token: string; readonly expiresAt: number }
>();

export class GitHubApi {
  readonly #options: GitHubApiOptions;

  constructor(options: GitHubApiOptions) {
    this.#options = options;
  }

  /** A token that can act only on `repo`, with the App's permissions. */
  repoToken(repo: string): Promise<string> {
    return run(this.#token(repo));
  }

  defaultBranch(repo: string): Promise<string> {
    return run(
      this.#json(repo, "GET", "", RepoBody).pipe(
        Effect.map((body) => body.default_branch)
      )
    );
  }

  /** The pull requests from `branch`, newest first. */
  pullsFrom(repo: string, branch: string): Promise<readonly GitHubPull[]> {
    const query = new URLSearchParams({
      head: `${repo.split("/")[0]}:${branch}`,
      state: "all",
      sort: "created",
      direction: "desc",
    });
    return run(
      this.#json(
        repo,
        "GET",
        `/pulls?${query.toString()}`,
        Schema.Array(PullBody)
      )
    );
  }

  pull(repo: string, number: number): Promise<GitHubPull> {
    return run(this.#json(repo, "GET", `/pulls/${number}`, PullBody));
  }

  openDraft(
    repo: string,
    input: {
      readonly head: string;
      readonly base: string;
      readonly title: string;
      readonly body: string;
    }
  ): Promise<GitHubPull> {
    return run(
      this.#json(repo, "POST", "/pulls", PullBody, { ...input, draft: true })
    );
  }

  closePull(repo: string, number: number): Promise<void> {
    return run(
      this.#json(repo, "PATCH", `/pulls/${number}`, Schema.Unknown, {
        state: "closed",
      }).pipe(Effect.asVoid)
    );
  }

  /** A branch that is already gone counts as deleted. */
  deleteBranch(repo: string, branch: string): Promise<void> {
    return run(
      this.#send(
        repo,
        "DELETE",
        `/git/refs/heads/${branch}`,
        undefined,
        [404, 422]
      ).pipe(Effect.asVoid)
    );
  }

  async mayWrite(repo: string, login: string): Promise<boolean> {
    const { permission } = await run(
      this.#json(
        repo,
        "GET",
        `/collaborators/${encodeURIComponent(login)}/permission`,
        PermissionBody
      )
    );
    return permission === "admin" || permission === "write";
  }

  reviewComments(repo: string, pull: number, reviewId: number) {
    return run(
      this.#json(
        repo,
        "GET",
        `/pulls/${pull}/reviews/${reviewId}/comments`,
        ReviewCommentsBody
      )
    );
  }

  async checkRuns(repo: string, suiteId: number) {
    const body = await run(
      this.#json(
        repo,
        "GET",
        `/check-suites/${suiteId}/check-runs`,
        CheckRunsBody
      )
    );
    return body.check_runs;
  }

  annotations(repo: string, checkRunId: number) {
    return run(
      this.#json(
        repo,
        "GET",
        `/check-runs/${checkRunId}/annotations`,
        AnnotationsBody
      )
    );
  }

  #json<A>(
    repo: string,
    method: string,
    path: string,
    schema: Schema.Codec<A, unknown>,
    body?: unknown
  ) {
    return this.#send(repo, method, path, body).pipe(
      Effect.flatMap((response) =>
        decode(response, schema, `${method} ${repo}${path}`)
      )
    );
  }

  #send(
    repo: string,
    method: string,
    path: string,
    body?: unknown,
    alsoOk: readonly number[] = []
  ) {
    return this.#token(repo).pipe(
      Effect.flatMap((token) =>
        call(
          `${this.#options.baseUrl}/repos/${repo}${path}`,
          method,
          token,
          body,
          alsoOk
        )
      ),
      Effect.tapError((failureDetail) =>
        Effect.sync(
          () =>
            failureDetail.status === 401 && tokens.delete(this.#tokenKey(repo))
        )
      )
    );
  }

  #tokenKey(repo: string): string {
    return `${this.#options.appId} ${repo}`;
  }

  #token(repo: string): Effect.Effect<string, ForgeCallError> {
    const saved = tokens.get(this.#tokenKey(repo));
    if (saved && saved.expiresAt - TOKEN_MARGIN_MS > Date.now()) {
      return Effect.succeed(saved.token);
    }
    const { baseUrl, appId, privateKey } = this.#options;
    return Effect.gen({ self: this }, function* createToken() {
      if (!hasText(appId) || !hasText(privateKey)) {
        return yield* Effect.fail(
          new ForgeCallError(
            "needs_you",
            "This stage has no GitHub App (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY)"
          )
        );
      }
      const jwt = yield* Effect.try({
        try: () => appJwt(appId, privateKey),
        catch: () =>
          new ForgeCallError(
            "needs_you",
            "GITHUB_APP_PRIVATE_KEY is not a usable private key"
          ),
      });
      const installation = yield* call(
        `${baseUrl}/repos/${repo}/installation`,
        "GET",
        jwt
      ).pipe(
        Effect.flatMap((response) =>
          decode(response, InstallationBody, "installation")
        ),
        Effect.mapError((error) =>
          error.status === 404
            ? new ForgeCallError(
                "needs_you",
                `The GitHub App isn't installed on ${repo}`,
                404
              )
            : error
        )
      );
      const granted = yield* call(
        `${baseUrl}/app/installations/${installation.id}/access_tokens`,
        "POST",
        jwt,
        {
          repositories: [repo.split("/")[1]],
        }
      ).pipe(
        Effect.flatMap((response) =>
          decode(response, TokenBody, "access token")
        )
      );
      tokens.set(this.#tokenKey(repo), {
        token: granted.token,
        expiresAt: Date.parse(granted.expires_at),
      });
      return granted.token;
    });
  }
}

/** The short-lived token that says "this is the App" (GitHub allows ten minutes). */
const encode = (value: unknown) =>
  new TextEncoder()
    .encode(JSON.stringify(value))
    .toBase64({ alphabet: "base64url", omitPadding: true });

const appJwt = (appId: string, privateKey: string): string => {
  const now = Math.floor(Date.now() / 1000);

  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now - 60, exp: now + 540, iss: appId })}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
};

const call = (
  url: string,
  method: string,
  token: string,
  body?: unknown,
  alsoOk: readonly number[] = []
) => {
  const what = `${method} ${new URL(url).pathname}`;
  return Effect.tryPromise({
    try: (signal) =>
      fetch(url, {
        method,
        signal,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "coding-factory",
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    catch: (cause) =>
      new ForgeCallError("retryable", `${what}: ${String(cause)}`),
  }).pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_TIMEOUT,
      orElse: () =>
        Effect.fail(new ForgeCallError("retryable", `${what}: timed out`)),
    }),
    Effect.flatMap((response) =>
      response.ok || alsoOk.includes(response.status)
        ? Effect.succeed(response)
        : failure(response, what)
    )
  );
};

const failure = (response: Response, what: string) =>
  Effect.promise(async () => {
    try {
      return await response.text();
    } catch {
      return "";
    }
  }).pipe(
    Effect.flatMap((text) => {
      const { status, headers } = response;
      // GitHub answers 403 both for "not allowed" and "too many requests".
      const limited =
        status === 429 ||
        headers.has("retry-after") ||
        headers.get("x-ratelimit-remaining") === "0";
      // A 401 may be a saved token GitHub has revoked; the retry gets a new one.
      const retry =
        limited || status === 401 || status >= 500 ? "retryable" : "needs_you";
      return Effect.fail(
        new ForgeCallError(
          retry,
          `${what}: HTTP ${status} ${text.slice(0, 300)}`,
          status
        )
      );
    })
  );

const decode = <A>(
  response: Response,
  schema: Schema.Codec<A, unknown>,
  what: string
) =>
  Effect.tryPromise({
    try: () => response.json<unknown>(),
    catch: () => new ForgeCallError("retryable", `${what}: body is not JSON`),
  }).pipe(
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(
          (problem) =>
            new ForgeCallError(
              "needs_you",
              `${what}: unexpected body: ${problem.message}`
            )
        )
      )
    )
  );

const run = <A>(effect: Effect.Effect<A, ForgeCallError>): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.retry({
        while: (error) => error.retry === "retryable",
        schedule: Schedule.exponential("500 millis"),
        times: 2,
      })
    )
  );
