# Where the traces go

For a small SDK reproduction, use [Sentry Local](https://cli.sentry.dev/commands/local/). For a full example, the checker also drives the app, records the requests it makes and checks the resulting trace against the [contracts](../../docs/system/contracts.md).

| Run | What runs for real | Where the SDK sends data |
| --- | --- | --- |
| Standalone SDK reproduction | The SDK and a small app, usually with a scripted model reply | Sentry Local on loopback |
| [MCP client tests](mcp-client/README.md) | The command-line client and an MCP server with scripted tool results | A separate Sentry Local session per test |
| [Example checks](src/runner.ts) and [chat end-to-end test](test/e2e-chat-js-ai-sdk.test.ts) | The example and its SDK. Model, Slack and GitHub calls go to emulators. | A separate [Sentry Local session](src/receiver/sentry-local.ts) per JavaScript, Python, PHP or Laravel scenario |
| [Live run](../../docs/system/checker.md#3-live-mode) | The example, model and hosted Sentry. Ordinary examples still emulate Slack and GitHub. | The checker forwards the capture to the example’s project and queries Sentry to verify ingestion. |
| [Install check](../../docs/system/checker.md#3a-install-check) | The setup a user copies, in a dedicated sandbox | The example’s real integration. Run separately when the setup itself needs testing. |

The [CI workflow](../../.github/workflows/cells.yml) runs affected examples on pull requests and pushes to main. Shared checker changes select all emulated examples. The checker test job includes the chat and MCP tests. New examples start advisory. [Monday’s dependency check](../../.github/workflows/latest.yml) uses emulators. On Wednesdays at 09:17 UTC the workflow checks the versions pinned in the repo against real OpenRouter and Sentry. Only examples that emulate external services run on the schedule. The coding factory emulates its external services. Board is live-only and requires an explicit example ID.

Scheduled and manual live runs stop sending new model requests after the checker observes spending of $1.00 for Eve, $0.12 each for Next.js and Flue, or $0.03 per other example. A request already in progress can exceed that threshold. A manual run can set one cap that applies to each selected example. The hosted job uploads only its summary. Raw local captures can include prompts and replies.

Retrieval scenarios need Docker. The checker starts one PostgreSQL container with pgvector per scenario, bound to a random loopback port. It overrides `DATABASE_URL` for the child process and removes the database on exit.

## Reading a run

The [outcomes guide](outcomes.md) explains the SDK, hosted Sentry and application code columns. It lists the evidence for each expected failure and when to ask a maintainer to act. Emulated runs leave hosted results unchecked. A live pass can depend on an app workaround.

Start with `pnpm --dir tools/checker run doctor chat/js-ai-sdk` to check local setup. Use `pnpm --dir tools/checker ledger watch` for the read-only upstream release report.

## Check a conversation

For the [Mastra planner](../../examples/multi-agent/js-mastra/), the checks follow one synthetic question through to the answer.

1. **SDK output.** Sentry Local captures the outgoing spans in emulated mode. The first model call should send a message array with a user role. Mastra wraps the array, so the SDK shape check still reports an expected failure.
2. **Hosted Sentry.** Every live run also looks up that role in span search. It asks the Conversations API for the planner’s conversation and checks the original trace and span IDs. Both the question and final answer must match what the app received and returned. The scenario passes temporary SHA-256 digests to the checker. Neither text nor digests enter the report.
3. **Conversations reader.** To check the frontend, point the live run at a trusted [Sentry checkout](https://github.com/getsentry/sentry) with its JavaScript dependencies installed.

```sh
SENTRY_FRONTEND_DIR=/absolute/path/to/sentry pnpm --dir tools/checker live multi-agent/js-mastra --max-cost 0.03
```

The checker passes the hosted response to [Sentry’s own conversation parser](scripts/conversations.spec.ts) through standard input. Only a matching prompt followed by one blank reply is an expected failure while Mastra lists the message format gap. A different answer, a missing prompt or a broken replay fails the run. A matching answer flags a possible recovery. With the pinned SDK both answers were blank in [the reader we tested](https://github.com/getsentry/sentry/blob/c1b125d288205fa8408668d096ebe6b1c3210898/static/app/views/explore/conversations/utils/conversationMessages.ts). This tests the selected checkout’s message extraction. It does not open a browser or establish which revision is deployed. Without the checkout, including in weekly CI, the frontend row says `skipped`.

## Inspect one SDK locally

Use synthetic data and a free loopback port. With the Sentry CLI installed, start the receiver in one terminal.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

To match the test version without a global install, run the following from the repository root instead. The temporary home keeps this version's cache separate from other Sentry CLI installations.

```sh
pnpm --dir tools/checker install --frozen-lockfile
(
  home=$(mktemp -d) || exit 1
  trap 'rm -rf "$home"' EXIT
  HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache" \
    tools/checker/node_modules/.bin/sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
)
```

In a second terminal point the app at the local DSN before starting it. This exercises the SDK's normal transport and avoids sending a second copy via Spotlight. Replace any hardcoded or framework-specific DSN too.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
```

Run the reproduction and compare its output with the SDK data. Stop the receiver with Ctrl-C. A local capture proves what the SDK sent. Hosted storage, server scrubbing and cost require a live check.

For parent IDs and other fields missing from the summary, use a session in place of `serve`. Start it on a free port and point the app at the DSN printed by `session create`. Replace `SESSION_ID` and `ENVELOPE_ID` with the IDs printed by the preceding commands.

```sh
sentry local session create example --host 127.0.0.1 --port 8970
# Run the app with the session DSN.
sentry local envelope list SESSION_ID
sentry local envelope view SESSION_ID ENVELOPE_ID --json
sentry local session close SESSION_ID
```

## What the checker adds

The [runner](src/runner.ts) points the app at a temporary Sentry Local session. Each session uses a private CLI home and a free loopback port. As envelopes arrive, the checker reads the originals with `sentry local envelope view` because the stream summary omits parent IDs and some fields needed for [privacy checks](src/evaluator/privacy-checks.ts). It writes them to `capture.ndjson` so [Eve](../../examples/channel-bot/js-eve/scripts/scenario.mts) and [Flue](../../examples/background/js-flue/scripts/scenario.mts) can check intermediate results. After the app exits, the checker waits for two seconds without a delivery, up to 15 seconds. It then closes the session and checks for any remaining envelopes before evaluating the trace.

The [checker receiver](src/receiver/server.ts) still forwards live runs to hosted Sentry and accepts [OpenTelemetry traces](src/receiver/otlp-parser.ts) for Go and Rust. Sentry Local 4.8.0 returned HTTP 404 for both `/v1/traces` and `/api/<project>/integration/otlp/v1/traces` in our checks.
