// The Sentry REST calls the factory makes with its internal integration's token: read an
// issue, claim it for the factory team, and leave a note. Effect handles the timeout, the
// quick retries and the typed failure; callers get a plain Promise.
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

/** A failed Sentry call: `retryable` may pass later; `needs_you` won't until a person acts. */
export class SentryApiError extends Data.TaggedError("SentryApiError")<{
  readonly retry: "retryable" | "needs_you";
  readonly reason: string;
}> {}

/** The parts of an issue the factory reads. */
export interface SentryIssue {
  readonly issueId: string;
  readonly shortId: string;
  readonly title: string;
  readonly url: string;
  readonly projectSlug: string;
  readonly status: "unresolved" | "resolved" | "ignored";
  readonly substatus: string | null;
}

const IssueBody = Schema.Struct({
  id: Schema.String,
  shortId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  substatus: Schema.optional(Schema.NullOr(Schema.String)),
  permalink: Schema.optional(Schema.NullOr(Schema.String)),
  project: Schema.Struct({ slug: Schema.String }),
});

const ShortIdBody = Schema.Struct({ group: IssueBody });
const TeamBody = Schema.Struct({ id: Schema.String, slug: Schema.String });
const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const EventsBody = Schema.Struct({ data: Schema.Array(JsonObject) });
const CommentsBody = Schema.Array(Schema.Struct({ data: Schema.Struct({ text: Schema.optional(Schema.String) }) }));

export interface SentryApiOptions {
  readonly baseUrl: string;
  readonly org: string;
  readonly token: string | undefined;
}

const REQUEST_TIMEOUT = Duration.seconds(10);

export class SentryApi {
  readonly #options: SentryApiOptions;

  constructor(options: SentryApiOptions) {
    this.#options = options;
  }

  /** Reads an issue by its numeric id. */
  getIssue(issueId: string): Promise<SentryIssue> {
    return this.#run(
      this.#json("GET", `/organizations/${this.#options.org}/issues/${encodeURIComponent(issueId)}/`, IssueBody).pipe(
        Effect.map(toIssue),
      ),
    );
  }

  /** Reads an issue by its short ID, the ticket key. */
  getIssueByShortId(shortId: string): Promise<SentryIssue> {
    return this.#run(
      this.#json("GET", `/organizations/${this.#options.org}/shortids/${encodeURIComponent(shortId)}/`, ShortIdBody).pipe(
        Effect.map((body) => toIssue(body.group)),
      ),
    );
  }

  /** Assigns the issue (numeric id or short ID) to a team. Assigning the same team twice changes nothing (PRD 6.7). */
  assignToTeam(issue: string, teamSlug: string): Promise<void> {
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/`;
    return this.#run(
      this.#teamId(teamSlug).pipe(
        Effect.flatMap((teamId) => this.#json("PUT", path, Schema.Unknown, { assignedTo: `team:${teamId}` })),
        Effect.asVoid,
      ),
    );
  }

  /**
   * Leaves a note on the issue ending with the command id. If a note with that id is already
   * there, it does nothing, so the command is safe to send twice (PRD 6.7).
   */
  postNote(issue: string, body: string, commandId: string): Promise<void> {
    const marker = `[${commandId}]`;
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/comments/`;
    return this.#run(
      this.#json("GET", path, CommentsBody).pipe(
        Effect.flatMap((existing) =>
          existing.some((note) => note.data.text?.includes(marker))
            ? Effect.void
            : this.#json("POST", path, Schema.Unknown, { text: `${body}\n\n${marker}` }).pipe(Effect.asVoid),
        ),
      ),
    );
  }

  /** The issue's latest event, as Sentry's event API returns it (PRD 7.1). */
  getLatestEvent(issue: string): Promise<Record<string, unknown>> {
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/events/latest/`;
    return this.#run(this.#json("GET", path, JsonObject));
  }

  /** Up to 50 logs of one trace from the last 14 days, oldest first. */
  getTraceLogs(traceId: string): Promise<readonly Record<string, unknown>[]> {
    const query = new URLSearchParams({ dataset: "logs", query: `trace:${traceId}`, statsPeriod: "14d", per_page: "50", sort: "timestamp" });
    for (const field of ["timestamp", "severity", "message"]) query.append("field", field);
    const path = `/organizations/${this.#options.org}/events/?${query}`;
    return this.#run(this.#json("GET", path, EventsBody).pipe(Effect.map((body) => body.data)));
  }

  #teamId(teamSlug: string) {
    return this.#json("GET", `/teams/${this.#options.org}/${encodeURIComponent(teamSlug)}/`, TeamBody).pipe(
      Effect.map((team) => team.id),
    );
  }

  #json<A>(method: string, path: string, schema: Schema.Codec<A, unknown>, body?: unknown) {
    const { baseUrl, token } = this.#options;
    return Effect.gen(function* () {
      if (!token) {
        return yield* new SentryApiError({ retry: "needs_you", reason: "SENTRY_INTERNAL_TOKEN is not set for this stage" });
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(`${baseUrl}${path}`, {
            method,
            signal,
            headers: {
              authorization: `Bearer ${token}`,
              ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        catch: (cause) => new SentryApiError({ retry: "retryable", reason: `${method} ${path}: ${String(cause)}` }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: REQUEST_TIMEOUT,
          orElse: () => Effect.fail(new SentryApiError({ retry: "retryable", reason: `${method} ${path}: timed out` })),
        }),
      );
      if (!response.ok) {
        const reason = `${method} ${path}: HTTP ${response.status}`;
        // 401/403: the token is wrong or lacks a scope; 404: the issue or team is gone.
        const retry = response.status === 429 || response.status >= 500 ? "retryable" : "needs_you";
        return yield* new SentryApiError({ retry, reason });
      }
      if (response.status === 204) {
        return yield* Schema.decodeUnknownEffect(schema)(undefined).pipe(
          Effect.mapError(() => new SentryApiError({ retry: "retryable", reason: `${method} ${path}: empty body` })),
        );
      }
      const json = yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => new SentryApiError({ retry: "retryable", reason: `${method} ${path}: body is not JSON` }),
      });
      return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(
          (error) => new SentryApiError({ retry: "needs_you", reason: `${method} ${path}: unexpected body: ${error.message}` }),
        ),
      );
    });
  }

  #run<A>(effect: Effect.Effect<A, SentryApiError>): Promise<A> {
    return Effect.runPromise(
      effect.pipe(
        // Two quick retries for a blip; the ticket's alarm retries longer outages (PRD 6.7).
        Effect.retry({
          while: (error) => error.retry === "retryable",
          schedule: Schedule.exponential("500 millis"),
          times: 2,
        }),
      ),
    );
  }
}

function toIssue(body: typeof IssueBody.Type): SentryIssue {
  const status = body.status === "resolved" || body.status === "ignored" ? body.status : "unresolved";
  return {
    issueId: body.id,
    shortId: body.shortId,
    title: body.title,
    url: body.permalink ?? "",
    projectSlug: body.project.slug,
    status,
    substatus: body.substatus ?? null,
  };
}
