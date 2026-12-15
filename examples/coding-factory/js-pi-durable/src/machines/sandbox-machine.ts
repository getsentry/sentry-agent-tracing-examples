import type { TicketKey } from "../core/factory-types.ts";
import { createStateMachine } from "./machine-table.ts";
import type { MachineTransition } from "./machine-table.ts";

/** Sandbox container states for one ticket (PRD section 6.4). */
export type SandboxState =
  | { readonly kind: "none" }
  | {
      readonly kind: "starting";
      readonly ticketKey: TicketKey;
      readonly branch: string;
      readonly cloneFrom: "default" | "ticket_branch";
      readonly hasRemoteBranch: boolean;
    }
  | {
      readonly kind: "ready";
      readonly ticketKey: TicketKey;
      readonly branch: string;
      readonly hasRemoteBranch: boolean;
    };

/** Events driving the per-ticket sandbox lifecycle. */
export type SandboxEvent =
  | {
      readonly kind: "ticket_entered_fixing";
      readonly ticketKey: TicketKey;
      readonly branch: string;
      readonly hasExistingBranch: boolean;
    }
  | { readonly kind: "clone_done" }
  | { readonly kind: "branch_pushed" }
  | { readonly kind: "container_restarted" }
  | { readonly kind: "ticket_left_fixing" };

/** Side-effect commands emitted by the Sandbox state machine. */
export type SandboxCommand =
  | {
      readonly kind: "ensure_sandbox_and_clone";
      readonly ticketKey: TicketKey;
      readonly branch: string;
      readonly cloneFrom: "default" | "ticket_branch";
    }
  | {
      readonly kind: "stop_sandbox";
      readonly ticketKey: TicketKey;
    };

/** Initial idle sandbox state. */
export const INITIAL_SANDBOX_STATE: SandboxState = { kind: "none" };

/** Pure state machine implementing the Sandbox table in PRD section 6.4. */
export const sandboxMachine = createStateMachine<
  SandboxState,
  SandboxEvent,
  SandboxCommand
>({
  table: {
    none: {
      ticket_entered_fixing: (_state, event) => {
        const cloneFrom = event.hasExistingBranch ? "ticket_branch" : "default";
        return {
          next: {
            kind: "starting",
            ticketKey: event.ticketKey,
            branch: event.branch,
            cloneFrom,
            hasRemoteBranch: event.hasExistingBranch,
          },
          commands: [
            {
              kind: "ensure_sandbox_and_clone",
              ticketKey: event.ticketKey,
              branch: event.branch,
              cloneFrom,
            },
          ],
        };
      },
    },
    starting: {
      branch_pushed: (state) => ({
        next: {
          ...state,
          hasRemoteBranch: true,
        },
        commands: [],
      }),
      clone_done: (state) => {
        if (state.hasRemoteBranch && state.cloneFrom === "default") {
          return {
            next: {
              ...state,
              cloneFrom: "ticket_branch",
            },
            commands: [
              {
                kind: "ensure_sandbox_and_clone",
                ticketKey: state.ticketKey,
                branch: state.branch,
                cloneFrom: "ticket_branch",
              },
            ],
          };
        }
        return {
          next: {
            kind: "ready",
            ticketKey: state.ticketKey,
            branch: state.branch,
            hasRemoteBranch:
              state.hasRemoteBranch || state.cloneFrom === "ticket_branch",
          },
          commands: [],
        };
      },
      container_restarted: (state) => {
        const cloneFrom = state.hasRemoteBranch
          ? "ticket_branch"
          : state.cloneFrom;
        return {
          next: {
            ...state,
            cloneFrom,
          },
          commands: [
            {
              kind: "ensure_sandbox_and_clone",
              ticketKey: state.ticketKey,
              branch: state.branch,
              cloneFrom,
            },
          ],
        };
      },
      ticket_left_fixing: (state) => ({
        next: { kind: "none" },
        commands: [{ kind: "stop_sandbox", ticketKey: state.ticketKey }],
      }),
    },
    ready: {
      branch_pushed: (state) => ({
        next: {
          ...state,
          hasRemoteBranch: true,
        },
        commands: [],
      }),
      container_restarted: (state) => {
        const cloneFrom = state.hasRemoteBranch ? "ticket_branch" : "default";
        return {
          next: {
            kind: "starting",
            ticketKey: state.ticketKey,
            branch: state.branch,
            cloneFrom,
            hasRemoteBranch: state.hasRemoteBranch,
          },
          commands: [
            {
              kind: "ensure_sandbox_and_clone",
              ticketKey: state.ticketKey,
              branch: state.branch,
              cloneFrom,
            },
          ],
        };
      },
      ticket_left_fixing: (state) => ({
        next: { kind: "none" },
        commands: [{ kind: "stop_sandbox", ticketKey: state.ticketKey }],
      }),
    },
  },
  unmatched: (state): MachineTransition<SandboxState, SandboxCommand> => ({
    next: state,
    commands: [],
  }),
});
