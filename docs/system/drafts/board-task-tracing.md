# Document how to continue a trace across a Board task

**Proposal for Vercel Board, held locally.** The task API works as documented.

How should an agent propagate tracing context from the process that creates a task to the process that claims it?

With `@vercel/board@0.87.1` and the local backend, we used task labels to pass `sentry-trace` and `baggage`. Both workers then appeared under the planner's tool call. Labels are visible to board readers. A documented way to pass only the trace context that the receiving process needs would help users decide what belongs there.

<details>
<summary>Try it with a local board</summary>

In the [meetup example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-board), run `pnpm scenario delegate`. Compare the parent IDs on the venue and catering CLI spans with and without copying the trace labels. With the same four model replies replayed against Sentry Local, the run produced one trace with the labels and three without them.

</details>
