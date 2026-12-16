// Only bundled by monitors.test.ts. Exercise the actual inbox, ticket, capacity,
// triager and HTTP adapters. Replace the two container agents and their checkout.

import { factoryReview } from "../../../factory.config.ts";
import worker from "../../worker.ts";
import { factoryConfig } from "../stage.ts";
import { TicketObject } from "../ticket-object.ts";
import type { FactoryWorkerEnv } from "../worker-env.ts";
import type { CapacityObject } from "./legacy-capacity.ts";
import waiting from "./step-3-waiting.json" with { type: "json" };

Object.assign(factoryConfig.loops, { factory: factoryReview });

export { Checkout } from "./checkout.ts";

export { IssueInboxObject, TriagerAgent } from "../../worker.ts";

export { CapacityObject } from "./legacy-capacity.ts";

export class InspectableTicket extends TicketObject {
  // Advance the observation alarm without holding a test open for a whole rollout.
  async checkNow() {
    const { meta } = await this.view();
    if (meta.verification?.nextCheck === undefined) {
      throw new Error("No release check scheduled");
    }
    await this.ctx.storage.put("meta", {
      ...meta,
      verification: { ...meta.verification, nextCheck: Date.now() },
    });
    await this.alarm();
    const updated = await this.view();
    return updated.meta.verification;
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

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const ticket = env.TICKET.getByName(waiting.state.ticketKey);
    if (pathname === "/upgrade") {
      await env.CAPACITY.getByName("capacity").loadOldQueue();
      await ticket.loadOldTicket();
      return new Response();
    }
    if (pathname === "/tickets") {
      const board = env.CAPACITY.getByName("capacity");
      return Response.json([await board.view(0, 2), await board.view(1, 2)]);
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
    return await worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<
  Omit<FactoryWorkerEnv, "TICKET" | "CAPACITY"> & {
    TICKET: DurableObjectNamespace<InspectableTicket>;
    CAPACITY: DurableObjectNamespace<CapacityObject>;
  }
>;
