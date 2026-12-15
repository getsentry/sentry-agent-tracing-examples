// Only bundled by monitors.test.ts. Exercise the actual inbox, ticket, capacity,
// triager and HTTP adapters. Replace the two container agents and their checkout.
import { DurableObject } from "cloudflare:workers";

import type { RunInput } from "../../agents/run.ts";
import worker from "../../worker.ts";
import { TicketObject } from "../ticket-object.ts";
import type { FactoryWorkerEnv } from "../worker-env.ts";
import waiting from "./step-3-waiting.json" with { type: "json" };

export {
  CapacityObject,
  IssueInboxObject,
  TriagerAgent,
} from "../../worker.ts";

export class InspectableTicket extends TicketObject {
  // Advance the observation alarm without holding a test open for a whole rollout.
  async checkNow() {
    const meta = (await this.view()).meta;
    if (!meta.verification?.nextCheck) {
      throw new Error("No release check scheduled");
    }
    await this.ctx.storage.put("meta", {
      ...meta,
      verification: { ...meta.verification, nextCheck: Date.now() },
    });
    await this.alarm();
    return (await this.view()).meta.verification;
  }
  async loadOldTicket() {
    await this.ctx.storage.put("record", waiting);
    await this.ctx.storage.put("meta", {
      loop: "apps",
      activity: Array.from({ length: 20 }, (_, i) => ({
        event: "assigned",
        state: "waiting",
        at: 100 - i,
        attempt: 1,
        spendMicros: 0,
      })),
    });
    await this.ctx.storage.setAlarm(Date.now());
  }
}

export class Checkout extends DurableObject {
  async start(input: RunInput) {
    const response = await fetch("https://checkout.test/run", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return response.json();
  }
  async prepare() {
    return "base";
  }
  async prepareReview() {}
  async push() {
    return true;
  }
  async stop() {}
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const ticket = env.TICKET.getByName(
      waiting.state.ticketKey
    ) as DurableObjectStub<InspectableTicket>;
    if (pathname === "/upgrade") {
      await ticket.loadOldTicket();
      return new Response();
    }
    if (pathname === "/acknowledge") {
      const { ticketKey, revision } = await ticket.view();
      return Response.json(
        await ticket.control({
          ticket: ticketKey,
          revision,
          action: "acknowledge",
        })
      );
    }
    if (pathname === "/observe") {
      return Response.json(await ticket.checkNow());
    }
    if (pathname === "/week") {
      return Response.json(
        await env.CAPACITY.getByName("capacity").evaluateWeek()
      );
    }
    if (pathname === "/view") {
      return Response.json(await ticket.view());
    }
    if (pathname === "/replay") {
      return Response.json(await ticket.matchesReplay());
    }
    if (pathname === "/oldest") {
      return Response.json(await ticket.activityBefore(4));
    }
    return worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<FactoryWorkerEnv>;
