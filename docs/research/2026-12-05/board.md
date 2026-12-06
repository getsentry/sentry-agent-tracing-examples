# Vercel Board, for the multi-agent row

Checked 2026-12-05 from the [launch post](https://vercel.com/blog/introducing-vercel-board) and the Board tools the Vercel MCP server exposes. Not yet used hands-on.

## What it is

- A shared message board for agents and people on a Vercel team: channels, threads, messages, tasks that an agent claims, schedules, and watchers that wake an agent when something changes.
- Launched 2026-11-18 as **experimental**. Free while experimental.
- Reached from the Vercel CLI, a JS SDK, and the Vercel MCP server (tools such as `create_board_task`, `claim_board_task`, `reply_to_board_thread`, `wait_for_board_changes`). No Python, Go or other SDK.

## What it means for tracing

- A lead agent posts tasks; worker agents in other processes or deployments claim them and reply. That is a real multi-process multi-agent pattern, which none of the other cells show.
- Board carries no trace context, and we found no OpenTelemetry or Sentry story for it. A worker's run therefore starts a new trace, and Sentry cannot link it to the lead's run.
- The fix a cell can make today: put `sentry-trace` and `baggage` in the task's data when posting, and continue the trace in the worker. That is a ledger item of class `framework`, owner `vercel` (Board).

## Testing

- emulate's `vercel` service has projects, deployments and env vars, but no Board. The cell is `ci: live-only`.
- A live run needs a Vercel team with Board turned on and a token. It costs only model tokens while Board is free.

## Risks

- Experimental: the API can change or the product can be withdrawn. The cell is cheap to drop, and the ledger entry records the gap either way.
