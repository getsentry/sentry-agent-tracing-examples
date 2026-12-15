// The factory Worker (PRD 9.1): passes each webhook to the ticket source or code forge it is for, which
// checks and decodes them and answers only after the ticket (or its own inbox) has saved them.

import { hasText } from "./core/text.ts";
import { CapacityObject as CapacityObjectBase } from "./runtime/capacity-object.ts";
import { factoryUi } from "./runtime/factory-ui.ts";
import { FixerAgent as FixerAgentBase } from "./runtime/fixer-agent.ts";
import { codeForgeNamed } from "./runtime/forges.ts";
import { IssueInboxObject as IssueInboxObjectBase } from "./runtime/issue-inbox-object.ts";
import { ReviewerAgent as ReviewerAgentBase } from "./runtime/reviewer-agent.ts";
import { SandboxObject as SandboxObjectBase } from "./runtime/sandbox-object.ts";
import { ticketSourceNamed } from "./runtime/sources.ts";
import { configuredStage, setupStateOf, stageOf } from "./runtime/stage.ts";
import { TicketObject as TicketObjectBase } from "./runtime/ticket-object.ts";
import { TriagerAgent as TriagerAgentBase } from "./runtime/triager-agent.ts";
import type { FactoryWorkerEnv } from "./runtime/worker-env.ts";
import {
  instrumentFactoryDurableObject,
  withFactorySentry,
} from "./sentry/worker.ts";

export { SetupObject } from "./runtime/setup-object.ts";
export { SandboxEgress } from "./runtime/sandbox-egress.ts";
export const TicketObject = instrumentFactoryDurableObject(TicketObjectBase);
export const CapacityObject =
  instrumentFactoryDurableObject(CapacityObjectBase);
export const IssueInboxObject =
  instrumentFactoryDurableObject(IssueInboxObjectBase);
export const SandboxObject = instrumentFactoryDurableObject(SandboxObjectBase);
export const TriagerAgent = instrumentFactoryDurableObject(TriagerAgentBase);
export const FixerAgent = instrumentFactoryDurableObject(FixerAgentBase);
export const ReviewerAgent = instrumentFactoryDurableObject(ReviewerAgentBase);

const WEBHOOK = /^\/api\/webhooks\/(?<sender>[a-z][a-z0-9-]*)$/u;

const traced = withFactorySentry<FactoryWorkerEnv>({
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;

    const sender =
      request.method === "POST"
        ? WEBHOOK.exec(url.pathname)?.groups?.sender
        : undefined;
    const receiver = hasText(sender)
      ? (ticketSourceNamed(env, sender) ?? codeForgeNamed(env, sender))
      : undefined;
    if (receiver) {
      return await receiver.receiveWebhook(request);
    }
    if (route === "GET /api/health") {
      return Response.json({
        stage: stageOf(env),
        setup: setupStateOf(await configuredStage(env)).kind,
      });
    }
    if (url.pathname.startsWith("/api/")) {
      return new Response("not found", { status: 404 });
    }
    return await env.ASSETS.fetch(request);
  },
});

// OAuth codes and form values must stay out of request telemetry.
export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/factory" || pathname.startsWith("/api/factory/")) {
      return factoryUi(request, env);
    }
    return traced.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<FactoryWorkerEnv>;
