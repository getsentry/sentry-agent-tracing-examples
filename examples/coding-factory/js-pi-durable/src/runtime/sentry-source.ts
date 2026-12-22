import { SentryApiError } from "../adapters/sentry-api.ts";
import {
  evidenceBundle,
  monitorOf,
  slimEvent,
  traceIdOf,
} from "../adapters/sentry-evidence.ts";
import { decodeSentryWebhook, inboxId } from "../adapters/sentry-webhooks.ts";
import {
  readLimited,
  validWebhookSignature,
} from "../adapters/webhook-request.ts";
import type { LoopConfig } from "../core/factory-config.ts";
import type {
  CommandId,
  EvidenceBundle,
  TicketKey,
} from "../core/factory-types.ts";
import type { MonitorEvidence } from "../core/monitor.ts";
// Sentry as a ticket source: its internal integration's webhooks, and the issue reads and
// writes a ticket asks for. Sentry's short ID is the ticket key.
import { stuckMonitor } from "../core/stuck-monitor.ts";
import { hasText } from "../core/text.ts";
import { SourceCallError } from "../seams/ticket-source.ts";
import type { SourceIssue, TicketSource } from "../seams/ticket-source.ts";
import { markDelivery, recordDrop } from "../sentry/telemetry.ts";
import {
  sentryApiOf,
  configuredStage,
  factoryConfig,
  loopOfProject,
  setupStateOf,
  watchedProjectsOf,
} from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** Sentry's largest issue and alert payloads are a few kilobytes. */
const MAX_WEBHOOK_BYTES = 256 * 1024;

// sentry-manual: operator-evidence
// Sentry uses microseconds. Date.parse handles the zone but drops the last three digits.
const eventMicros = (value: unknown) => {
  if (typeof value !== "string") {
    return Number.NaN;
  }
  const fraction = /[.]\d{3}(?<micros>\d{1,3})/u.exec(value)?.groups?.micros;
  return Date.parse(value) * 1000 + Number(fraction?.padEnd(3, "0") ?? 0);
};
// sentry-manual-end

export class SentryTicketSource implements TicketSource {
  readonly name = "sentry";
  readonly #env: FactoryWorkerEnv;

  constructor(env: FactoryWorkerEnv) {
    this.#env = env;
  }

  get projects(): readonly string[] {
    return [...watchedProjectsOf(this.#env).slugs];
  }

  async receiveWebhook(request: Request): Promise<Response> {
    const env = this.#env;
    const signature = request.headers.get("sentry-hook-signature") ?? "";
    if (!/^[0-9a-f]{64}$/u.test(signature)) {
      return new Response("bad signature", { status: 401 });
    }
    const body = await readLimited(request, MAX_WEBHOOK_BYTES);
    if (body === undefined) {
      return new Response("body too large", { status: 413 });
    }
    // The signature covers the bytes Sentry sent, so check them before decoding.
    if (
      !(await validWebhookSignature(
        body,
        signature,
        env.SENTRY_WEBHOOK_SECRET ?? ""
      ))
    ) {
      return new Response("bad signature", { status: 401 });
    }

    const resource = request.headers.get("sentry-hook-resource") ?? "";
    const requestId = request.headers.get("request-id");
    if (!hasText(requestId)) {
      return new Response("missing request-id", { status: 400 });
    }
    markDelivery(requestId, resource);

    if (setupStateOf(await configuredStage(env)).kind !== "ready") {
      recordDrop(`sentry ${resource}`, "setup_not_ready");
      return new Response(null, { status: 204 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response("body is not JSON", { status: 400 });
    }
    const decoded = decodeSentryWebhook(
      resource,
      requestId,
      payload,
      watchedProjectsOf(env)
    );
    switch (decoded.route) {
      case "drop": {
        recordDrop(`sentry ${resource}`, decoded.reason);
        break;
      }
      case "inbox": {
        // An incident and a numeric issue may share a number. Only the inbox looks up the ticket key.
        await env.INBOX.getByName(inboxId(decoded.webhook)).receive(
          decoded.webhook
        );
        break;
      }
      case "ticket": {
        await env.TICKET.getByName(decoded.webhook.ticketKey).receive(
          decoded.webhook
        );
        break;
      }
      default: {
        throw new Error("Unknown webhook route");
      }
    }
    return new Response(null, { status: 204 });
  }

  async readIssue(ticketKey: TicketKey): Promise<SourceIssue> {
    const issue = await SentryTicketSource.#call(() =>
      sentryApiOf(this.#env).getIssueByShortId(ticketKey)
    );
    return {
      ticketKey,
      status: issue.status,
      issueUrl: issue.url,
      title: issue.title,
      projectSlug: issue.projectSlug,
    };
  }

  // Sentry's issue endpoints take the short ID in place of the numeric id, so no lookup.
  async claimIssue(input: {
    readonly ticketKey: TicketKey;
    readonly teamSlug: string;
  }): Promise<void> {
    await SentryTicketSource.#call(() =>
      sentryApiOf(this.#env).assignToTeam(input.ticketKey, input.teamSlug)
    );
  }

  async postNote(input: {
    readonly ticketKey: TicketKey;
    readonly body: string;
    readonly commandId: CommandId;
  }): Promise<void> {
    await SentryTicketSource.#call(() =>
      sentryApiOf(this.#env).postNote(
        input.ticketKey,
        input.body,
        input.commandId
      )
    );
  }

  async gatherEvidence(
    ticketKey: TicketKey,
    eventNotBefore?: string
  ): Promise<EvidenceBundle> {
    const api = sentryApiOf(this.#env);
    const issue = await this.readIssue(ticketKey);
    const event = await SentryTicketSource.#call(() =>
      api.getLatestEvent(ticketKey)
    );
    // sentry-manual: monitor-evidence
    const monitor = monitorOf(event);
    // sentry-manual-end
    // sentry-manual: operator-evidence
    // A signed delivery can arrive before its event is indexed. Never fetch logs for the old trace.
    const earliest = eventMicros(eventNotBefore);
    if (!monitor && Number.isFinite(earliest)) {
      const created = eventMicros(event.dateCreated);
      if (!Number.isFinite(created) || created < earliest) {
        throw new SourceCallError(
          "retryable",
          "Waiting for the event that triggered this ticket"
        );
      }
    }
    // sentry-manual-end
    const traceId = traceIdOf(event);
    // sentry-manual: monitor-evidence
    const loop = loopOfProject(issue.projectSlug);
    const config = hasText(loop) ? factoryConfig.loops[loop] : undefined;
    const reviewing = config?.reviewStoppedTickets === true;
    if (reviewing && monitor) {
      return await this.#reviewEvidence(issue, monitor);
    }
    const trend = monitor
      ? await SentryTicketSource.#optional(() =>
          api.getMonitorTrend(issue.projectSlug, monitor)
        )
      : null;
    // sentry-manual-end

    const logs = hasText(traceId)
      ? await SentryTicketSource.#optional(() => api.getTraceLogs(traceId))
      : null;
    const latest = slimEvent(event);
    const evidence = {
      ...evidenceBundle({
        ticketKey,
        title: issue.title,
        issueUrl: issue.issueUrl,
        event: latest,
        monitor,
        trend,
        traceId,
        logs,
      }),
      ...(reviewing ? { factoryReview: {} } : {}),
    };
    return await this.#withSourceFile(
      evidence,
      issue.projectSlug,
      latest,
      config?.forge
    );
  }

  // sentry-manual: operator-evidence
  async #withSourceFile(
    evidence: EvidenceBundle,
    project: string,
    latest: ReturnType<typeof slimEvent>,
    forge: LoopConfig["forge"] | undefined
  ): Promise<EvidenceBundle> {
    const frame = latest.exceptions
      .flatMap((exception) => exception.frames)
      .findLast((entry) => entry.inApp && hasText(entry.file));
    if (forge?.kind !== "github" || !hasText(frame?.file)) {
      return evidence;
    }
    const source = await sentryApiOf(this.#env)
      .sourceForFrame(
        project,
        frame.file,
        typeof latest.platform === "string" ? latest.platform : "other"
      )
      .catch(() => null);
    if (!source) {
      return {
        ...evidence,
        sourceWarning: "Could not check the source file in Sentry.",
      };
    }
    if (
      !source.config ||
      !hasText(source.sourceUrl) ||
      !hasText(source.sourcePath)
    ) {
      return {
        ...evidence,
        sourceWarning: source.config
          ? "Sentry could not find the mapped file. Check the project’s code mappings."
          : "No Sentry code mapping matched the file where the error occurred.",
      };
    }
    const repo = source.config.repoName;
    if (
      source.config.provider.key !== "github" ||
      !forge.repos.includes(repo)
    ) {
      return {
        ...evidence,
        sourceWarning: "The mapped repository is outside this factory loop.",
      };
    }
    return { ...evidence, mappedSource: { repo, path: source.sourcePath } };
  }
  // sentry-manual-end

  // sentry-manual: monitor-evidence
  async #reviewEvidence(
    issue: SourceIssue,
    monitor: MonitorEvidence
  ): Promise<EvidenceBundle> {
    if (
      monitor.reading.signal !== "logs" ||
      monitor.query !== stuckMonitor.query ||
      monitor.aggregate !== stuckMonitor.aggregate
    ) {
      throw new SourceCallError(
        "needs_you",
        "Check the Factory stuck-ticket monitor settings."
      );
    }
    const examples = await SentryTicketSource.#call(() =>
      sentryApiOf(this.#env).stuckTickets(issue.projectSlug, monitor)
    );
    const minimum = stuckMonitor.threshold + 1;
    if (examples.length < minimum) {
      throw new SourceCallError(
        "needs_you",
        "Not enough distinct ticket traces in the monitor window. Check Explore before resuming."
      );
    }
    return {
      ...evidenceBundle({
        ticketKey: issue.ticketKey,
        title: issue.title,
        issueUrl: issue.issueUrl,
        monitor,
        event: null,
        traceId: undefined,
        logs: null,
        trend: null,
      }),
      factoryReview: { stuckTickets: examples.slice(0, minimum) },
    };
  }
  // sentry-manual-end

  // Missing access to optional evidence needn't block triage. Transient errors still retry.
  static async #optional<T>(run: () => Promise<T>): Promise<T | null> {
    try {
      return await SentryTicketSource.#call(run);
    } catch (error) {
      if (error instanceof SourceCallError && error.retry === "needs_you") {
        return null;
      }
      throw error;
    }
  }

  static async #call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof SentryApiError) {
        throw new SourceCallError(error.retry, error.reason);
      }
      throw error;
    }
  }
}
