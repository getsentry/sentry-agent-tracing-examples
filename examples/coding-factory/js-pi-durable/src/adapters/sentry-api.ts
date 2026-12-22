// The Sentry REST calls the factory makes with its internal integration's token: read an
// issue, claim it for the factory team, and leave a note. Effect handles the timeout, the
// quick retries and the typed failure; callers get a plain Promise.

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import type { TicketActivity } from "../core/factory-screen.ts";
import type { MonitorEvidence } from "../core/monitor.ts";
import { observationWindow } from "../core/production.ts";
import type { ReleaseCheck } from "../core/production.ts";
import { hasText } from "../core/text.ts";
import { SentryApiError } from "./sentry-api-error.ts";

export { SentryApiError } from "./sentry-api-error.ts";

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
// sentry-manual: monitor-evidence
const TrendBody = Schema.Struct({
  timeSeries: Schema.Array(
    Schema.Struct({
      values: Schema.Array(
        Schema.Struct({
          timestamp: Schema.Number,
          value: Schema.NullOr(Schema.Number),
          incomplete: Schema.optional(Schema.Boolean),
        })
      ),
    })
  ),
});
// sentry-manual-end

const CommentsBody = Schema.Array(
  Schema.Struct({
    data: Schema.Struct({ text: Schema.optional(Schema.String) }),
  })
);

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

  // sentry-manual: monitor-evidence
  /** The workflow engine maps an incident identifier to the issue for that open period. */
  issueIdForIncident(identifier: string): Promise<string> {
    const path = `/organizations/${this.#options.org}/incident-groupopenperiod/?incident_identifier=${encodeURIComponent(identifier)}`;
    return SentryApi.#run(
      this.#json("GET", path, Schema.Struct({ groupId: Schema.String })).pipe(
        Effect.map((period) => period.groupId)
      )
    );
  }
  // sentry-manual-end

  /** Reads an issue by its numeric id. */
  getIssue(issueId: string): Promise<SentryIssue> {
    return SentryApi.#run(
      this.#json(
        "GET",
        `/organizations/${this.#options.org}/issues/${encodeURIComponent(issueId)}/`,
        IssueBody
      ).pipe(Effect.map(toIssue))
    );
  }

  /** Reads an issue by its short ID, the ticket key. */
  getIssueByShortId(shortId: string): Promise<SentryIssue> {
    return SentryApi.#run(
      this.#json(
        "GET",
        `/organizations/${this.#options.org}/shortids/${encodeURIComponent(shortId)}/`,
        ShortIdBody
      ).pipe(Effect.map((body) => toIssue(body.group)))
    );
  }

  /** Assigns the issue (numeric id or short ID) to a team. Assigning the same team twice changes nothing (PRD 6.7). */
  assignToTeam(issue: string, teamSlug: string): Promise<void> {
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/`;
    return SentryApi.#run(
      this.#teamId(teamSlug).pipe(
        Effect.flatMap((teamId) =>
          this.#json("PUT", path, Schema.Unknown, {
            assignedTo: `team:${teamId}`,
          })
        ),
        Effect.asVoid
      )
    );
  }

  /**
   * Leaves a note on the issue ending with the command id. If a note with that id is already
   * there, it does nothing, so the command is safe to send twice (PRD 6.7).
   */
  postNote(issue: string, body: string, commandId: string): Promise<void> {
    const marker = `[${commandId}]`;
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/comments/`;
    return SentryApi.#run(
      this.#json("GET", path, CommentsBody).pipe(
        Effect.flatMap((existing) =>
          existing.some((note) => note.data.text?.includes(marker) === true)
            ? Effect.void
            : this.#json("POST", path, Schema.Unknown, {
                text: `${body}\n\n${marker}`,
              }).pipe(Effect.asVoid)
        )
      )
    );
  }

  /** The issue's latest event, as Sentry's event API returns it (PRD 7.1). */
  getLatestEvent(issue: string): Promise<Record<string, unknown>> {
    const path = `/organizations/${this.#options.org}/issues/${encodeURIComponent(issue)}/events/latest/`;
    return SentryApi.#run(this.#json("GET", path, JsonObject));
  }

  // sentry-manual: operator-evidence
  /** Ask Sentry to resolve one application frame. Triage can continue if the lookup fails. */
  sourceForFrame(project: string, file: string, platform: string) {
    const query = new URLSearchParams({ file, platform });
    const path = `/projects/${this.#options.org}/${encodeURIComponent(project)}/stacktrace-link/?${query.toString()}`;
    return SentryApi.#run(
      this.#json(
        "GET",
        path,
        Schema.Struct({
          config: Schema.NullOr(
            Schema.Struct({
              repoName: Schema.String,
              provider: Schema.Struct({ key: Schema.String }),
            })
          ),
          sourcePath: Schema.optional(Schema.NullOr(Schema.String)),
          sourceUrl: Schema.NullOr(Schema.String),
        })
      )
    );
  }
  // sentry-manual-end

  // sentry-manual: monitor-evidence
  /** Read six complete intervals before detection, on this project only. */
  getMonitorTrend(project: string, monitor: MonitorEvidence) {
    const { signal, detectedAt, windowSeconds } = monitor.reading;
    const interval = windowSeconds * 1000;
    const end = Math.floor(Date.parse(detectedAt) / interval) * interval;
    const start = end - 6 * interval;
    const params = new URLSearchParams({
      project,
      dataset: signal === "metrics" ? "tracemetrics" : signal,
      query: monitor.query,
      yAxis: monitor.aggregate,
      interval: String(windowSeconds),
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    });
    if (hasText(monitor.environment)) {
      params.set("environment", monitor.environment);
    }
    const path = `/organizations/${this.#options.org}/events-timeseries/?${params.toString()}`;
    return SentryApi.#run(
      this.#json("GET", path, TrendBody).pipe(
        // Explore also returns a partial bucket that starts at the end of the requested range.
        Effect.map(
          (body) =>
            body.timeSeries[0]?.values.filter(
              ({ timestamp }) => timestamp >= start && timestamp < end
            ) ?? []
        )
      )
    );
  }
  // sentry-manual-end

  // sentry-manual: operator-evidence
  async agentTrace(
    project: string,
    ticket: string,
    run: NonNullable<TicketActivity["run"]>
  ) {
    const spans = async (query: string, fields: string[]) => {
      const params = new URLSearchParams({
        project,
        dataset: "spans",
        query,
        start: new Date(run.startedAt - 30_000).toISOString(),
        end: new Date(
          Math.min(Date.now(), run.finishedAt + 30_000)
        ).toISOString(),
        sort: "-timestamp",
        per_page: "100",
        sampling: "HIGHEST_ACCURACY",
      });
      for (const field of ["timestamp", ...fields]) {
        params.append("field", field);
      }
      const url = `/organizations/${this.#options.org}/events/?${params.toString()}`;
      const { data } = await SentryApi.#run(this.#json("GET", url, EventsBody));
      return data;
    };
    const agents = await spans(
      `span.op:gen_ai.invoke_agent factory.run_id:"${run.id}" gen_ai.conversation.id:"${ticket}"`,
      ["trace", "factory.run_id", "gen_ai.conversation.id", "gen_ai.agent.name"]
    );
    const traceId = agents.find(
      (row) =>
        row["factory.run_id"] === run.id &&
        row["gen_ai.conversation.id"] === ticket &&
        row["gen_ai.agent.name"] === run.role
    )?.trace;
    if (typeof traceId !== "string" || !/^[a-f0-9]{32}$/u.test(traceId)) {
      return null;
    }
    const tools = await spans(`trace:${traceId} span.op:gen_ai.execute_tool`, [
      "gen_ai.tool.name",
      "span.status",
      "span.duration",
    ]);
    return {
      traceId,
      url: `https://${this.#options.org}.sentry.io/explore/traces/trace/${traceId}/`,
      toolLimitReached: tools.length === 100,
      tools: tools.toReversed().map((row) => ({
        name: row["gen_ai.tool.name"],
        status: row["span.status"],
        durationMs: row["span.duration"],
      })),
    };
  }

  releaseCounts(path: ReleaseCheck, release: string, since: number) {
    const params = new URLSearchParams({
      project: path.project,
      environment: path.environment,
      dataset: "spans",
      query: `span.op:${path.operation} release:"${release}"`,
      start: new Date(since).toISOString(),
      end: new Date(
        Math.min(Date.now(), since + observationWindow)
      ).toISOString(),
    });
    for (const key of [...path.fields, "count()"]) {
      params.append("field", key);
    }
    const url = `/organizations/${this.#options.org}/events/?${params.toString()}`;
    return SentryApi.#run(
      this.#json("GET", url, EventsBody).pipe(Effect.map((body) => body.data))
    );
  }
  // sentry-manual-end

  // sentry-manual: monitor-evidence
  async stuckTickets(project: string, monitor: MonitorEvidence) {
    const end = Date.parse(monitor.reading.detectedAt);
    const params = new URLSearchParams({
      project,
      dataset: "logs",
      query: monitor.query,
      start: new Date(end - monitor.reading.windowSeconds * 1000).toISOString(),
      end: new Date(end).toISOString(),
      sort: "-timestamp",
      per_page: "100",
    });
    for (const key of [
      "timestamp",
      "factory.ticket_key",
      "factory.reason",
      "factory.stop_reason",
      "trace",
    ]) {
      params.append("field", key);
    }
    const path = `/organizations/${this.#options.org}/events/?${params.toString()}`;
    const { data } = await SentryApi.#run(this.#json("GET", path, EventsBody));
    const seen = new Set<string>();
    const tickets = [];
    for (const row of data) {
      const ticket = row["factory.ticket_key"];
      const reason = row["factory.reason"];
      const { trace } = row;
      if (
        typeof ticket !== "string" ||
        !/^[A-Z0-9-]+$/u.test(ticket) ||
        seen.has(ticket) ||
        typeof trace !== "string" ||
        !/^[a-f0-9]{32}$/u.test(trace)
      ) {
        continue;
      }
      // A command result can be followed by an error message with customer data.
      const cause =
        typeof reason === "string"
          ? /^[a-z_]+(?:: [a-z_]+)?(?= - |$)/u.exec(reason)?.[0]
          : undefined;
      const result = cause ?? "unknown";
      seen.add(ticket);
      tickets.push({
        ticket,
        cause:
          row["factory.stop_reason"] === "budget_spent"
            ? `budget_spent after ${result}`
            : result,
        traceUrl: `https://${this.#options.org}.sentry.io/explore/traces/trace/${trace}/`,
      });
    }
    return tickets;
  }
  // sentry-manual-end

  /** Up to 50 logs of one trace from the last 14 days, oldest first. */
  getTraceLogs(traceId: string): Promise<readonly Record<string, unknown>[]> {
    const query = new URLSearchParams({
      dataset: "logs",
      query: `trace:${traceId}`,
      statsPeriod: "14d",
      per_page: "50",
      sort: "timestamp",
    });
    for (const field of ["timestamp", "severity", "message"]) {
      query.append("field", field);
    }
    const path = `/organizations/${this.#options.org}/events/?${query.toString()}`;
    return SentryApi.#run(
      this.#json("GET", path, EventsBody).pipe(Effect.map((body) => body.data))
    );
  }

  #teamId(teamSlug: string) {
    return this.#json(
      "GET",
      `/teams/${this.#options.org}/${encodeURIComponent(teamSlug)}/`,
      TeamBody
    ).pipe(Effect.map((team) => team.id));
  }

  #json<A>(
    method: string,
    path: string,
    schema: Schema.Codec<A, unknown>,
    body?: unknown
  ) {
    // Query strings may include the private filters of a monitor.
    const [endpoint] = path.split("?");
    const { baseUrl, token } = this.#options;
    return Effect.gen(function* fetchSentry() {
      if (!hasText(token)) {
        return yield* new SentryApiError({
          retry: "needs_you",
          reason: "SENTRY_INTERNAL_TOKEN is not set for this stage",
        });
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(`${baseUrl}${path}`, {
            method,
            signal,
            headers: {
              authorization: `Bearer ${token}`,
              ...(body === undefined
                ? {}
                : { "content-type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        catch: (cause) =>
          new SentryApiError({
            cause,
            retry: "retryable",
            reason: `${method} ${endpoint}: ${String(cause)}`,
          }),
      }).pipe(
        Effect.timeoutOrElse({
          duration: REQUEST_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new SentryApiError({
                retry: "retryable",
                reason: `${method} ${endpoint}: timed out`,
              })
            ),
        })
      );
      if (!response.ok) {
        const reason = `${method} ${endpoint}: HTTP ${response.status}`;
        // 401/403: the token is wrong or lacks a scope; 404: the issue or team is gone.
        const retry =
          response.status === 429 || response.status >= 500
            ? "retryable"
            : "needs_you";
        return yield* new SentryApiError({ retry, reason });
      }
      const empty = response.status === 204;
      const json = empty
        ? undefined
        : yield* Effect.tryPromise({
            try: () => response.json(),
            catch: (cause) =>
              new SentryApiError({
                cause,
                retry: "retryable",
                reason: `${method} ${endpoint}: body is not JSON`,
              }),
          });
      return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(
          (cause) =>
            new SentryApiError({
              cause,
              retry: empty ? "retryable" : "needs_you",
              reason: empty
                ? `${method} ${endpoint}: empty body`
                : `${method} ${endpoint}: unexpected body: ${cause.message}`,
            })
        )
      );
    });
  }

  static #run<A>(effect: Effect.Effect<A, SentryApiError>): Promise<A> {
    return Effect.runPromise(
      effect.pipe(
        // Two quick retries for a blip; the ticket's alarm retries longer outages (PRD 6.7).
        Effect.retry({
          while: (error) => error.retry === "retryable",
          schedule: Schedule.exponential("500 millis"),
          times: 2,
        })
      )
    );
  }
}

const toIssue = (body: typeof IssueBody.Type): SentryIssue => {
  const status =
    body.status === "resolved" || body.status === "ignored"
      ? body.status
      : "unresolved";
  return {
    issueId: body.id,
    shortId: body.shortId,
    title: body.title,
    url: body.permalink ?? "",
    projectSlug: body.project.slug,
    status,
    substatus: body.substatus ?? null,
  };
};
