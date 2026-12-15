// The one Capacity Durable Object per stage (PRD 6.6): review slots, today's spend and the
// line of waiting requests. Grants are saved in an outbox with the state that made them and
// delivered to tickets by the alarm until each ticket has them.
import { DurableObject } from "cloudflare:workers";

import { evaluate } from "../core/evaluation.ts";
import type { Evaluation } from "../core/evaluation.ts";
import type { CapacityRequestId, UsdMicros } from "../core/factory-types.ts";
import { inOrder } from "../core/sequence.ts";
import { hasText } from "../core/text.ts";
import {
  capacityMachine,
  createCapacityState,
  sumOpenReservationsMicros,
} from "../machines/capacity-machine.ts";
import type {
  CapacityEvent,
  CapacityGrant,
  CapacityRequest,
  CapacityState,
} from "../machines/capacity-machine.ts";
import { withRolloverMonitor } from "../sentry/telemetry.ts";
import { capacityLimits } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const STATE_KEY = "state";
const BOARD_KEY = "board";
const OUTBOX_KEY = "outbox";
/** The last UTC day the rollover monitor checked in. */
const CHECKED_IN_KEY = "rollover_checked_in";
const RETRY_GRANT_AFTER_MS = 10_000;

/** Capacity as the Factory UI reads it. */
export interface CapacityView {
  readonly evaluation?: Evaluation;
  readonly ticketKeys: readonly string[];
  readonly total: number;
  readonly dayKey: string;
  readonly reviewSlots: number;
  readonly slotsHeld: number;
  readonly dailySpendMicros: number;
  readonly spentTodayMicros: number;
  readonly reservedMicros: number;
  readonly waiting: number;
  readonly undeliveredGrants: number;
}

const utcDay = (now: number): string =>
  new Date(now).toISOString().slice(0, 10);

const nextUtcMidnight = (now: number): number => {
  const date = new Date(now);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1
  );
};

// One-time import for stages that predate the ticket list. A cancelled request
// may have left only its ID, including the source prefix in a key like linear:ENG-2.
const legacyTicketKeys = (state: CapacityState) => {
  const keys = new Set<string>();
  for (const request of state.waitingQueue.toReversed()) {
    keys.add(request.ticketKey);
  }
  for (const grant of Object.values(state.activeGrants).toReversed()) {
    keys.add(grant.ticketKey);
  }
  for (const id of Object.keys(state.cancelledRequestIds)) {
    const key = /^(?<ticket>.+):a\d+:capacity_\w+:\d+$/u.exec(id)?.groups
      ?.ticket;
    if (hasText(key)) {
      keys.add(key);
    }
  }
  return [...keys];
};

const boardFor = (state: CapacityState, ticketKeys: readonly string[]) => ({
  ticketKeys,
  dayKey: state.dayKey,
  slotsHeld: Object.keys(state.activeSlots).length,
  spentTodayMicros: state.spentTodayMicros,
  reservedMicros: sumOpenReservationsMicros(state),
  waiting: state.waitingQueue.length,
});
type Board = ReturnType<typeof boardFor>;

export class CapacityObject extends DurableObject<FactoryWorkerEnv> {
  async request(request: CapacityRequest): Promise<void> {
    await this.#apply(
      { kind: "request", request },
      { ticketKey: request.ticketKey }
    );
  }

  async settle(
    requestId: CapacityRequestId,
    actualMicros: UsdMicros
  ): Promise<void> {
    await this.#apply({ kind: "settle", requestId, actualMicros });
  }

  async releaseReservation(requestId: CapacityRequestId): Promise<void> {
    await this.#apply({ kind: "release_reservation", requestId });
  }

  async releaseSlot(slotGrantId: CapacityRequestId): Promise<void> {
    await this.#apply({ kind: "release_slot", slotGrantId });
  }

  async cancel(requestId: CapacityRequestId, ticketKey: string): Promise<void> {
    await this.#apply({ kind: "cancel", requestId }, { ticketKey });
  }

  async view(page = 0, size = 20): Promise<CapacityView> {
    let board = await this.ctx.storage.get<Board>(BOARD_KEY);
    if (!board) {
      const state = await this.#load();
      board = boardFor(state, legacyTicketKeys(state));
      await this.ctx.storage.put(BOARD_KEY, board);
    }
    const outbox = await this.ctx.storage.get<CapacityGrant[]>(OUTBOX_KEY);
    return {
      ...capacityLimits(),
      ...board,
      evaluation: await this.ctx.storage.get<Evaluation>("evaluation"),
      ticketKeys: board.ticketKeys.slice(page * size, (page + 1) * size),
      total: board.ticketKeys.length,
      undeliveredGrants: outbox?.length ?? 0,
    };
  }

  // Bound the daily read independently of how many old tickets the stage has.
  // Report actual coverage, including tickets we could not reach.
  async evaluateWeek() {
    const at = Date.now();
    const { ticketKeys, total } = await this.view(0, 30);
    const tickets = [];
    const readRuns = async (key: string) => {
      try {
        const runs = await this.env.TICKET.getByName(key).runsSince(
          at - 7 * 86_400_000
        );
        return { key, runs };
      } catch {
        return null;
      }
    };
    for await (const ticket of inOrder(ticketKeys, readRuns)) {
      if (ticket) {
        tickets.push(ticket);
      }
    }
    const report = evaluate(at, total, tickets);
    await this.ctx.storage.put("evaluation", report);
    return report;
  }

  /** At midnight UTC: start the new day. At any time: deliver grants tickets don't have yet. */
  override async alarm(): Promise<void> {
    const today = utcDay(Date.now());
    // Check in once per day, even when a request already rolled the day over.
    const checkedIn = await this.ctx.storage.get<string>(CHECKED_IN_KEY);
    if (checkedIn === undefined || today > checkedIn) {
      await withRolloverMonitor(async () => {
        const loaded = await this.#load();
        if (today > loaded.dayKey) {
          await this.#apply(
            { kind: "day_rollover", dayKey: today },
            { schedule: false }
          );
        }
        await this.ctx.storage.put(CHECKED_IN_KEY, today);
      });
      this.ctx.waitUntil(this.evaluateWeek());
    }

    const outbox =
      (await this.ctx.storage.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
    const undelivered: CapacityGrant[] = [];
    const deliver = async (grant: CapacityGrant) => {
      try {
        await this.env.TICKET.getByName(grant.ticketKey).capacityGranted(grant);
        return null;
      } catch {
        return grant;
      }
    };
    for await (const failed of inOrder(outbox, deliver)) {
      if (failed) {
        undelivered.push(failed);
      }
    }
    await this.ctx.storage.transaction(async (txn) => {
      // Grants added while this alarm delivered stay in the outbox for the next alarm.
      const current = (await txn.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
      const delivered = new Set(
        outbox
          .filter((grant) => !undelivered.includes(grant))
          .map((grant) => grant.requestId)
      );
      const remaining = current.filter(
        (grant) => !delivered.has(grant.requestId)
      );
      await txn.put(OUTBOX_KEY, remaining);
      // Delivery may have run past midnight; then the new day and its check-in start now.
      const dayChanged =
        (await txn.get<string>(CHECKED_IN_KEY)) !== utcDay(Date.now());
      const nextAlarm = () => {
        if (remaining.length > 0) {
          return Date.now() + RETRY_GRANT_AFTER_MS;
        }
        if (dayChanged) {
          return Date.now();
        }
        return nextUtcMidnight(Date.now());
      };
      await txn.setAlarm(nextAlarm());
    });
  }

  async #load(): Promise<CapacityState> {
    const stored = await this.ctx.storage.get<CapacityState>(STATE_KEY);
    // Limits come from factory.config.ts, so a deploy that changes them applies at once.
    return stored
      ? { ...stored, config: capacityLimits() }
      : createCapacityState(capacityLimits(), utcDay(Date.now()));
  }

  /** Applies one event and saves the state, the grants it made and the alarm in one transaction. */
  async #apply(
    event: CapacityEvent,
    options: { readonly schedule?: boolean; readonly ticketKey?: string } = {}
  ): Promise<void> {
    let state = await this.#load();
    const today = utcDay(Date.now());
    const grants: CapacityGrant[] = [];
    if (event.kind !== "day_rollover" && today > state.dayKey) {
      const rolled = capacityMachine.transition(state, {
        kind: "day_rollover",
        dayKey: today,
      });
      state = rolled.next;
      grants.push(...rolled.commands.map((command) => command.grant));
    }
    const transition = capacityMachine.transition(state, event);
    grants.push(...transition.commands.map((command) => command.grant));

    await this.ctx.storage.transaction(async (txn) => {
      const previous = await txn.get<Board>(BOARD_KEY);
      const keys = previous?.ticketKeys ?? legacyTicketKeys(state);
      const key = options.ticketKey;
      const ticketKeys =
        hasText(key) && transition.next !== state && key !== keys[0]
          ? [key, ...keys.filter((id) => id !== key)]
          : keys;
      await txn.put({
        [STATE_KEY]: transition.next,
        [BOARD_KEY]: boardFor(transition.next, ticketKeys),
      });
      const outbox = (await txn.get<CapacityGrant[]>(OUTBOX_KEY)) ?? [];
      const queued = new Set(outbox.map((grant) => grant.requestId));
      await txn.put(OUTBOX_KEY, [
        ...outbox,
        ...grants.filter((grant) => !queued.has(grant.requestId)),
      ]);
      if (options.schedule !== false) {
        // Wake now to deliver grants, or to check in for a day this request rolled over.
        const checkInDue = (await txn.get<string>(CHECKED_IN_KEY)) !== today;
        await txn.setAlarm(
          grants.length > 0 || outbox.length > 0 || checkInDue
            ? Date.now()
            : nextUtcMidnight(Date.now())
        );
      }
    });
  }
}
