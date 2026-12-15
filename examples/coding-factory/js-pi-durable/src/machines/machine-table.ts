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
  transition: (state: State, event: Event) => MachineTransition<State, Command>;
}

/** Builds a pure state machine whose transitions come directly from a static table plus an unmatched handler. */
export const createStateMachine = <
  State extends { readonly kind: string },
  Event extends { readonly kind: string },
  Command,
>(definition: {
  readonly table: MachineTable<State, Event, Command>;
  readonly unmatched: (
    state: State,
    event: Event
  ) => MachineTransition<State, Command>;
}): StateMachine<State, Event, Command> => ({
  table: definition.table,
  transition(state: State, event: Event): MachineTransition<State, Command> {
    const stateKind: State["kind"] = state.kind;
    const eventKind: Event["kind"] = event.kind;
    const handler = definition.table[stateKind][eventKind];
    if (
      handler &&
      matchesState(state, stateKind) &&
      matchesEvent(event, eventKind)
    ) {
      return handler(state, event) ?? definition.unmatched(state, event);
    }
    return definition.unmatched(state, event);
  },
});
const matchesState = <S extends { readonly kind: string }, K extends S["kind"]>(
  state: S,
  kind: K
): state is S & NarrowStateVariant<S, K> => state.kind === kind;
const matchesEvent = <E extends { readonly kind: string }, K extends E["kind"]>(
  event: E,
  kind: K
): event is Extract<E, { readonly kind: K }> => event.kind === kind;
