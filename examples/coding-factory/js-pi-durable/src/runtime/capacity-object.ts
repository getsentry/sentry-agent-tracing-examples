// The one Capacity Durable Object per stage (PRD 6.6): review slots, today's spend and the
// line of waiting requests. Grants are saved in an outbox with the state that made them and
// delivered to tickets by the alarm until each ticket has them.
import { DurableObject } from "cloudflare:workers";
import { type CapacityRequestId, type UsdMicros } from "../core/factory-types.ts";
import {
  capacityMachine,
  createCapacityState,
  sumOpenReservationsMicros,
  type CapacityEvent,
  type CapacityGrant,
  type CapacityRequest,
  type CapacityState,
} from "../machines/capacity-machine.ts";
import { withRolloverMonitor } from "../sentry/telemetry.ts";
import { capacityLimits } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const TICKET_PREFIX = "ticket:";
const STATE_KEY = "state";
const OUTBOX_KEY = "outbox";
/** The last UTC day the rollover monitor checked in. */
const CHECKED_IN_KEY = "rollover_checked_in";
const RETRY_GRANT_AFTER_MS = 10_000;

/** Capacity as the Factory UI reads it. */
export interface CapacityView {
  readonly dayKey: string;
  readonly reviewSlots: number;
  readonly slotsHeld: number;
  readonly dailySpendMicros: number;
  readonly spentTodayMicros: number;
  readonly reservedMicros: number;
  readonly waiting: number;
  readonly undeliveredGrants: number;
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

export class CapacityObject extends DurableObject<FactoryWorkerEnv> {
  async request(request: CapacityRequest): Promise<void> {
    await this.#apply({ kind: "request", request });
  }

  async settle(requestId: CapacityRequestId, actualMicros: UsdMicros): Promise<void> {
    await this.#apply({ kind: "settle", requestId, actualMicros });
  }

  async releaseReservation(requestId: CapacityRequestId): Promise<void> {
    await this.#apply({ kind: "release_reservation", requestId });
  }

  async releaseSlot(slotGrantId: CapacityRequestId): Promise<void> {
    await this.#apply({ kind: "release_slot", slotGrantId });
  }

  async cancel(requestId: CapacityRequestId): Promise<void> {
    await this.#apply({ kind: "cancel", requestId });
  }

  async view(): Promise<CapacityView> {
    const state = await this.#load();
    const outbox = (await this.ctx.storage.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
    return {
      dayKey: state.dayKey,
      reviewSlots: state.config.reviewSlots,
      slotsHeld: Object.keys(state.activeSlots).length,
      dailySpendMicros: state.config.dailySpendMicros,
      spentTodayMicros: state.spentTodayMicros,
      reservedMicros: sumOpenReservationsMicros(state),
      waiting: state.waitingQueue.length,
      undeliveredGrants: outbox.length,
    };
  }

  /** A page of names, not a copy of ticket states. Include grants from before the index existed. */
  async ticketPage(page: number, size: number) {
    const recent = await this.ctx.storage.list<number>({ prefix: TICKET_PREFIX });
    const names = new Set(
      [...recent].sort((a, b) => b[1] - a[1]).map(([name]) => name.slice(TICKET_PREFIX.length)),
    );
    const state = await this.#load();
    for (const request of [...state.waitingQueue, ...Object.values(state.activeGrants)]) names.add(request.ticketKey);
    return { keys: [...names].slice(page * size, (page + 1) * size), total: names.size };
  }

  /** At midnight UTC: start the new day. At any time: deliver grants tickets don't have yet. */
  override async alarm(): Promise<void> {
    const today = utcDay(Date.now());
    // Check in once per day, even when a request already rolled the day over.
    const checkedIn = await this.ctx.storage.get<string>(CHECKED_IN_KEY);
    if (checkedIn === undefined || today > checkedIn) {
      await withRolloverMonitor(async () => {
        if (today > (await this.#load()).dayKey) {
          await this.#apply({ kind: "day_rollover", dayKey: today }, { schedule: false });
        }
        await this.ctx.storage.put(CHECKED_IN_KEY, today);
      });
    }

    const outbox = (await this.ctx.storage.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
    const undelivered: CapacityGrant[] = [];
    for (const grant of outbox) {
      try {
        await this.env.TICKET.getByName(grant.ticketKey).capacityGranted(grant);
      } catch {
        undelivered.push(grant);
      }
    }
    await this.ctx.storage.transaction(async (txn) => {
      // Grants added while this alarm delivered stay in the outbox for the next alarm.
      const current = (await txn.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
      const delivered = new Set(outbox.filter((grant) => !undelivered.includes(grant)).map((grant) => grant.requestId));
      const remaining = current.filter((grant) => !delivered.has(grant.requestId));
      await txn.put(OUTBOX_KEY, remaining);
      // Delivery may have run past midnight; then the new day and its check-in start now.
      const dayChanged = (await txn.get<string>(CHECKED_IN_KEY)) !== utcDay(Date.now());
      await txn.setAlarm(
        remaining.length > 0
          ? Date.now() + RETRY_GRANT_AFTER_MS
          : dayChanged
            ? Date.now()
            : nextUtcMidnight(Date.now()),
      );
    });
  }

  async #load(): Promise<CapacityState> {
    const stored = await this.ctx.storage.get<CapacityState>(STATE_KEY);
    // Limits come from factory.config.ts, so a deploy that changes them applies at once.
    return stored ? { ...stored, config: capacityLimits() } : createCapacityState(capacityLimits(), utcDay(Date.now()));
  }

  /** Applies one event and saves the state, the grants it made and the alarm in one transaction. */
  async #apply(event: CapacityEvent, options: { readonly schedule?: boolean } = {}): Promise<void> {
    let state = await this.#load();
    const today = utcDay(Date.now());
    const grants: CapacityGrant[] = [];
    if (event.kind !== "day_rollover" && today > state.dayKey) {
      const rolled = capacityMachine.transition(state, { kind: "day_rollover", dayKey: today });
      state = rolled.next;
      grants.push(...rolled.commands.map((command) => command.grant));
    }
    const transition = capacityMachine.transition(state, event);
    grants.push(...transition.commands.map((command) => command.grant));

    await this.ctx.storage.transaction(async (txn) => {
      await txn.put(STATE_KEY, transition.next);
      // Every ticket requests capacity before triage, including tickets that must wait.
      if (event.kind === "request") await txn.put(TICKET_PREFIX + event.request.ticketKey, Date.now());
      const outbox = (await txn.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
      const queued = new Set(outbox.map((grant) => grant.requestId));
      await txn.put(OUTBOX_KEY, [...outbox, ...grants.filter((grant) => !queued.has(grant.requestId))]);
      if (options.schedule !== false) {
        // Wake now to deliver grants, or to check in for a day this request rolled over.
        const checkInDue = (await txn.get<string>(CHECKED_IN_KEY)) !== today;
        await txn.setAlarm(grants.length > 0 || outbox.length > 0 || checkInDue ? Date.now() : nextUtcMidnight(Date.now()));
      }
    });
  }
}
