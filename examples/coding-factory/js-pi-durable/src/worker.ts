// The factory Worker (PRD 9.1): passes each ticket source's webhooks to that source, which
// checks and decodes them and answers only after the ticket (or its own inbox) has saved them.
import { CapacityObject as CapacityObjectBase } from "./runtime/capacity-object.ts";
import { IssueInboxObject as IssueInboxObjectBase } from "./runtime/issue-inbox-object.ts";
import { ticketSourceNamed } from "./runtime/sources.ts";
import { setupStateOf, stageOf } from "./runtime/stage.ts";
import { TicketObject as TicketObjectBase } from "./runtime/ticket-object.ts";
import type { FactoryWorkerEnv } from "./runtime/worker-env.ts";
import { instrumentFactoryDurableObject, withFactorySentry } from "./sentry/worker.ts";

export const TicketObject = instrumentFactoryDurableObject(TicketObjectBase);
export const CapacityObject = instrumentFactoryDurableObject(CapacityObjectBase);
export const IssueInboxObject = instrumentFactoryDurableObject(IssueInboxObjectBase);

const SOURCE_WEBHOOK = /^\/api\/webhooks\/([a-z][a-z0-9-]*)$/;

export default withFactorySentry<FactoryWorkerEnv>({
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;

    const sourceName = request.method === "POST" ? SOURCE_WEBHOOK.exec(url.pathname)?.[1] : undefined;
    const source = sourceName ? ticketSourceNamed(env, sourceName) : undefined;
    if (source) {
      return source.receiveWebhook(request);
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
