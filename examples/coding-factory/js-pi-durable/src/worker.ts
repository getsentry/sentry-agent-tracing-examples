// The factory Worker (PRD 9.1): checks each Sentry webhook's signature, decodes it, and
// answers only after the ticket (or the issue's inbox) has saved it.
import { decodeSentryWebhook, validSentrySignature } from "./adapters/sentry-webhooks.ts";
import { CapacityObject as CapacityObjectBase } from "./runtime/capacity-object.ts";
import { IssueInboxObject as IssueInboxObjectBase } from "./runtime/issue-inbox-object.ts";
import { setupStateOf, stageOf, watchedProjectsOf } from "./runtime/stage.ts";
import { TicketObject as TicketObjectBase } from "./runtime/ticket-object.ts";
import type { FactoryWorkerEnv } from "./runtime/worker-env.ts";
import { markDelivery, recordDrop } from "./sentry/telemetry.ts";
import { instrumentFactoryDurableObject, withFactorySentry } from "./sentry/worker.ts";

export const TicketObject = instrumentFactoryDurableObject(TicketObjectBase);
export const CapacityObject = instrumentFactoryDurableObject(CapacityObjectBase);
export const IssueInboxObject = instrumentFactoryDurableObject(IssueInboxObjectBase);

/** Sentry's largest issue and alert payloads are a few kilobytes. */
const MAX_WEBHOOK_BYTES = 256 * 1024;

export default withFactorySentry<FactoryWorkerEnv>({
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;

    if (route === "POST /api/webhooks/sentry") {
      return sentryWebhook(request, env);
    }
    if (route === "GET /api/health") {
      return Response.json({ stage: stageOf(env), setup: setupStateOf(env).kind });
    }
    if (url.pathname.startsWith("/api/")) {
      return new Response("not found", { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
});

async function sentryWebhook(request: Request, env: FactoryWorkerEnv): Promise<Response> {
  // Check the signature before reading anything the body says.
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
      await env.INBOX.getByName(decoded.webhook.issueId).receive(decoded.webhook);
      break;
    case "ticket":
      await env.TICKET.getByName(decoded.webhook.ticketKey).receiveSentry(decoded.webhook);
      break;
  }
  return new Response(null, { status: 204 });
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
