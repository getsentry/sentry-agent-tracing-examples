import { createStateMachine } from "./machine-table.ts";
import type { MachineTransition } from "./machine-table.ts";

/** Explicit setup progress states guarding webhook intake (PRD section 6.5). */
export type SetupState =
  | { readonly kind: "new" }
  | { readonly kind: "needs_github_app" }
  | { readonly kind: "needs_sentry" }
  | { readonly kind: "ready" };

/** Setup lifecycle events driven by first deploy and the Worker setup page. */
export type SetupEvent =
  | { readonly kind: "first_deploy" }
  | { readonly kind: "github_app_created" }
  | { readonly kind: "sentry_integration_configured" };

/** Setup machine emits no asynchronous commands. */
export type SetupCommand = never;

/** Initial setup state prior to the first deploy. */
export const INITIAL_SETUP_STATE: SetupState = { kind: "new" };

/** Pure state machine implementing the Setup table in PRD section 6.5. */
export const setupMachine = createStateMachine<
  SetupState,
  SetupEvent,
  SetupCommand
>({
  table: {
    new: {
      first_deploy: () => ({
        next: { kind: "needs_github_app" },
        commands: [],
      }),
    },
    needs_github_app: {
      github_app_created: () => ({
        next: { kind: "needs_sentry" },
        commands: [],
      }),
    },
    needs_sentry: {
      sentry_integration_configured: () => ({
        next: { kind: "ready" },
        commands: [],
      }),
    },
    ready: {},
  },
  unmatched: (state): MachineTransition<SetupState, SetupCommand> => ({
    next: state,
    commands: [],
  }),
});

/** Returns true only when factory setup is complete and incoming webhooks may be accepted. */
export function isFactoryReadyForWebhooks(state: SetupState): boolean {
  return state.kind === "ready";
}
