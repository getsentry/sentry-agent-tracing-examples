import { instrumentFactoryDurableObject, withFactorySentry } from "../sentry/worker.ts";
import { AgentProto as AgentProtoBase } from "./agent-proto.ts";
import type { ProtoEnv } from "./proto-env.ts";
import { SandboxProto as SandboxProtoBase } from "./sandbox-proto.ts";
import { TicketProto as TicketProtoBase, type CommandInput } from "./ticket-proto.ts";

export const TicketProto = instrumentFactoryDurableObject(TicketProtoBase);
export const AgentProto = instrumentFactoryDurableObject(AgentProtoBase);
export const SandboxProto = instrumentFactoryDurableObject(SandboxProtoBase);

/** Name of the TicketProto object that records Sentry webhook deliveries for P1. */
const WEBHOOK_LOG = "webhook-log";

export default withFactorySentry<ProtoEnv>({
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;

    if (route === "GET /api/proto/status") {
      return Response.json({
        stage: env.FACTORY_STAGE,
        tickets: await Promise.all(
          (url.searchParams.get("tickets") ?? "")
            .split(",")
            .filter((key) => /^[A-Z0-9-]{1,64}$/.test(key))
            .map((key) => env.TICKET.getByName(key).status()),
        ),
      });
    }

    if (route === "POST /api/webhooks/sentry") {
      if (url.searchParams.get("token") !== env.PROTO_TOKEN) {
        return new Response("unknown webhook", { status: 404 });
      }
      const body = (await request.text()).slice(0, 64_000);
      await env.TICKET.getByName(WEBHOOK_LOG).recordDelivery({
        receivedAt: new Date().toISOString(),
        resource: request.headers.get("sentry-hook-resource"),
        body,
      });
      return new Response(null, { status: 204 });
    }

    if (!url.pathname.startsWith("/api/proto/")) {
      return env.ASSETS.fetch(request);
    }
    if (request.headers.get("authorization") !== `Bearer ${env.PROTO_TOKEN}`) {
      return new Response("unauthorized", { status: 401 });
    }

    switch (route) {
      case "POST /api/proto/p1/command": {
        const input = await commandInput(request);
        return Response.json(await env.TICKET.getByName(input.ticketKey).runCommand(input));
      }
      case "POST /api/proto/p1/resend": {
        // Sends a command straight to the agent again, as the alarm does after a reset that
        // came between the agent's answer and the ticket saving it.
        const input = await commandInput(request);
        return Response.json(
          await env.AGENT.getByName(input.ticketKey).run({ commandId: input.commandId, prompt: input.prompt }),
        );
      }
      case "POST /api/proto/p1/crash": {
        const input = await commandInput(request);
        try {
          await env.TICKET.getByName(input.ticketKey).crashAfterCommit(
            input,
            url.searchParams.get("durable") === "1",
          );
        } catch (error) {
          return Response.json({ reset: true, error: String(error) });
        }
        return Response.json({ reset: false });
      }
      case "GET /api/proto/p1/status": {
        const ticketKey = url.searchParams.get("ticket") ?? "";
        return Response.json(await env.TICKET.getByName(ticketKey).status());
      }
      case "POST /api/proto/p1/probe":
        // An unhandled error, which the baseline reports. P1 resolves its issue, then sends it
        // again to see the regression; the time keeps the SDK's dedupe from dropping the resend.
        throw new Error(`P1 regression probe (${Date.now()})`);
      case "GET /api/proto/p1/webhooks":
        return Response.json(await env.TICKET.getByName(WEBHOOK_LOG).deliveries());
      case "POST /api/proto/p2/smoke": {
        const sandbox = url.searchParams.get("sandbox") ?? "smoke";
        return Response.json(await env.SANDBOX.getByName(sandbox).smoke());
      }
      case "GET /api/proto/p2/daemon": {
        const sandbox = url.searchParams.get("sandbox") ?? "conformance";
        return env.SANDBOX.getByName(sandbox).fetch(request);
      }
      default:
        return new Response("not found", { status: 404 });
    }
  },
});

async function commandInput(request: Request): Promise<CommandInput & { ticketKey: string }> {
  const body = (await request.json()) as Partial<CommandInput & { ticketKey: string }>;
  if (!body.ticketKey || !body.commandId || !body.prompt) {
    throw new Error("ticketKey, commandId and prompt are required");
  }
  return { ticketKey: body.ticketKey, commandId: body.commandId, prompt: body.prompt };
}
