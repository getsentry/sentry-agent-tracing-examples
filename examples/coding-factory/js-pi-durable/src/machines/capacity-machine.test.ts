import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  asCapacityRequestId,
  asTicketKey,
  asUsdMicros,
} from "../core/factory-types.ts";
import type { UsdMicros } from "../core/factory-types.ts";
import { capacityMachine, createCapacityState } from "./capacity-machine.ts";
import type {
  CapacityEvent,
  CapacityRequest,
  CapacityState,
} from "./capacity-machine.ts";

type CapacityOpSpec =
  | {
      readonly kind: "request";
      readonly idIndex: number;
      readonly ticketIndex: number;
      readonly requestKind: "spend" | "slot_and_spend" | "slot";
      readonly estimatedMicros: number;
    }
  | {
      readonly kind: "settle";
      readonly idIndex: number;
      readonly actualMicros: number;
    }
  | { readonly kind: "release_reservation"; readonly idIndex: number }
  | { readonly kind: "release_slot"; readonly idIndex: number }
  | { readonly kind: "cancel"; readonly idIndex: number }
  | { readonly kind: "day_rollover"; readonly dayOffset: number };

const capacityOpArbitrary: fc.Arbitrary<CapacityOpSpec> = fc.oneof(
  fc.record({
    kind: fc.constant("request" as const),
    idIndex: fc.integer({ min: 0, max: 15 }),
    ticketIndex: fc.integer({ min: 0, max: 7 }),
    requestKind: fc.constantFrom(
      "spend" as const,
      "slot_and_spend" as const,
      "slot" as const
    ),
    estimatedMicros: fc.integer({ min: 50, max: 1500 }),
  }),
  fc.record({
    kind: fc.constant("settle" as const),
    idIndex: fc.integer({ min: 0, max: 15 }),
    actualMicros: fc.integer({ min: 10, max: 2000 }),
  }),
  fc.record({
    kind: fc.constant("release_reservation" as const),
    idIndex: fc.integer({ min: 0, max: 15 }),
  }),
  fc.record({
    kind: fc.constant("release_slot" as const),
    idIndex: fc.integer({ min: 0, max: 15 }),
  }),
  fc.record({
    kind: fc.constant("cancel" as const),
    idIndex: fc.integer({ min: 0, max: 15 }),
  }),
  fc.record({
    kind: fc.constant("day_rollover" as const),
    dayOffset: fc.integer({ min: 0, max: 4 }),
  })
);

/** Independent oracle checking eligibility solely from limits, active slots, and committed spend. */
function independentEligible(
  activeSlotCount: number,
  reviewSlots: number,
  spentTodayMicros: number,
  openReservationsMicros: number,
  dailySpendMicros: number,
  request: CapacityRequest
): boolean {
  const slotFits = !request.needsSlot || activeSlotCount + 1 <= reviewSlots;
  const spendFits =
    request.estimatedMicros === 0 ||
    spentTodayMicros + openReservationsMicros + request.estimatedMicros <=
      dailySpendMicros;
  return slotFits && spendFits;
}

function buildCapacityEvent(
  op: CapacityOpSpec,
  requestsById: Map<string, CapacityRequest>
): CapacityEvent {
  const idx = op.kind === "day_rollover" ? 0 : op.idIndex;
  const requestId = asCapacityRequestId(`TICKET-${idx}:a1:req:${idx}`);

  switch (op.kind) {
    case "request": {
      const existing = requestsById.get(requestId);
      if (existing) {
        return { kind: "request", request: existing };
      }
      const needsSlot = op.requestKind !== "spend";
      const estimatedMicros =
        op.requestKind === "slot"
          ? (0 as UsdMicros)
          : asUsdMicros(op.estimatedMicros);
      const created: CapacityRequest = {
        requestId,
        ticketKey: asTicketKey(`TICKET-${op.ticketIndex}`),
        needsSlot,
        estimatedMicros,
      };
      requestsById.set(requestId, created);
      return { kind: "request", request: created };
    }
    case "settle": {
      return {
        kind: "settle",
        requestId,
        actualMicros: asUsdMicros(op.actualMicros),
      };
    }
    case "release_reservation": {
      return { kind: "release_reservation", requestId };
    }
    case "release_slot": {
      return { kind: "release_slot", slotGrantId: requestId };
    }
    case "cancel": {
      return { kind: "cancel", requestId };
    }
    case "day_rollover": {
      return {
        kind: "day_rollover",
        dayKey: `2026-12-${String(6 + op.dayOffset).padStart(2, "0")}`,
      };
    }
  }
}

function independentOpenReservationsSum(state: CapacityState): UsdMicros {
  let total = 0;
  for (const reservation of Object.values(state.openReservations)) {
    total += reservation.estimatedMicros;
  }
  return asUsdMicros(total);
}

describe("Test 5: Capacity invariants (PRD section 16)", () => {
  it("never exceeds reviewSlots or dailySpend at grant time and avoids head-of-line blocking", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 100, max: 4000 }),
        fc.array(capacityOpArbitrary, { minLength: 10, maxLength: 80 }),
        (reviewSlots, dailySpendRaw, ops) => {
          const dailySpendMicros = asUsdMicros(dailySpendRaw);
          let state: CapacityState = createCapacityState(
            { reviewSlots, dailySpendMicros },
            "2026-12-06"
          );
          const requestsById = new Map<string, CapacityRequest>();

          for (const op of ops) {
            const event = buildCapacityEvent(op, requestsById);
            const prevState = state;
            const prevActiveSlotCount = Object.keys(
              prevState.activeSlots
            ).length;
            const prevOpenTotal = independentOpenReservationsSum(prevState);

            const isFreshEligibleRequest =
              event.kind === "request" &&
              !prevState.cancelledRequestIds[event.request.requestId] &&
              !prevState.activeGrants[event.request.requestId] &&
              !prevState.closedReservationIds[event.request.requestId] &&
              !prevState.releasedSlotIds[event.request.requestId] &&
              !prevState.waitingQueue.some(
                (item) => item.requestId === event.request.requestId
              ) &&
              independentEligible(
                prevActiveSlotCount,
                reviewSlots,
                prevState.spentTodayMicros,
                prevOpenTotal,
                dailySpendRaw,
                event.request
              );

            const { next, commands } = capacityMachine.transition(
              prevState,
              event
            );

            // 1. Fresh request that independently fits MUST actually be granted (cannot refuse everything).
            if (isFreshEligibleRequest && event.kind === "request") {
              expect(
                commands.some(
                  (c) => c.grant.requestId === event.request.requestId
                )
              ).toBe(true);
            }

            // 2. Held review slots never exceed configured reviewSlots.
            expect(Object.keys(next.activeSlots).length).toBeLessThanOrEqual(
              next.config.reviewSlots
            );

            // 3. Every newly minted paid grant keeps spentToday + openReservations <= dailySpend.
            let runningOpenMicros = prevOpenTotal;
            if (
              event.kind === "settle" &&
              prevState.openReservations[event.requestId]
            ) {
              runningOpenMicros = asUsdMicros(
                runningOpenMicros -
                  prevState.openReservations[event.requestId]!.estimatedMicros
              );
            } else if (
              event.kind === "release_reservation" &&
              prevState.openReservations[event.requestId]
            ) {
              runningOpenMicros = asUsdMicros(
                runningOpenMicros -
                  prevState.openReservations[event.requestId]!.estimatedMicros
              );
            } else if (
              event.kind === "cancel" &&
              prevState.openReservations[event.requestId]
            ) {
              runningOpenMicros = asUsdMicros(
                runningOpenMicros -
                  prevState.openReservations[event.requestId]!.estimatedMicros
              );
            }

            const baseSpentToday = next.spentTodayMicros;
            for (const cmd of commands) {
              const grant = cmd.grant;
              const isNewGrant = !prevState.activeGrants[grant.requestId];
              const spec = requestsById.get(grant.requestId);
              if (spec && spec.needsSlot && spec.estimatedMicros > 0) {
                expect(grant.slotGrantId).toBe(grant.requestId);
                expect(grant.reservationId).toBe(grant.requestId);
              }
              if (isNewGrant && grant.reservedMicros > 0) {
                runningOpenMicros = asUsdMicros(
                  runningOpenMicros + grant.reservedMicros
                );
                expect(baseSpentToday + runningOpenMicros).toBeLessThanOrEqual(
                  next.config.dailySpendMicros
                );
              }
            }

            // 4. Independent no-head-of-line-blocking check: nothing queued may fit the limits.
            const nextActiveSlotCount = Object.keys(next.activeSlots).length;
            const nextOpenTotal = independentOpenReservationsSum(next);
            for (const waitingReq of next.waitingQueue) {
              expect(
                independentEligible(
                  nextActiveSlotCount,
                  reviewSlots,
                  next.spentTodayMicros,
                  nextOpenTotal,
                  dailySpendRaw,
                  waitingReq
                )
              ).toBe(false);
            }

            // 5. Replaying non-request idempotent events causes zero state change and zero commands.
            if (event.kind !== "request") {
              const replay = capacityMachine.transition(next, event);
              expect(replay.commands).toHaveLength(0);
              expect(replay.next).toEqual(next);
            }

            state = next;
          }
        }
      ),
      { numRuns: 300 }
    );
  });

  it("drains every slot, reservation, and queued request to empty without leaks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 200, max: 3000 }),
        fc.array(capacityOpArbitrary, { minLength: 5, maxLength: 60 }),
        (reviewSlots, dailySpendRaw, ops) => {
          let state = createCapacityState(
            { reviewSlots, dailySpendMicros: asUsdMicros(dailySpendRaw) },
            "2026-12-06"
          );
          const requestsById = new Map<string, CapacityRequest>();
          const touchedIds = new Set<string>();

          for (const op of ops) {
            const event = buildCapacityEvent(op, requestsById);
            if ("requestId" in event) {
              touchedIds.add(event.requestId);
            } else if ("slotGrantId" in event) {
              touchedIds.add(event.slotGrantId);
            } else if ("request" in event) {
              touchedIds.add(event.request.requestId);
            }
            state = capacityMachine.transition(state, event).next;
          }

          // Cancel waiting entries first so freeing active grants cannot wake new ones mid-drain.
          const initialWaitingQueue = state.waitingQueue;
          for (const queued of initialWaitingQueue) {
            state = capacityMachine.transition(state, {
              kind: "cancel",
              requestId: queued.requestId,
            }).next;
          }

          for (const resId of Object.keys(state.openReservations)) {
            state = capacityMachine.transition(state, {
              kind: "release_reservation",
              requestId: asCapacityRequestId(resId),
            }).next;
          }

          for (const slotId of Object.keys(state.activeSlots)) {
            state = capacityMachine.transition(state, {
              kind: "release_slot",
              slotGrantId: asCapacityRequestId(slotId),
            }).next;
          }

          expect(Object.keys(state.activeSlots)).toHaveLength(0);
          expect(Object.keys(state.openReservations)).toHaveLength(0);
          expect(state.waitingQueue).toHaveLength(0);

          for (const id of touchedIds) {
            const reqId = asCapacityRequestId(id);
            const settledAgain = capacityMachine.transition(state, {
              kind: "settle",
              requestId: reqId,
              actualMicros: asUsdMicros(100),
            });
            expect(settledAgain.commands).toHaveLength(0);
            expect(settledAgain.next).toEqual(state);

            const releasedAgain = capacityMachine.transition(state, {
              kind: "release_slot",
              slotGrantId: reqId,
            });
            expect(releasedAgain.commands).toHaveLength(0);
            expect(releasedAgain.next).toEqual(state);
          }
        }
      ),
      { numRuns: 300 }
    );
  });
});
