/** Runs the ticket router example in a container and links each run to its trace in Sentry. */

import * as Sentry from "@sentry/cloudflare";
import { DurableObject } from "cloudflare:workers";

import emails from "../public/ticket-router/emails.json";

interface Env {
  TICKET_ROUTER: DurableObjectNamespace<TicketRouter>;
  OPENROUTER_API_KEY: string;
  SENTRY_DSN: string;
  /** The test sets this to a model with scripted replies. */
  MODEL_BASE_URL?: string;
}

const PORT = 3000;
const SENTRY_ORG = "https://sentry-developer-experience.sentry.io";
const ENVIRONMENT = "demo";

export class TicketRouter extends DurableObject<Env> {
  /** Settles when the app can answer. Emails that arrive during startup share it. */
  private ready?: Promise<void>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container!;
    // After a deploy, the old container still runs the old image and may have lost its internet access.
    if (container.running) ctx.blockConcurrencyWhile(() => container.destroy());
  }

  async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container!;
    if (!container.running) this.ready = this.startApp(container);
    await this.ready;
    return container.getTcpPort(PORT).fetch(request);
  }

  private async startApp(container: Container): Promise<void> {
    container.start({
      image: container.images.app,
      instance: "basic",
      enableInternet: true,
      env: {
        OPENROUTER_API_KEY: this.env.OPENROUTER_API_KEY,
        SENTRY_DSN: this.env.SENTRY_DSN,
        SENTRY_ENVIRONMENT: ENVIRONMENT,
        ...(this.env.MODEL_BASE_URL && { MODEL_BASE_URL: this.env.MODEL_BASE_URL }),
      },
    });

    let cause: unknown;
    const deadline = Date.now() + 60_000;
    while (container.running && Date.now() < deadline) {
      try {
        const signal = AbortSignal.timeout(2000);
        const health = await container.getTcpPort(PORT).fetch("http://app/health", { signal });
        if (health.ok) return;
      } catch (error) {
        cause = error;
      }
      await scheduler.wait(250);
    }
    // Stop a stuck app, so the next email starts a new one.
    if (container.running) await container.destroy();
    throw new Error("The ticket router did not start.", { cause });
  }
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
  (env: Env) => ({ dsn: env.SENTRY_DSN, environment: ENVIRONMENT, tracesSampleRate: 1 }),
  {
    async fetch(request: Request, env: Env, _ctx: ExecutionContext) {
      const { pathname } = new URL(request.url);
      if (request.method === "POST" && pathname === "/api/ticket-router") return sendEmail(request, env);
      return new Response("Not found", { status: 404 });
    },
  },
);

export default {
  // Cloudflare adds the visitor's email, session token, IP address and time zone to each request.
  // Copy only what the demo needs, so Sentry never sees them.
  fetch({ url, method, body }, env, ctx) {
    return app.fetch(new Request(url, { method, body }), env, ctx);
  },
} satisfies ExportedHandler<Env>;
