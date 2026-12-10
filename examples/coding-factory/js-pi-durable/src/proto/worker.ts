import { instrumentFactoryDurableObject, withFactorySentry } from "../sentry/worker.ts";
import { AgentProto as AgentProtoBase } from "./agent-proto.ts";
import type { ProtoEnv } from "./proto-env.ts";
import { SandboxProto as SandboxProtoBase } from "./sandbox-proto.ts";
import {
  CRASH_REASON,
  TicketProto as TicketProtoBase,
  type CommandInput,
  type TicketStatus,
} from "./ticket-proto.ts";

export const TicketProto = instrumentFactoryDurableObject(TicketProtoBase);
export const AgentProto = instrumentFactoryDurableObject(AgentProtoBase);
export const SandboxProto = instrumentFactoryDurableObject(SandboxProtoBase);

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
            .filter((key) => /^PROTO-[0-9]{1,4}$/.test(key))
            .slice(0, 10)
            .map(async (key) => publicStatus(await env.TICKET.getByName(key).status())),
        ),
      });
    }

    if (route === "POST /api/webhooks/sentry") {
      const signature = request.headers.get("sentry-hook-signature");
      if (!signature || !/^[0-9a-f]{64}$/.test(signature)) {
        return new Response("bad signature", { status: 401 });
      }
      const body = await readLimited(request, 256 * 1024);
      if (body === undefined) {
        return new Response("body too large", { status: 413 });
      }
      if (!(await validSentrySignature(body, signature, env))) {
        return new Response("bad signature", { status: 401 });
      }
      const payload = JSON.parse(body) as {
        action?: string;
        data?: { issue?: { shortId?: string; status?: string; substatus?: string } };
      };
      await env.TICKET.getByName(WEBHOOK_LOG).recordDelivery({
        receivedAt: new Date().toISOString(),
        resource: request.headers.get("sentry-hook-resource"),
        action: payload.action ?? null,
        issue: payload.data?.issue?.shortId ?? null,
        status: payload.data?.issue?.status ?? null,
        substatus: payload.data?.issue?.substatus ?? null,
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
          // Only the intended abort counts; a storage failure before the commit is another error.
          const reset = String(error).includes(CRASH_REASON);
          return Response.json({ reset, error: String(error) }, { status: reset ? 200 : 500 });
        }
        return Response.json({ reset: false }, { status: 500 });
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

/** The fields the page shows: no prompts or answers on the public route. */
function publicStatus(status: TicketStatus) {
  return {
    ticketKey: status.ticketKey,
    alarm: status.alarm,
    commands: status.commands.map(({ commandId, status, sends, lastSentBy }) => ({
      commandId,
      status,
      sends,
      ...(lastSentBy === undefined ? {} : { lastSentBy }),
    })),
  };
}

/** Sentry signs integration webhooks with HMAC-SHA256 of the body under the integration's client secret. */
async function validSentrySignature(body: string, signature: string, env: ProtoEnv): Promise<boolean> {
  if (!env.SENTRY_WEBHOOK_SECRET) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.SENTRY_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const expected = new TextEncoder().encode([...mac].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const given = new TextEncoder().encode(signature);
  return expected.byteLength === given.byteLength && crypto.subtle.timingSafeEqual(expected, given);
}

/** The body as text, or undefined once it passes `maxBytes`. */
async function readLimited(request: Request, maxBytes: number): Promise<string | undefined> {
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
