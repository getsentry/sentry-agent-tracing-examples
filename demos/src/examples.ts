/** Runs any example that has no page of its own. One image holds them all, and each gets its own container. */

import * as Sentry from "@sentry/cloudflare";

import type { RunResult } from "../runner/result";
import { EXAMPLES } from "../web/examples";
import { ENVIRONMENT, type Env, ExampleApp, traceLink } from "./example-app";

export class ExampleRunner extends ExampleApp {
  protected readonly healthPath = "/health";
  protected readonly instance = { vcpu: 1, memoryMib: 2048, diskMb: 8000 };
  protected readonly variables = { SENTRY_DSN: this.env.SENTRY_DSN };
}

// Reports only errors. The examples send their own traces.
const app = Sentry.withSentry((env: Env) => ({ dsn: env.SENTRY_DSN, environment: ENVIRONMENT }), {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext) {
    // Visitors pick a run instead of writing a message, so nobody can use our model key for something else.
    const { example, run } = await request.json<{ example: string; run: string }>();
    const { runs = {} } = EXAMPLES.find(({ id }) => id === example) ?? {};
    if (!Object.hasOwn(runs, run)) return Response.json({ error: "Unknown run" }, { status: 400 });

    try {
      const body = JSON.stringify({ example, scenario: run });
      const response = await env.EXAMPLE_RUNNER.getByName(example).fetch("http://app/run", { method: "POST", body });
      if (!response.ok) throw new Error(`${example} answered ${response.status}.`);
      const { ok, output, traceIds } = await response.json<RunResult>();
      if (!ok) Sentry.captureMessage(`${example} failed its ${run} run.`, "error");
      return Response.json({ ok, output, traceUrls: traceIds.map(traceLink) });
    } catch (error) {
      Sentry.captureException(error);
      return Response.json({ error: "The example did not run" }, { status: 502 });
    }
  },
});

export function serveExamples({ url, method, body }: Request, env: Env, ctx: ExecutionContext) {
  if (method !== "POST") return new Response("Not found", { status: 404 });
  // Leaves out the visitor's email, session token and IP address, which Cloudflare adds to each request.
  return app.fetch(new Request(url, { method, body }), env, ctx);
}
