/** The storefront demo: passes requests to the store and limits how much each person can chat. */

import * as Sentry from "@sentry/cloudflare";

import { ENVIRONMENT, type Env, ExampleApp } from "./example-app";

/** Each message is a paid model call, and visitors can write anything. */
const DAILY_MESSAGES = 30;

export class Storefront extends ExampleApp {
  protected readonly healthPath = "/storefront/robots.txt";
  protected readonly variables: Record<string, string> = this.env.STOREFRONT_SENTRY_DSN
    ? { SENTRY_DSN: this.env.STOREFRONT_SENTRY_DSN }
    : {};

  /** Counts one chat message. Returns false when this person has none left today. */
  countMessage(person: string): boolean {
    const { kv } = this.ctx.storage;
    const today = new Date().toISOString().slice(0, 10);
    for (const [key] of kv.list()) if (!key.startsWith(today)) kv.delete(key);

    const key = `${today} ${person}`;
    const sent = kv.get<number>(key) ?? 0;
    if (sent >= DAILY_MESSAGES) return false;
    kv.put(key, sent + 1);
    return true;
  }
}

/** Keeps the visitor's sign-in, IP address and location away from the store, which reports to Sentry. */
function anonymous({ url, method, headers, body }: Request): Request {
  const kept = new Headers(headers);
  for (const name of headers.keys()) {
    if (/^(cf-|x-forwarded-|x-real-ip$|true-client-ip$)/.test(name)) kept.delete(name);
  }
  const cookies = headers.get("cookie")?.split("; ").filter((cookie) => !cookie.startsWith("CF_"));
  if (cookies) kept.set("cookie", cookies.join("; "));
  return new Request(url, { method, headers: kept, body, redirect: "manual" });
}

/** Answers in the chat itself, in the format the AI SDK streams. The page offers no Sentry link for a "limit" message. */
function limitReached(): Response {
  const delta = `You've sent ${DAILY_MESSAGES} messages today, which is the limit for this demo. Come back tomorrow.`;
  const parts = [
    { type: "start", messageId: `limit-${crypto.randomUUID()}` },
    { type: "text-start", id: "limit" },
    { type: "text-delta", id: "limit", delta },
    { type: "text-end", id: "limit" },
    { type: "finish" },
  ];
  const lines = [...parts.map((part) => JSON.stringify(part)), "[DONE]"].map((data) => `data: ${data}\n\n`);
  return new Response(lines.join(""), {
    headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" },
  });
}

// Reports only errors. The store traces its own requests.
const app = Sentry.withSentry((env: Env) => ({ dsn: env.SENTRY_DSN, environment: ENVIRONMENT }), {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext) {
    try {
      return await env.STOREFRONT.getByName("storefront").fetch(request);
    } catch (error) {
      Sentry.captureException(error);
      return new Response("The storefront did not answer. Reload the page to try again.", { status: 502 });
    }
  },
});

export async function serveStorefront(request: Request, env: Env, ctx: ExecutionContext) {
  if (request.method === "POST" && new URL(request.url).pathname === "/storefront/api/chat") {
    const person = request.headers.get("cf-access-authenticated-user-email") ?? "local";
    if (!(await env.STOREFRONT.getByName("storefront").countMessage(person))) return limitReached();
  }
  return app.fetch(anonymous(request), env, ctx);
}
