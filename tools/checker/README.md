# Where the traces go

**Trying an example?** [Track a package locally](../../README.md#run-a-check-without-credentials) or follow "Driving it" in [the example you chose](../../README.md#choose-an-example). The checker runs the app, records the calls it makes and compares them with the trace.

**Debugging the SDK in isolation?** [Send a single request to Sentry Local](#inspect-one-sdk-locally) without running the examples.

## Reading a run

Start with the question the example answers. In [the shipment example](../../examples/mcp/js-mcp-sdk/), did the server look up the order? Did the agent stop when the order was missing?

`PASS (2 scenarios)` means both exercises ran without a new failure. **Reference checks** tell you how much of the tracing setup the evidence supports, one scenario at a time.

| Result | What to do |
| --- | --- |
| `needs review` | Inspect the failed step, including any [known exception](ledger/apps/). A passing regression check can still have a missing span. |
| `unverified` | Get evidence for the unchecked step. Local checks stop at what left the app. |
| `verified` | Every applicable required stage passed. An opt-out can be verified locally when the app completed and sent nothing. This result covers that scenario only. |

`off` means the step doesn't apply. A transcript replay tests a local copy of Sentry's display code. Open the deployed page before making a claim about what readers see there.

Run this from the repository root for individual results and the code each check depends on. For a known gap, the last lines give the recorded explanation and where to investigate. Confirm that explanation against the current versions.

```sh
pnpm --dir tools/checker check mcp/js-mcp-sdk --details
```

Changing what the checker prints? `node tools/checker/eval/run.ts` scores whether coding agents can act on its last lines. It uses your Claude subscription.

If setup fails, use `pnpm --dir tools/checker run doctor mcp/js-mcp-sdk`. Keep `run` here because pnpm has its own `doctor` command.

## Where did the data disappear?

Follow the same action from the app to the screen. Stop at the first difference. If you only have evidence from one side, the cause is still open.

| Compare | What to check next |
| --- | --- |
| App and scenario | Compare the [client's record](../../examples/mcp/js-mcp-sdk/client.ts) with the actual tool calls or provider requests. Fix the app or exercise if the lookup never ran. |
| App and framework | Inspect the framework's callback or native OpenTelemetry span. If it omits the tool name, verify its settings and version before asking the framework to expose it. |
| Framework and SDK | Start from the [documented setup](../../docs/system/baseline.md). Check initialization order, sampling, privacy and flushing. If the callback includes the name but the SDK drops it, isolate that integration in [Sentry Local](#inspect-one-sdk-locally). |
| App output and hosted Sentry | Compare the same trace and span IDs in a [live run](../../docs/system/checker.md#3-live-mode). If search misses a span, compare the project’s accepted and indexed counts, then search by trace ID. A missing search result alone cannot prove a drop. If Sentry supplied a missing value, verify that the reader can actually find it. |
| Stored data and screen | [Replay the conversation](#check-a-conversation). If the API returned the right answer but the panel is blank, isolate which message format the reader received. |

For the shipment example, start with `runs/examples/mcp/js-mcp-sdk/summary.json`. Each scenario has `results.json` for the checks and `capture.ndjson` for the raw data. Keep captures private. They can contain prompts and replies.

<details>
<summary>What runs locally and what gets sent to a service</summary>

| Run | What runs for real | Where the SDK sends data |
| --- | --- | --- |
| Standalone SDK reproduction | The SDK and a small app, usually with a scripted model reply | Sentry Local on loopback |
| [MCP client tests](mcp-client/README.md) | The command-line client and an MCP server with scripted tool results | A separate Sentry Local session per test |
| [Example checks](src/runner.ts) and [chat end-to-end test](test/flows/chat/js-ai-sdk.test.ts) | The example and its SDK. Model, Slack and GitHub calls go to emulators. | A separate [Sentry Local session](src/receiver/sentry-local.ts) per envelope-based scenario, including Go and Rust MCP servers |
| [Go chat](../../examples/chat/go-anthropic/), [Go ADK](../../examples/background/go-adk/) and [Rust Rig](../../examples/background/rust-rig/) offline | Native OpenTelemetry spans with scripted model replies | The [OTLP receiver](src/receiver/server.ts), after local Collector redaction for normal Rig jobs |
| [Live run](../../docs/system/checker.md#3-live-mode) | The example, model and hosted Sentry. Ordinary examples still emulate Slack and GitHub. | The checker forwards the capture to the example's project and queries Sentry to verify ingestion. |
| [Install check](../../docs/system/checker.md#3a-install-check) | The setup a user copies, in a dedicated sandbox | The example's real integration. Run separately when the setup itself needs testing. |

Retrieval scenarios need Docker. The checker starts one PostgreSQL container with pgvector per scenario, binds it to a random loopback port and removes it on exit.

</details>

<details>
<summary>Which examples run in CI and how much live checks can spend</summary>

The [main workflow](../../.github/workflows/cells.yml) selects affected examples for pull requests and pushes to main. Changes to shared code or setup select all examples under `examples/`. A change to one app’s verification record selects only that app. New examples start as advisory. [Mistral has its own workflow](../../.github/workflows/mistral-support.yml). The chat example runs its end-to-end assertions in its own job. The checker job runs the shared tests and the MCP client tests.

[Monday's dependency check](../../.github/workflows/latest.yml) uses emulators. On Wednesdays at 09:17 UTC, the main workflow checks pinned versions with real OpenRouter and hosted Sentry. Both use the same [manifest reader](src/manifest.ts), [selection rules and budgets](src/ci-matrix.ts) and [build steps](../../.github/actions/setup-example/action.yml). These schedules cover emulated examples under `examples/`. Run Vercel Board and Mistral explicitly for hosted evidence.

Scheduled and manual live runs stop sending new model requests after the checker observes spending of $1.00 for Eve, $0.25 for the coding factory, $0.12 each for Next.js and Flue, or $0.03 per other example. A request already in progress can exceed that threshold. A manual run can set one cap that applies to each selected example. The hosted job uploads only its summary. Raw local captures can include prompts and replies.

</details>

<details>
<summary>How to check for released SDK fixes</summary>

Run `pnpm --dir tools/checker ledger watch` for a read-only report. The [weekly job](../../.github/workflows/upstream-watch.yml) adds `--retest` to [check released fixes in isolation](ledger/retests.md). Before removing a workaround that affects hosted data, confirm the fix with a live run.

</details>

## How to verify an example

Start with a question you could answer from a trace. For a missing order, can you find the failed lookup on the server and tell that the agent stopped there?

1. **Record what happened.** The scenario driver checks the app’s answer and records [what it observed](evidence.md). The checker also records requests to the model. A plausible reply alone cannot prove that a lookup succeeded.
2. **Check what left the app.** Compare that record with the captured spans, errors and logs. The [shared rules](contracts/shared.yaml) check things like model calls, conversation IDs and privacy. [Rules for each task](contracts/rows/) describe the relationships that matter for that workflow. For the order service, follow the server request back through the HTTP spans to the client tool call in the same trace.
3. **Check storage and display separately.** A live run queries hosted Sentry for the same traces. For a conversation, compare the returned messages to the app’s answers, in order. A [local replay](#check-a-conversation) tests the selected version of the display code. Check the deployed page to confirm what users see.
4. **Retest changes.** Pull requests exercise the affected apps locally. The [scheduled checks](../../.github/workflows/cells.yml) repeat live runs. The [release check](ledger/retests.md) tries eligible SDK fixes in a temporary copy with the workaround or exception removed.

### Where to put each part

Use the [contributor checklist](../../docs/system/README.md#adding-a-cell) for setup and testing.

| What you are adding | Where it goes |
| --- | --- |
| The task, setup, code to copy and what a reader should see | [Example guide](../../examples/mcp/js-mcp-sdk/README.md) |
| Actions, expected turns and privacy settings | [Example manifest](../../examples/mcp/js-mcp-sdk/example.yaml) |
| Reasons for extra Sentry code and exceptions to specific checks | [Checker record](ledger/apps/mcp/js-mcp-sdk.yaml) under `tools/checker/ledger/apps/<example-id>.yaml` |
| Date, revision, SDK version, cost and trace links from independent verification | Local notes in `runs/` |

Match each `sentry-manual:` marker to an item in `entries`. Each item in `expected-failures` names the check and the entry that explains it. Use `hosted: required` if the stored result must pass despite a difference in the SDK output. Run `pnpm --dir tools/checker ledger lint` before committing.

These rules travel with the repository. Keep investigation notes, traces and draft reports in the ignored `runs/` directory. A green run with exceptions establishes that the app passed the current requirements. Verify each outcome the guide promises before recommending the setup.

## Check a conversation

Every example declares an [app evidence record](evidence.md). Conversation checks compare the actual prompts and replies with the SDK output and, on live runs, the Conversations API. Classifiers compare the chosen route. Jobs compare the agents that participated. Content-off scenarios report only that the action occurred.

To check the deployed page, follow `Open transcript` in the live output for a turn that records content on Sentry SaaS. Check the project and conversation, then read the **Transcript** tab. Compare the user message and final answer with the app for each turn in order. Expand wrapped Slack content. A tool call or a delegate's answer does not count as the final answer. Record the link, date and result separately. CI never signs in to the deployed page.

To replay a conversation, point a live run at a trusted [Sentry checkout](https://github.com/getsentry/sentry) with its JavaScript dependencies installed.

```sh
SENTRY_FRONTEND_DIR=/absolute/path/to/sentry pnpm --dir tools/checker live multi-agent/js-mastra --max-cost 0.03
```

The checker passes the hosted response to [Sentry's own conversation parser](scripts/conversations.spec.ts) through standard input. Only a matching prompt followed by one blank reply is an expected failure while the [Mastra record](ledger/apps/multi-agent/js-mastra.yaml) allows that result. A different answer, a missing prompt or a broken replay fails the run. A matching answer flags a possible recovery. With the pinned SDK both answers were blank in [the reader we tested](https://github.com/getsentry/sentry/blob/c1b125d288205fa8408668d096ebe6b1c3210898/static/app/views/explore/conversations/utils/conversationMessages.ts). This tests the selected checkout's message extraction. It does not open a browser or establish which revision is deployed. Without the checkout, including in weekly CI, the frontend row says `skipped`.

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

The [runner](src/runner.ts) points the app at a temporary Sentry Local session. Each session uses a private CLI home and a free loopback port. As envelopes arrive, the checker reads the originals from the session's daemon, as `sentry local envelope view` does, because the stream summary omits parent IDs and some fields needed for [privacy checks](src/evaluator/privacy-checks.ts). It writes them to `capture.ndjson` so [Eve](../../examples/channel-bot/js-eve/scripts/scenario.mts) and [Flue](../../examples/background/js-flue/scripts/scenario.mts) can check intermediate results. After the app exits, the checker waits for two seconds without a delivery, up to 15 seconds. It then closes the session and checks for any remaining envelopes before evaluating the trace.

Set `parallel: true` in the example manifest to run its local scenarios at the same time, each in its own checker process. Use it only when the scenarios share no files or ports.

The [checker receiver](src/receiver/server.ts) forwards live runs to hosted Sentry. Set `transport: otlp` in the example manifest when a framework exports [OpenTelemetry traces](src/receiver/otlp-parser.ts) over HTTP. This also accepts Sentry envelopes, for example an error in the Go chat app. Sentry Local 4.8.0 returned HTTP 404 for both `/v1/traces` and `/api/<project>/integration/otlp/v1/traces` in our checks.
