/** Runs an example in a container and starts it when a request needs it. */

import { DurableObject } from "cloudflare:workers";

export interface Env {
  TICKET_ROUTER: DurableObjectNamespace<import("./ticket-router").TicketRouter>;
  STOREFRONT: DurableObjectNamespace<import("./storefront").Storefront>;
  EXAMPLE_RUNNER: DurableObjectNamespace<import("./examples").ExampleRunner>;
  OPENROUTER_API_KEY: string;
  SENTRY_DSN: string;
  /** The test sets this to a model with scripted replies. */
  MODEL_BASE_URL?: string;
  /** The test sets this to keep its chats out of the storefront's Sentry project. */
  STOREFRONT_SENTRY_DSN?: string;
}

export const ENVIRONMENT = "demo";
const SENTRY_ORG = "https://sentry-developer-experience.sentry.io";
const PORT = 3000;

export const traceLink = (traceId: string) => `${SENTRY_ORG}/explore/traces/trace/${traceId}/`;

export abstract class ExampleApp extends DurableObject<Env> {
  /** A path that answers 200 once the app can serve requests. */
  protected abstract readonly healthPath: string;
  protected readonly instance: ContainerStartupOptions["instance"] = "basic";
  /** Environment variables that only this example needs. */
  protected readonly variables: Record<string, string> = {};

  /** Settles when the app can answer. Requests that arrive during startup share it. */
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
    // Containers take plain HTTP. The host stays, because Next.js compares it with the page's origin.
    return container.getTcpPort(PORT).fetch(request.url.replace(/^https:/, "http:"), request);
  }

  private async startApp(container: Container): Promise<void> {
    container.start({
      image: container.images.app,
      instance: this.instance,
      enableInternet: true,
      env: {
        OPENROUTER_API_KEY: this.env.OPENROUTER_API_KEY,
        SENTRY_ENVIRONMENT: ENVIRONMENT,
        ...(this.env.MODEL_BASE_URL && { MODEL_BASE_URL: this.env.MODEL_BASE_URL }),
        ...this.variables,
      },
    });

    let cause: unknown;
    // The first start on a machine downloads the image, which took almost a minute for the largest one.
    const deadline = Date.now() + 150_000;
    while (container.running && Date.now() < deadline) {
      try {
        const signal = AbortSignal.timeout(2000);
        const health = await container.getTcpPort(PORT).fetch(`http://app${this.healthPath}`, { signal });
        if (health.ok) return;
      } catch (error) {
        cause = error;
      }
      await scheduler.wait(250);
    }
    // Stop a stuck app, so the next request starts a new one.
    if (container.running) await container.destroy();
    throw new Error(`${this.constructor.name} did not start.`, { cause });
  }
}
