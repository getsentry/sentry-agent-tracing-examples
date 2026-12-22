/** The ticket router demo: sends a prepared email to the example and links the run to its trace. */

import * as Sentry from "@sentry/cloudflare";

import emails from "../web/emails.json";
import { ENVIRONMENT, type Env, ExampleApp } from "./example-app";

const SENTRY_ORG = "https://sentry-developer-experience.sentry.io";

export class TicketRouter extends ExampleApp {
  protected readonly healthPath = "/health";
  protected readonly variables = { SENTRY_DSN: this.env.SENTRY_DSN };
}

async function sendEmail(request: Request, env: Env): Promise<Response> {
  // Visitors pick an email instead of writing one, so nobody can use our model key for something else.
  const { email } = await request.json<{ email: string }>();
  if (!Object.hasOwn(emails, email)) return Response.json({ error: "Unknown email" }, { status: 400 });

  const ticketId = `demo-${crypto.randomUUID().slice(0, 8)}`;
  const traceId = Sentry.getActiveSpan()?.spanContext().traceId;
  const traceUrl = `${SENTRY_ORG}/explore/traces/trace/${traceId}/`;

  try {
    const response = await env.TICKET_ROUTER.getByName("ticket-router").fetch("http://app/emails", {
      method: "POST",
      headers: { "content-type": "application/json", ...Sentry.getTraceData() },
      body: JSON.stringify({ ticketId, body: emails[email as keyof typeof emails].body }),
    });
    if (!response.ok) throw new Error(`The ticket router answered ${response.status}.`);
    return Response.json({ ticketId, traceUrl, ...(await response.json<object>()) });
  } catch (error) {
    Sentry.captureException(error);
    return Response.json({ ticketId, traceUrl, error: "The app failed" }, { status: 502 });
  }
}

const app = Sentry.withSentry(
  // Both demos can run in one isolate, where the first request's Sentry client is reused.
  // The storefront's has no tracing, so this demo keeps its own.
  (env: Env) => ({ dsn: env.SENTRY_DSN, environment: ENVIRONMENT, tracesSampleRate: 1, cacheClient: false }),
  { fetch: (request: Request, env: Env, _ctx: ExecutionContext) => sendEmail(request, env) },
);

export function serveTicketRouter({ url, method, body }: Request, env: Env, ctx: ExecutionContext) {
  if (method !== "POST") return new Response("Not found", { status: 404 });
  // Cloudflare adds the visitor's email, session token, IP address and time zone to each request.
  // Copy only what the demo needs, so Sentry never sees them.
  return app.fetch(new Request(url, { method, body }), env, ctx);
}
