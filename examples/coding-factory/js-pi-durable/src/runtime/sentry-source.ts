// Sentry as a ticket source: its internal integration's webhooks, and the issue reads and
// writes a ticket asks for. Sentry's short ID is the ticket key.
import { SentryApiError } from "../adapters/sentry-api.ts";
import { decodeSentryWebhook, validSentrySignature } from "../adapters/sentry-webhooks.ts";
import { evidenceBundle, traceIdOf } from "../adapters/sentry-evidence.ts";
import type { CommandId, EvidenceBundle, TicketKey } from "../core/factory-types.ts";
import { SourceCallError, type SourceIssue, type TicketSource } from "../seams/ticket-source.ts";
import { markDelivery, recordDrop } from "../sentry/telemetry.ts";
import { sentryApiOf, setupStateOf, watchedProjectsOf } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** Sentry's largest issue and alert payloads are a few kilobytes. */
const MAX_WEBHOOK_BYTES = 256 * 1024;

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
    if (!/^[0-9a-f]{64}$/.test(signature)) {
      return new Response("bad signature", { status: 401 });
    }
    const body = await readLimited(request, MAX_WEBHOOK_BYTES);
    if (body === undefined) {
      return new Response("body too large", { status: 413 });
    }
    // The signature covers the bytes Sentry sent, so check them before decoding.
    if (!(await validSentrySignature(body, signature, env.SENTRY_WEBHOOK_SECRET ?? ""))) {
      return new Response("bad signature", { status: 401 });
    }

    const resource = request.headers.get("sentry-hook-resource") ?? "";
    const requestId = request.headers.get("request-id");
    if (!requestId) {
      return new Response("missing request-id", { status: 400 });
    }
    markDelivery(requestId, resource);

    if (setupStateOf(env).kind !== "ready") {
      recordDrop(`sentry ${resource}`, "setup_not_ready");
      return new Response(null, { status: 204 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response("body is not JSON", { status: 400 });
    }
    const decoded = decodeSentryWebhook(resource, requestId, payload, watchedProjectsOf(env));
    switch (decoded.route) {
      case "drop":
        recordDrop(`sentry ${resource}`, decoded.reason);
        break;
      case "inbox":
        // Named by numeric issue id only; the inbox finds the ticket key, then hands it on.
        await env.INBOX.getByName(decoded.webhook.issueId).receive(decoded.webhook);
        break;
      case "ticket":
        await env.TICKET.getByName(decoded.webhook.ticketKey).receive(decoded.webhook);
        break;
    }
    return new Response(null, { status: 204 });
  }

  async readIssue(ticketKey: TicketKey): Promise<SourceIssue> {
    const issue = await this.#call(() => sentryApiOf(this.#env).getIssueByShortId(ticketKey));
    return { ticketKey, status: issue.status, issueUrl: issue.url, title: issue.title, projectSlug: issue.projectSlug };
  }

  // Sentry's issue endpoints take the short ID in place of the numeric id, so no lookup.
  async claimIssue(input: { readonly ticketKey: TicketKey; readonly teamSlug: string }): Promise<void> {
    await this.#call(() => sentryApiOf(this.#env).assignToTeam(input.ticketKey, input.teamSlug));
  }

  async postNote(input: { readonly ticketKey: TicketKey; readonly body: string; readonly commandId: CommandId }): Promise<void> {
    await this.#call(() => sentryApiOf(this.#env).postNote(input.ticketKey, input.body, input.commandId));
  }

  async gatherEvidence(ticketKey: TicketKey): Promise<EvidenceBundle> {
    const api = sentryApiOf(this.#env);
    const issue = await this.readIssue(ticketKey);
    const event = await this.#call(() => api.getLatestEvent(ticketKey));
    const traceId = traceIdOf(event);
    // Logs add context: a read Sentry refuses (`needs_you`) is a missing signal, so the issue is still
    // triaged; a read that may pass later fails the command, and the ticket retries it.
    const logs = traceId
      ? await this.#call(() => api.getTraceLogs(traceId)).catch((error: unknown) => {
          if (error instanceof SourceCallError && error.retry === "needs_you") return null;
          throw error;
        })
      : null;
    return evidenceBundle({ ticketKey, title: issue.title, issueUrl: issue.issueUrl, event, traceId, logs });
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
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

/** The body's bytes, or undefined once it passes `maxBytes`. */
async function readLimited(request: Request, maxBytes: number): Promise<Uint8Array | undefined> {
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
