import {
  ZERO_USD_MICROS,
  addUsdMicros,
  asUsdMicros,
} from "../core/factory-types.ts";
import type {
  CapacityRequestId,
  TicketKey,
  UsdMicros,
} from "../core/factory-types.ts";
import { createStateMachine } from "./machine-table.ts";
import type { MachineTransition } from "./machine-table.ts";

/** Shared Capacity limits owned by the single per-stage Capacity Durable Object. */
export interface CapacityLimitsConfig {
  readonly reviewSlots: number;
  readonly dailySpendMicros: UsdMicros;
}

/** One idempotent request from a ticket asking Capacity for a slot, spend budget, or both. */
export interface CapacityRequest {
  readonly requestId: CapacityRequestId;
  readonly ticketKey: TicketKey;
  readonly needsSlot: boolean;
  readonly estimatedMicros: UsdMicros;
}

/** Active review slot held by one ticket until PR merge, PR close, or non-PR stop. */
export interface HeldReviewSlot {
  readonly ticketKey: TicketKey;
  readonly requestId: CapacityRequestId;
}

/** Open spend reservation held from command grant until settle or release. */
export interface OpenSpendReservation {
  readonly ticketKey: TicketKey;
  readonly requestId: CapacityRequestId;
  readonly estimatedMicros: UsdMicros;
  readonly dayKey: string;
}

/** Grant issued by Capacity when a request satisfies both slot and daily spend limits. */
export interface CapacityGrant {
  readonly requestId: CapacityRequestId;
  readonly ticketKey: TicketKey;
  readonly slotGrantId?: CapacityRequestId;
  readonly reservationId?: CapacityRequestId;
  readonly reservedMicros: UsdMicros;
}

/** Persistent JSON-serializable state for the Capacity machine (PRD section 6.6). */
export interface CapacityState {
  readonly kind: "capacity";
  readonly config: CapacityLimitsConfig;
  readonly dayKey: string;
  readonly spentTodayMicros: UsdMicros;
  readonly activeSlots: Readonly<Record<string, HeldReviewSlot>>;
  readonly openReservations: Readonly<Record<string, OpenSpendReservation>>;
  readonly waitingQueue: readonly CapacityRequest[];
  readonly activeGrants: Readonly<Record<string, CapacityGrant>>;
  readonly closedReservationIds: Readonly<Record<string, true>>;
  readonly releasedSlotIds: Readonly<Record<string, true>>;
  readonly cancelledRequestIds: Readonly<Record<string, true>>;
}

/** Events accepted by the Capacity machine, all keyed by id for idempotent delivery. */
export type CapacityEvent =
  | { readonly kind: "request"; readonly request: CapacityRequest }
  | {
      readonly kind: "settle";
      readonly requestId: CapacityRequestId;
      readonly actualMicros: UsdMicros;
    }
  | {
      readonly kind: "release_reservation";
      readonly requestId: CapacityRequestId;
    }
  | { readonly kind: "release_slot"; readonly slotGrantId: CapacityRequestId }
  | { readonly kind: "cancel"; readonly requestId: CapacityRequestId }
  | { readonly kind: "day_rollover"; readonly dayKey: string };

/** Side-effect notifications emitted when Capacity grants queued or requested capacity. */
export type CapacityCommand = {
  readonly kind: "notify_capacity_granted";
  readonly grant: CapacityGrant;
};

/** Creates an empty initial Capacity state for the given limits and UTC day key (YYYY-MM-DD). */
export function createCapacityState(
  config: CapacityLimitsConfig,
  dayKey: string
): CapacityState {
  if (!Number.isSafeInteger(config.reviewSlots) || config.reviewSlots < 1) {
    throw new Error(
      `Invalid capacity reviewSlots: expected integer >= 1, received ${config.reviewSlots}`
    );
  }
  return {
    kind: "capacity",
    config,
    dayKey,
    spentTodayMicros: ZERO_USD_MICROS,
    activeSlots: {},
    openReservations: {},
    waitingQueue: [],
    activeGrants: {},
    closedReservationIds: {},
    releasedSlotIds: {},
    cancelledRequestIds: {},
  };
}

/** Computes total microdollars currently reserved across all open command reservations. */
export function sumOpenReservationsMicros(state: CapacityState): UsdMicros {
  let total = 0;
  for (const reservation of Object.values(state.openReservations)) {
    total += reservation.estimatedMicros;
  }
  return asUsdMicros(total);
}

/** Checks whether Capacity can grant a request right now without breaking slot or daily spend limits. */
export function canGrantCapacityRequest(
  state: CapacityState,
  request: CapacityRequest
): boolean {
  const heldSlotCount = Object.keys(state.activeSlots).length;
  const slotAllowed =
    !request.needsSlot || heldSlotCount + 1 <= state.config.reviewSlots;
  if (!slotAllowed) {
    return false;
  }
  if (request.estimatedMicros === 0) {
    return true;
  }
  const committedSpend =
    state.spentTodayMicros + sumOpenReservationsMicros(state);
  return (
    committedSpend + request.estimatedMicros <= state.config.dailySpendMicros
  );
}

function isGrantStillActive(
  state: CapacityState,
  grant: CapacityGrant
): boolean {
  if (grant.reservationId && !state.openReservations[grant.reservationId]) {
    return false;
  }
  if (grant.slotGrantId && !state.activeSlots[grant.slotGrantId]) {
    return false;
  }
  return true;
}

function drainCapacityQueue(
  initialState: CapacityState
): MachineTransition<CapacityState, CapacityCommand> {
  const activeSlots: Record<string, HeldReviewSlot> = {
    ...initialState.activeSlots,
  };
  const openReservations: Record<string, OpenSpendReservation> = {
    ...initialState.openReservations,
  };
  const activeGrants: Record<string, CapacityGrant> = {
    ...initialState.activeGrants,
  };
  const remainingQueue: CapacityRequest[] = [];
  const commands: CapacityCommand[] = [];

  for (const request of initialState.waitingQueue) {
    const probeState: CapacityState = {
      ...initialState,
      activeSlots,
      openReservations,
    };

    // Scan oldest-first without head-of-line blocking: ungrantable slot requests do not stall spend requests behind them.
    if (!canGrantCapacityRequest(probeState, request)) {
      remainingQueue.push(request);
      continue;
    }

    if (request.needsSlot) {
      activeSlots[request.requestId] = {
        ticketKey: request.ticketKey,
        requestId: request.requestId,
      };
    }

    if (request.estimatedMicros > 0) {
      openReservations[request.requestId] = {
        ticketKey: request.ticketKey,
        requestId: request.requestId,
        estimatedMicros: request.estimatedMicros,
        dayKey: initialState.dayKey,
      };
    }

    const grant: CapacityGrant = {
      requestId: request.requestId,
      ticketKey: request.ticketKey,
      slotGrantId: request.needsSlot ? request.requestId : undefined,
      reservationId:
        request.estimatedMicros > 0 ? request.requestId : undefined,
      reservedMicros: request.estimatedMicros,
    };

    activeGrants[request.requestId] = grant;
    commands.push({ kind: "notify_capacity_granted", grant });
  }

  return {
    next: {
      ...initialState,
      activeSlots,
      openReservations,
      waitingQueue: remainingQueue,
      activeGrants,
    },
    commands,
  };
}

/** Pure state machine implementing Capacity slot, spend, queue, settlement, and rollover rules (PRD section 6.6). */
export const capacityMachine = createStateMachine<
  CapacityState,
  CapacityEvent,
  CapacityCommand
>({
  table: {
    capacity: {
      request: (state, event) => {
        const { request } = event;
        if (state.cancelledRequestIds[request.requestId]) {
          return { next: state, commands: [] };
        }
        const existingGrant = state.activeGrants[request.requestId];
        if (existingGrant) {
          if (isGrantStillActive(state, existingGrant)) {
            return {
              next: state,
              commands: [
                { kind: "notify_capacity_granted", grant: existingGrant },
              ],
            };
          }
          return { next: state, commands: [] };
        }
        if (
          state.closedReservationIds[request.requestId] ||
          state.releasedSlotIds[request.requestId]
        ) {
          return { next: state, commands: [] };
        }
        if (
          state.waitingQueue.some(
            (item) => item.requestId === request.requestId
          )
        ) {
          return { next: state, commands: [] };
        }
        return drainCapacityQueue({
          ...state,
          waitingQueue: [...state.waitingQueue, request],
        });
      },

      settle: (state, event) => {
        const existing = state.openReservations[event.requestId];
        if (!existing) {
          return { next: state, commands: [] };
        }
        const nextOpenReservations = { ...state.openReservations };
        delete nextOpenReservations[event.requestId];
        return drainCapacityQueue({
          ...state,
          spentTodayMicros: addUsdMicros(
            state.spentTodayMicros,
            event.actualMicros
          ),
          openReservations: nextOpenReservations,
          closedReservationIds: {
            ...state.closedReservationIds,
            [event.requestId]: true,
          },
        });
      },

      release_reservation: (state, event) => {
        const existing = state.openReservations[event.requestId];
        if (!existing) {
          return { next: state, commands: [] };
        }
        const nextOpenReservations = { ...state.openReservations };
        delete nextOpenReservations[event.requestId];
        return drainCapacityQueue({
          ...state,
          openReservations: nextOpenReservations,
          closedReservationIds: {
            ...state.closedReservationIds,
            [event.requestId]: true,
          },
        });
      },

      release_slot: (state, event) => {
        const existing = state.activeSlots[event.slotGrantId];
        if (!existing) {
          return { next: state, commands: [] };
        }
        const nextActiveSlots = { ...state.activeSlots };
        delete nextActiveSlots[event.slotGrantId];
        return drainCapacityQueue({
          ...state,
          activeSlots: nextActiveSlots,
          releasedSlotIds: {
            ...state.releasedSlotIds,
            [event.slotGrantId]: true,
          },
        });
      },

      cancel: (state, event) => {
        if (state.cancelledRequestIds[event.requestId]) {
          return { next: state, commands: [] };
        }
        const nextCancelled = {
          ...state.cancelledRequestIds,
          [event.requestId]: true as const,
        };
        const nextQueue = state.waitingQueue.filter(
          (item) => item.requestId !== event.requestId
        );
        const nextActiveGrants = { ...state.activeGrants };
        delete nextActiveGrants[event.requestId];

        const nextActiveSlots: Record<string, HeldReviewSlot> = {
          ...state.activeSlots,
        };
        let nextReleasedSlotIds: Record<string, true> = {
          ...state.releasedSlotIds,
        };
        if (nextActiveSlots[event.requestId]) {
          delete nextActiveSlots[event.requestId];
          nextReleasedSlotIds = {
            ...nextReleasedSlotIds,
            [event.requestId]: true as const,
          };
        }

        const nextOpenReservations: Record<string, OpenSpendReservation> = {
          ...state.openReservations,
        };
        let nextClosedReservationIds: Record<string, true> = {
          ...state.closedReservationIds,
        };
        if (nextOpenReservations[event.requestId]) {
          delete nextOpenReservations[event.requestId];
          nextClosedReservationIds = {
            ...nextClosedReservationIds,
            [event.requestId]: true as const,
          };
        }

        return drainCapacityQueue({
          ...state,
          activeSlots: nextActiveSlots,
          openReservations: nextOpenReservations,
          waitingQueue: nextQueue,
          activeGrants: nextActiveGrants,
          closedReservationIds: nextClosedReservationIds,
          releasedSlotIds: nextReleasedSlotIds,
          cancelledRequestIds: nextCancelled,
        });
      },

      day_rollover: (state, event) => {
        if (event.dayKey <= state.dayKey) {
          return { next: state, commands: [] };
        }
        return drainCapacityQueue({
          ...state,
          dayKey: event.dayKey,
          spentTodayMicros: ZERO_USD_MICROS,
        });
      },
    },
  },
  unmatched: (state): MachineTransition<CapacityState, CapacityCommand> => ({
    next: state,
    commands: [],
  }),
});
