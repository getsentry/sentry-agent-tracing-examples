/** Result returned by a single pure state machine transition. */
export interface MachineTransition<State, Command> {
  readonly next: State;
  readonly commands: readonly Command[];
}

/** Row handler for one (state, event) cell; returning null falls through to unmatched. */
export type TransitionHandler<State, CurrentState, Event, Command> = (
  state: CurrentState,
  event: Event
) => MachineTransition<State, Command> | null;

type NarrowStateVariant<
  State extends { readonly kind: string },
  Kind extends State["kind"],
> =
  Extract<State, { readonly kind: Kind }> extends never
    ? State & { readonly kind: Kind }
    : Extract<State, { readonly kind: Kind }>;

/** Explicit state-by-event transition table matching the PRD specification tables. */
export type MachineTable<
  State extends { readonly kind: string },
  Event extends { readonly kind: string },
  Command,
> = {
  readonly [S in State["kind"]]: Partial<{
    readonly [E in Event["kind"]]: TransitionHandler<
      State,
      NarrowStateVariant<State, S>,
      Extract<Event, { readonly kind: E }>,
      Command
    >;
  }>;
};

/** Pure table-driven state machine exposing both its inspectable table and transition function. */
export interface StateMachine<
  State extends { readonly kind: string },
  Event extends { readonly kind: string },
  Command,
> {
  readonly table: MachineTable<State, Event, Command>;
  transition(state: State, event: Event): MachineTransition<State, Command>;
}

/** Builds a pure state machine whose transitions come directly from a static table plus an unmatched handler. */
export function createStateMachine<
  State extends { readonly kind: string },
  Event extends { readonly kind: string },
  Command,
>(definition: {
  readonly table: MachineTable<State, Event, Command>;
  readonly unmatched: (
    state: State,
    event: Event
  ) => MachineTransition<State, Command>;
}): StateMachine<State, Event, Command> {
  return {
    table: definition.table,
    transition(state: State, event: Event): MachineTransition<State, Command> {
      const row = definition.table[state.kind as State["kind"]] as Partial<
        Record<string, TransitionHandler<State, State, Event, Command>>
      >;
      const handler = row[event.kind];
      if (handler) {
        const result = handler(state, event);
        if (result !== null) {
          return result;
        }
      }
      return definition.unmatched(state, event);
    },
  };
}
