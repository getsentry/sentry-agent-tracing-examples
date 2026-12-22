/** Runs the ticket router example in a container and links each run to its trace in Sentry. */

import * as Sentry from "@sentry/cloudflare";
import { DurableObject } from "cloudflare:workers";

import emails from "../public/emails.json";

interface Env {
  TICKET_ROUTER: DurableObjectNamespace<TicketRouter>;
  OPENROUTER_API_KEY: string;
  SENTRY_DSN: string;
}

const PORT = 3000;
const SENTRY_ORG = "https://sentry-developer-experience.sentry.io";
const ENVIRONMENT = "demo";

export class TicketRouter extends DurableObject<Env> {
  /** Settles when the app can answer. Emails that arrive during startup share it. */
  private ready?: Promise<void>;

  async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container!;
    this.ready ??= this.startApp(container);
    try {
      await this.ready;
    } catch (error) {
      this.ready = undefined;
      throw error;
    }
    await container.setInactivityTimeout(10 * 60_000);
    return container.getTcpPort(PORT).fetch(request);
  }

  private async startApp(container: Container): Promise<void> {
    // After a deploy, the old container still runs the old image and may have lost its internet access.
    if (container.running) await container.destroy();
    container.start({
      image: container.images.app,
      instance: "basic",
      enableInternet: true,
      env: {
        OPENROUTER_API_KEY: this.env.OPENROUTER_API_KEY,
        SENTRY_DSN: this.env.SENTRY_DSN,
        SENTRY_ENVIRONMENT: ENVIRONMENT,
      },
    });
    // The app went to sleep or crashed, so the next email starts it again.
    const stopped = () => (this.ready = undefined);
    container.monitor().then(stopped, stopped);

    let cause: unknown;
    for (const started = Date.now(); Date.now() - started < 60_000; await scheduler.wait(250)) {
      try {
        const signal = AbortSignal.timeout(2000);
        const health = await container.getTcpPort(PORT).fetch("http://app/health", { signal });
        if (health.ok) return;
      } catch (error) {
        cause = error;
      }
    }
    throw new Error("The ticket router did not start in 60 seconds.", { cause });
  }
}

async function sendEmail(request: Request, env: Env): Promise<Response> {
  // Visitors pick an email instead of writing one, so nobody can use our model key for something else.
  const { email } = await request.json<{ email: string }>();
  if (!Object.hasOwn(emails, email)) return Response.json({ error: "Unknown email" }, { status: 400 });

  const ticketId = `demo-${crypto.randomUUID().slice(0, 8)}`;
  const traceId = Sentry.getActiveSpan()?.spanContext().traceId;
  const traceUrl = `${SENTRY_ORG}/explore/traces/trace/${traceId}/`;

  const response = await env.TICKET_ROUTER.getByName("ticket-router").fetch("http://app/emails", {
    method: "POST",
    headers: { "content-type": "application/json", ...Sentry.getTraceData() },
    body: JSON.stringify({ ticketId, body: emails[email as keyof typeof emails].body }),
  });
  if (!response.ok) return Response.json({ ticketId, traceUrl, error: "The app failed" }, { status: 502 });
  return Response.json({ ticketId, traceUrl, ...(await response.json<object>()) });
}

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    environment: ENVIRONMENT,
    tracesSampleRate: 1,
    // The Okta sign-in adds the visitor's email and a session token to every request.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false },
  }),
  {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (request.method === "POST" && pathname === "/api/ticket-router") return sendEmail(request, env);
      return new Response("Not found", { status: 404 });
    },
  } satisfies ExportedHandler<Env>,
);
