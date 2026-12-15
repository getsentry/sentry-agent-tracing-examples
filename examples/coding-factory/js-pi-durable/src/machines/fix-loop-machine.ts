import { createStateMachine } from "./machine-table.ts";
import type { MachineTransition } from "./machine-table.ts";

/** Whether the fix loop is implementing a code fix or adding missing telemetry. */
export type FixLoopGoal = "fix" | "instrument";

/** Sub-states of the fixer/push/reviewer loop inside a ticket's fixing phase (PRD section 6.2). */
export type FixLoopState =
  | {
      readonly kind: "writing";
      readonly round: number;
      readonly goal: FixLoopGoal;
      readonly feedback?: string;
    }
  | {
      readonly kind: "pushing";
      readonly round: number;
      readonly goal: FixLoopGoal;
      readonly commitSha: string;
    }
  | {
      readonly kind: "reviewing";
      readonly round: number;
      readonly goal: FixLoopGoal;
      readonly commitSha: string;
    }
  | {
      readonly kind: "done";
      readonly round: number;
      readonly outcome: "fix_loop_passed" | "budget_spent";
    };

/** Events accepted by the inner fix loop state machine. */
export type FixLoopEvent =
  | { readonly kind: "change_submitted"; readonly commitSha: string }
  | { readonly kind: "pushed" }
  | { readonly kind: "reviewer_passed" }
  | { readonly kind: "reviewer_sent_back"; readonly review: string }
  | { readonly kind: "budget_spent" };

/** Commands requested by the inner fix loop for the ticket machine to schedule or gate via Capacity. */
export type FixLoopCommand =
  | {
      readonly kind: "push_branch";
      readonly commitSha: string;
      readonly round: number;
    }
  | {
      readonly kind: "run_reviewer";
      readonly commitSha: string;
      readonly round: number;
    }
  | {
      readonly kind: "run_fixer";
      readonly goal: FixLoopGoal;
      readonly round: number;
      readonly review?: string;
    }
  | {
      readonly kind: "emit_fix_loop_done";
      readonly outcome: "fix_loop_passed" | "budget_spent";
    };

/** Creates the initial writing state for a fix loop round. */
export function createFixLoopState(
  goal: FixLoopGoal,
  round = 1,
  feedback?: string
): FixLoopState {
  return {
    kind: "writing",
    round,
    goal,
    feedback,
  };
}

function stopForBudget(
  state: FixLoopState
): MachineTransition<FixLoopState, FixLoopCommand> {
  return {
    next: {
      kind: "done",
      round: state.round,
      outcome: "budget_spent",
    },
    commands: [{ kind: "emit_fix_loop_done", outcome: "budget_spent" }],
  };
}

/** Pure state machine implementing the Fix loop table in PRD section 6.2 and section 9.5. */
export const fixLoopMachine = createStateMachine<
  FixLoopState,
  FixLoopEvent,
  FixLoopCommand
>({
  table: {
    writing: {
      change_submitted: (state, event) => ({
        next: {
          kind: "pushing",
          round: state.round,
          goal: state.goal,
          commitSha: event.commitSha,
        },
        commands: [
          {
            kind: "push_branch",
            commitSha: event.commitSha,
            round: state.round,
          },
        ],
      }),
      budget_spent: (state) => stopForBudget(state),
    },
    pushing: {
      pushed: (state) => ({
        next: {
          kind: "reviewing",
          round: state.round,
          goal: state.goal,
          commitSha: state.commitSha,
        },
        commands: [
          {
            kind: "run_reviewer",
            commitSha: state.commitSha,
            round: state.round,
          },
        ],
      }),
      budget_spent: (state) => stopForBudget(state),
    },
    reviewing: {
      reviewer_passed: (state) => ({
        next: {
          kind: "done",
          round: state.round,
          outcome: "fix_loop_passed",
        },
        commands: [{ kind: "emit_fix_loop_done", outcome: "fix_loop_passed" }],
      }),
      reviewer_sent_back: (state, event) => {
        const nextRound = state.round + 1;
        return {
          next: {
            kind: "writing",
            round: nextRound,
            goal: state.goal,
            feedback: event.review,
          },
          commands: [
            {
              kind: "run_fixer",
              goal: state.goal,
              round: nextRound,
              review: event.review,
            },
          ],
        };
      },
      budget_spent: (state) => stopForBudget(state),
    },
    done: {},
  },
  unmatched: (state): MachineTransition<FixLoopState, FixLoopCommand> => ({
    next: state,
    commands: [],
  }),
});
