/** Serves every demo. Cloudflare answers the other paths with the built pages. */

import type { Env } from "./example-app";
import { serveExamples } from "./examples";
import { serveStorefront } from "./storefront";
import { serveTicketRouter } from "./ticket-router";

export { ExampleRunner } from "./examples";
export { Storefront } from "./storefront";
export { TicketRouter } from "./ticket-router";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/ticket-router") return serveTicketRouter(request, env, ctx);
    if (pathname === "/api/examples") return serveExamples(request, env, ctx);
    if (/^\/storefront(\/|$)/.test(pathname)) return serveStorefront(request, env, ctx);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
