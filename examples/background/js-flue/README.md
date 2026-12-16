# `background/js-flue`: a pull request reviewer in GitHub Actions

Migrated from [`github-harness-flue/`](../../../github-harness-flue/).

## What it is

A headless PR reviewer built with [Flue](https://flueframework.com) 2.3.1 (`background` row, `js` column, `@sentry/node` 11.24.0). A GitHub Actions job runs it once per pull request event with `flue run`; nobody waits on it. The run reviews only the pull request in `PR_NUMBER`, which the workflow sets from the event; its tools take no pull request number from the model. The `review-lead` agent (`x-ai/grok-4.5`) reads the pull request from the GitHub API, delegates a correctness pass and a style pass to two subagents (`openai/gpt-5.6-luna`) in parallel with one-line task instructions, and posts the combined review as a comment on the pull request. Each run is one Flue conversation with a fresh id. Application code, not the model, hands each subagent the diff: `read_pull_request` saves it with `usePersistentState`, and each subagent's agent function, which Flue renders at delegation time, adds it to the subagent's instructions with `useInstruction`.

### How tracing works

- **Automatic** — After registration, Sentry’s Flue integration traces the lead reviewer, its delegates, model calls and tools.
- **App code** — The [review command](package.json) loads Sentry before Flue. The [setup](src/instrument.ts) registers `createFlueInstrumentation()` and a shutdown hook that runs after Flue finishes its spans.
- **Delivery** — The hook waits up to five seconds for the Node SDK to send buffered spans before the command exits.

## Scenarios

Each scenario opens a pull request in `GITHUB_REPOSITORY` the way its author would, between two temporary branches cut from the default branch: a base branch with [`fixtures/base/`](fixtures/base/), and a head branch with [`fixtures/first-push/`](fixtures/first-push/) (a retry helper with an off-by-one loop and a dropped `response.ok` check). It runs the reviewer on it exactly as [`github-workflow/review.yml`](github-workflow/review.yml) does (`PR_NUMBER=<n> pnpm review --message "Review pull request #<n> and post your review."`), with `GITHUB_API_URL` pointed at a recording pass-through to GitHub, so it can check the calls the reviewer made and GitHub's answers. Then it checks the pull request and the capture, and at the end closes the pull request and deletes both branches, also after a setup that failed halfway. It attempts every cleanup step and fails the run if any of them failed. Nothing is written to the default branch.

- **`run`** (`pnpm scenario run`, 2 turns): two runs one after the other, as the workflow's `opened` and `synchronize` events start them. Run 1 reviews the pull request as opened. The author then pushes [`fixtures/second-push/`](fixtures/second-push/), which fixes the findings, and run 2 reviews it again. The script fails unless each run read the diff of the push it was started for (run 1 holds the off-by-one loop; run 2 holds the fix and not the loop), each run added exactly one comment, and each run's trace has a `read_pull_request` result holding every file patch GitHub returned for that run's read, an `execute_tool` span for `post_review`, and two delegated agent spans, each with a model call whose input (system instructions and messages) holds every one of those patches.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): the reviewer runs with no GitHub token on a public repository, as when the workflow's `GITHUB_TOKEN` line is missing. Reading the public repository works, the subagents review it, and `post_review` fails with GitHub's `401 Requires authentication`. A real model reaches it the same way: posting is the last step of every review. The script fails unless GitHub answered the reviewer's `POST /repos/<repo>/issues/<n>/comments` with 401, no comment was posted, and the capture holds an `execute_tool` span for `post_review` (by `gen_ai.operation.name` and `gen_ai.tool.name`) with error status.

The capture assertions read the file the checker writes as items arrive (`CHECKER_CAPTURE_FILE`), after the reviewer process has exited, so they also prove the spans were delivered before the exit. Run by hand without the checker, they are skipped with a warning.

## Entry points

- **`flue run src/agents/review.ts`** (`pnpm review --message ...`): the CLI run a GitHub Actions job makes. Both scenarios drive it.
- **[`github-workflow/review.yml`](github-workflow/review.yml)**: the workflow that starts it on `pull_request` (`opened`, `synchronize`). Not driven by a scenario; the scenarios run the same command with the same environment (`GITHUB_API_URL`, `GITHUB_REPOSITORY`, `GITHUB_TOKEN`). The [install check](#install-check) runs it on real GitHub Actions.

## Driving it

1. Install, with Node.js 24 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/background/js-flue install
   ```
2. Run offline against emulate (model and GitHub) through the checker. Run it with `CI=true`, as GitHub Actions does:
   ```bash
   CI=true pnpm --dir tools/checker check examples/background/js-flue --mode emulated
   ```
   The checker seeds `@emulators/github` from the `github:` block of [`emulate.yaml`](emulate.yaml) (users `jane` and `github-actions`, their tokens, the public repository `jane/storefront`) and resets it to that seed before each scenario, so the scenario's pull request is always `#1`. Like GitHub, it moves an open pull request's head to its branch's new tip after a push, so the second run reads the fix. The scripted lead replies delegate with one-line task instructions, as a real lead does. It sets `GITHUB_API_URL` and `MODEL_BASE_URL`. Against the emulator the script always uses the seeded repository and tokens, and ignores exported `GITHUB_REPOSITORY` and `GITHUB_TOKEN`.

What the capture holds for each run (`runs/examples/background/js-flue/<scenario>/capture.ndjson`):

```text
invoke_agent review-lead                  root span of the run's trace
├─ chat x-ai/grok-4.5                     asks for the pull request
├─ execute_tool read_pull_request         GET pulls/1, GET compare/<base>...<head>
├─ chat x-ai/grok-4.5                     delegates both passes in one batch
├─ execute_tool task
│  └─ invoke_agent review-lead            the correctness-reviewer subagent (named after the lead, gap below)
│     └─ chat openai/gpt-5.6-luna
├─ execute_tool task
│  └─ invoke_agent review-lead            the style-reviewer subagent
│     └─ chat openai/gpt-5.6-luna
├─ chat x-ai/grok-4.5                     writes the review
├─ execute_tool post_review               POST issues/1/comments
└─ chat x-ai/grok-4.5                     the verdict line
```

- Every AI span carries `gen_ai.conversation.id` and the `chat` spans carry model, tokens, prompts and replies (the SDK default). Each subagent's spans carry the child conversation Flue opened for its task (gap below).
- `run`: 2 traces, one per run, with different conversation ids.
- `tool-failure`: `execute_tool post_review` has status `internal_error`, and one handled error event ("GitHub POST /repos/jane/storefront/issues/1/comments failed: 401 …") sits in the same trace, on that span.
- In Sentry (project `github-harness-flue` in `sentry-developer-experience`): **Insights → AI Agents** for the runs and their tool errors, and **Explore → Traces** for each run's tree.

## Gaps

| Check | Ledger entry | What happens | Draft |
| --- | --- | --- | --- |
| `agent-name-on-children` | `no-agent-name-on-children` (visible, `missing: gen_ai.agent.name`) | `chat` and `execute_tool` spans carry no `gen_ai.agent.name`. Only a missing name is expected; a child with a wrong name still fails. | [`flue-agent-names.md`](../../../docs/system/drafts/flue-agent-names.md) |
| `conversation-boundary` | `subagent-conversations` (visible, `missing: one conversation id per turn`) | Each subagent's spans carry the child conversation id Flue opens for a task, so one run has three ids and shows as three rows in Explore → Conversations. The provisional answer to PRD decision P2 is that they share the lead's. Only that is expected; two runs sharing an id, or a run without one, still fails. | [`flue-subagent-conversation.md`](../../../docs/system/drafts/flue-subagent-conversation.md) |
| `failed-tool-is-error` | `no-tool-error-type` (visible, `missing: error.type`) | The failed `execute_tool post_review` span has error status but no `error.type`. A tool span without error status still fails. | [`flue-tool-error-type.md`](../../../docs/system/drafts/flue-tool-error-type.md) |
| `errors-carry-conversation` (pending, reported only) | `no-conversation-on-errors` (visible) | The handled error event of the failed `post_review` carries the trace but not the `gen_ai.conversation.id` tag. | [`conversation-id-on-errors-and-logs.md`](../../../docs/system/drafts/conversation-id-on-errors-and-logs.md) |
| none (passes) | `subagents-named-as-lead` (visible) | Both subagents' `invoke_agent` spans are named `invoke_agent review-lead` with `gen_ai.agent.name: review-lead`, so the AI Agents views count their runs and tokens as the lead's. `agents-named` passes because `review-lead` is a declared agent; no contract check catches this. | [Proposed fix](https://github.com/getsentry/sentry-javascript/pull/27453) |

Worked around, in [`sentry-manual.yaml`](sentry-manual.yaml):

- **`flush-before-exit`:** `flue run` ends with `process.exit()` after disposing the instrumentations, and the one from `createFlueInstrumentation()` never flushes. Without the extra instrumentation in `src/instrument.ts` whose `dispose()` awaits `Sentry.flush(5000)`, the `tool-failure` run sent 0 envelopes and every check was inconclusive. Registered before Sentry's, so Flue disposes it after Sentry's has ended its spans ([getsentry/sentry-javascript#27448](https://github.com/getsentry/sentry-javascript/issues/27448)). [Proposed fix](https://github.com/getsentry/sentry-javascript/pull/27449).

**Removed in the migration.** The old `src/sentry.ts` had 470 lines; `src/instrument.ts` has 24, of which 8 code lines are the flush. `createFlueInstrumentation()` in `@sentry/node` 11.24.0 now does what the rest did by hand: agent, model and tool spans without `@flue/opentelemetry` and `enableOpenTelemetrySetup`; no filtered integration list, because the pi-ai integration spans the model calls once; tool arguments and results on the `gen_ai.tool.call.*` keys (the `flue.tool.call.*` rewrite was fixed in [withastro/flue#748](https://github.com/withastro/flue/pull/748)); a failed tool captured as a handled error on its span. Dropped as tuning rather than gaps: `environment`, `traceLifecycle: 'stream'` (the v11 default), `dataCollection` and the `SENTRY_AI_RECORD_*` switches (the cell keeps the SDK's content default), the content redaction and 16 KiB cap, `setUser` from `GITHUB_ACTOR`, and the sample-rate parsing. Not brought back, and not checked by a contract check: Flue's `log.*` events as Sentry Logs, and issues for a failed run (`operation` and `submission_settled` failures) with `flue.*` tags. The app also dropped the hosted Sentry MCP "impact check" (it needs a real Sentry org and has its own row, `mcp`) and the `review.md` demo mode; the review is always a pull request comment, and the title and description come from the API instead of `PR_TITLE`/`PR_BODY`.

## Gotchas

- `pnpm review` sets `NODE_OPTIONS='--import=@sentry/node/import'`. `flue run` loads `@flue/runtime`, and with it `@earendil-works/pi-ai`, before the agent module that calls `Sentry.init`, so without the loader the model calls get no `chat` spans, and the SDK prints "Flue model calls are not being traced".
- Flue's built-in `openrouter` provider always calls `https://openrouter.ai`. [`src/openrouter.ts`](src/openrouter.ts) registers the same catalog under the same id with `MODEL_BASE_URL` and `provider: { data_collection: "deny" }`, keeping only the Chat Completions models (OpenRouter serves its Anthropic models over the Messages API at another base URL). So the subagents use `openai/gpt-5.6-luna`, not the old demo's `anthropic/claude-haiku-4.5`.
- `pnpm-workspace.yaml` pins `@earendil-works/pi-ai` and `pi-agent-core` to 1.9.0 for the whole tree, so the app's provider and Sentry's pi-ai integration see the one copy `@flue/runtime` uses.
- `flue run` keeps conversations in `node_modules/.cache/flue/run.db`. Each run starts a new conversation, so the file only grows.
- The reviewer reads the pull request through the compare endpoint (`/compare/<base>...<head>`), which is the PR's diff and which the GitHub emulator implements with real patches; its `pulls/<n>/files` returns placeholder files.
- The diff reaches each subagent in its system instructions (`gen_ai.system_instructions` on its `chat` span), not in the task message, which stays the lead's one-line instruction.
- Node.js 24 or later.

## Last live run

- **Date:** 2026-12-10, on the cell at commit `bcd6270`
- **SDK:** `@sentry/node` 11.24.0, `@flue/runtime` 2.3.1; models through OpenRouter
- **Result:** `PASS` (2 scenarios). `live-sentry-readback` passed in both: Sentry stored every captured span of each AI trace, every model call with its model, tokens and cost, every (trace, conversation id) pair, and the `tool-failure` error event on its trace. `errors-carry-conversation` (pending, reported only) failed in `tool-failure`, as in emulated runs (see Gaps).
- **Cost:** $0.065 on OpenRouter (`run` $0.037, `tool-failure` $0.027)
- **Where:** GitHub was the checker's emulator, seeded from `emulate.yaml`; no GitHub credentials were set and nothing reached github.com. Sentry project `sentry-developer-experience/github-harness-flue`.
- **Run by:** the cell's author. No one else has run it from this README yet.
- **Command:** `OPENROUTER_API_KEY=... SENTRY_DSN=<github-harness-flue DSN> SENTRY_AUTH_TOKEN=... pnpm --dir tools/checker check examples/background/js-flue --mode live`
- **Traces** (AI traces only, in run order):
  - `run`: [dc4d3e91](https://sentry-developer-experience.sentry.io/explore/traces/trace/dc4d3e91fb3b42ae98d019ddf79cc7f9/) (pull request opened), [11a4063a](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a4063af94d456f9d1f63e6fcc6c4a0/) (after the author's push)
  - `tool-failure`: [34f6ad1a](https://sentry-developer-experience.sentry.io/explore/traces/trace/34f6ad1ab605467591dda502f1ea4e68/)

### Running it live

Run `pnpm --dir tools/checker live examples/background/js-flue`. It fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)). GitHub stays on the checker's emulator, as in emulated runs, so no GitHub credentials are read and nothing is posted to GitHub.

The spend cap is $1; a full run cost $0.065. Record the run here.

## Last install check

- **Date:** 2026-12-10, on the cell at commit `62d53a4`
- **Result:** `PASS`. The `PR Review` workflow checked out the default branch's reviewer, ran on the pull request and succeeded. `github-actions[bot]` posted one review, which found the off-by-one loop and the dropped `response.ok` check; its URL is the one the trace's `post_review` span returned. Sentry stored the run's trace with 3 `invoke_agent review-lead` spans (the lead and its two subagents, see Gaps) and 6 model calls, each with provider `openrouter`, its models and tokens.
- **Cost:** about $0.01 of model calls (Sentry's `gen_ai.cost.total_tokens`), plus under 1 minute of Actions time
- **Where:** the private sandbox `sergical/flue-review-sandbox`, Sentry project `sentry-developer-experience/github-harness-flue`
- **Links:** [pull request #7](https://github.com/sergical/flue-review-sandbox/pull/7) (closed by the script), [workflow run](https://github.com/sergical/flue-review-sandbox/actions/runs/48608944274), [review comment](https://github.com/sergical/flue-review-sandbox/pull/7#issuecomment-7595191580), [trace 22555d5c](https://sentry-developer-experience.sentry.io/explore/traces/trace/22555d5ceef24fa3816d030b291609e6/). The sandbox is private, so the GitHub links open only for its owner.
- **Found and fixed by earlier runs:** the copied `review.yml` never ran the reviewer. Its last step was a plain `run:` line holding `#${{ github.event.pull_request.number }}`, and YAML reads ` #` as the start of a comment, so the job ran `pnpm review --message "Review pull request` and failed with `unexpected EOF` ([failed run](https://github.com/sergical/flue-review-sandbox/actions/runs/48601956721)). The step is now a block scalar that reads `PR_NUMBER`.
- **Command:** `pnpm --dir examples/background/js-flue install-check`

### Install check

`pnpm install-check` ([`scripts/install-check.mts`](scripts/install-check.mts)) proves what [Run it for real](#run-it-for-real) tells a user to copy works on real GitHub Actions, with the real model and the real Sentry project:

1. Takes the copied files from the commit checked out (`git archive HEAD`), so untracked or uncommitted local files are never published; commit a change to them before checking it. It drops the `scenario` and `install-check` scripts from `package.json`, as step 1 of Run it for real tells a user to.
2. Makes the sandbox's default branch hold exactly those files, committing only when they changed.
3. Pushes a branch that adds [`fixtures/first-push/`](fixtures/first-push/) (an off-by-one retry loop and a dropped `response.ok` check) under `src/lib/`, and opens a pull request.
4. Waits for the run of `review.yml` on that branch's head commit (3 minutes to start, 20 to finish) and requires it to succeed.
5. Reads the run's trace back from Sentry, for up to 10 minutes (once, a span was searchable only about 6 minutes after the run). It finds the trace by the head SHA, which is in the reviewer's `GET /repos/<repo>/compare/<base>...<head>` request (an `http.client` span), between the start and end of the run's job (30 seconds of clock slack). The trace must hold an `invoke_agent review-lead` span, model-call spans that each have a provider, request and response models, and input and output tokens, and one `execute_tool post_review` span.
6. Requires exactly one `github-actions[bot]` comment on the pull request, the one whose URL that `post_review` span returned.
7. Closes every open pull request from its branch and deletes the branch if it exists, also when a step failed or the script got SIGINT or SIGTERM. It prints `PASS` only after the cleanup succeeded.

It prints the pull request, run, comment and trace links and the model cost Sentry computed. The sandbox `sergical/flue-review-sandbox` and the Sentry project are fixed in the script, because it overwrites the sandbox's default branch and sends a Sentry token to `sentry.io`. It needs `gh` logged in with push access to the sandbox, whose Actions secrets hold `OPENROUTER_API_KEY` and the `github-harness-flue` `SENTRY_DSN`; and `SENTRY_AUTH_TOKEN`, or a logged-in `sentry` CLI, from which it reads `sentry auth token`. The sandbox is private and has no people in it, so nobody is notified.

```bash
pnpm --dir examples/background/js-flue install-check
```

## Run it for real

For a demo or a workshop: the reviewer on your own repository, on GitHub Actions, as a user installs it. The checker is not involved.

1. Copy into the root of the repository the reviewer should review, on its default branch (the workflow assumes the app sits at the root):
   - from this folder: `src/`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json`, `.gitignore`
   - [`github-workflow/review.yml`](github-workflow/review.yml) to `.github/workflows/review.yml`

   Then delete the two scripts that need this folder's `scripts/` and `fixtures/`: `npm pkg delete scripts.scenario scripts.install-check`.
2. Add two Actions secrets to the repository (Settings → Secrets and variables → Actions):
   - `OPENROUTER_API_KEY`
   - `SENTRY_DSN`: the `github-harness-flue` project's DSN, `sentry dsn list sentry-developer-experience/github-harness-flue --json | jq -r '.data[0].dsn'`, or your own project's DSN

   The workflow passes the job's own `GITHUB_TOKEN` to the reviewer, so no GitHub token is needed.
3. Commit and push the files to the default branch. The workflow runs the reviewer from the base branch of each pull request, so it has to be there first; starting from an empty repository, this is the first commit.
4. Push a change on a second branch of the same repository and open a pull request into the default branch. The `PR Review` workflow runs on `opened` and on each push to the pull request, and `github-actions[bot]` comments the review on it. The run's trace is in Sentry under **Insights → AI Agents** and **Explore → Traces** a minute later.

Pull requests from forks are not reviewed: the job only runs for pull requests from a branch of the same repository. (GitHub also withholds secrets from fork runs by default, but a private repository can turn that on.) The workflow checks out the base branch, not the pull request, because the job holds the model key and a token that can comment: the pull request's code is never installed or run, and the reviewer reads its changes through the GitHub API. So a pull request that changes the reviewer is reviewed by the version on the default branch. This does not guard against someone with write access, who could change the workflow in their pull request.

Without a workflow, a scenario can open and review a pull request from your machine in one command: `pnpm scenario run` (or `tool-failure`) from this folder. No human step per run: the script opens the pull request itself, runs the reviewer, checks the comment, and then closes the pull request and deletes its branches. It needs:

- `OPENROUTER_API_KEY`
- `SENTRY_DSN`: the `github-harness-flue` project's DSN, `sentry dsn list sentry-developer-experience/github-harness-flue --json | jq -r '.data[0].dsn'`
- `GITHUB_REPOSITORY`: a **public** test repository, for example a scratch repository under a test account. It must be public, because the `tool-failure` run reads it with no token. The script only creates and deletes `review-scenario-*` branches; a protected default branch is fine.
- `GITHUB_TOKEN`: a token for that repository with contents and pull requests read and write (a fine-grained token scoped to that one repository). It creates the branches, opens, pushes to and closes the pull requests, and is the token the reviewer comments with in `run`.

```bash
OPENROUTER_API_KEY=... SENTRY_DSN=<github-harness-flue DSN> \
GITHUB_REPOSITORY=<owner>/<public-test-repo> GITHUB_TOKEN=... \
pnpm scenario run
```
