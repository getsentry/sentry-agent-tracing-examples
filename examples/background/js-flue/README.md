# Pull request reviewer on GitHub Actions with Flue

This is the `background/js-flue` example. It replaces [`github-harness-flue/`](../../../github-harness-flue/), which now only points here.

## What it is

Someone opens a pull request, or pushes to one. A GitHub Actions job runs this reviewer once with `flue run`, and `github-actions[bot]` posts one review comment on the pull request. Nobody waits on the job. In Sentry, each run is one trace. The lead agent reads the pull request, hands a correctness pass and a style pass to two subagents in parallel, and posts the combined review.

The reviewer is built with [Flue](https://flueframework.com) 2.3.1 and traced with `@sentry/node` 11.24.0. The lead agent `review-lead` runs on `x-ai/grok-4.5`. The subagents `correctness-reviewer` and `style-reviewer` run on `openai/gpt-5.6-luna`. Every model call goes through OpenRouter.

The run reviews only the pull request in `PR_NUMBER`, which the workflow sets from the event. Its tools take no pull request number from the model. Application code, not the model, hands each subagent the diff. `read_pull_request` saves it with `usePersistentState`, and each subagent's agent function, which Flue renders at delegation time, adds it to the subagent's instructions with `useInstruction`. Each run is one Flue conversation with a fresh id.

The tracing lesson is about a short command that exits as soon as it finishes. `flue run` calls `process.exit()` at the end, so spans still in memory are lost unless something sends them first. This example shows the one hook that does that, and what a delegated subagent looks like in a trace.

Pick a path:

- **Try it with no accounts.** Go to [Driving it](#driving-it). You need Node.js 24 or later, pnpm and a clone of this repository. No credentials or Docker are needed.
- **Install it on your own repository.** Go to [Run it for real](#run-it-for-real). You need a GitHub repository with Actions, an OpenRouter API key and a Sentry project DSN.
- **Copy only the Sentry setup.** Read [How tracing works](#how-tracing-works).

### Where the code is

| File | What it does |
| --- | --- |
| [`src/agents/review.ts`](src/agents/review.ts) | The lead agent, its two subagents and the `read_pull_request` and `post_review` tools |
| [`src/github.ts`](src/github.ts) | The GitHub API calls: read the pull request diff and post a comment |
| [`src/openrouter.ts`](src/openrouter.ts) | The OpenRouter model provider, with a configurable base URL |
| [`src/instrument.ts`](src/instrument.ts) | All of the Sentry setup |
| [`package.json`](package.json) | The `review` script that starts the reviewer with the Sentry loader |
| [`github-workflow/review.yml`](github-workflow/review.yml) | The GitHub Actions workflow to copy into your repository |

These files exist only to check the example, and you can skip them when you adapt it: [`scripts/scenario.mts`](scripts/scenario.mts), [`scripts/install-check.mts`](scripts/install-check.mts), [`fixtures/`](fixtures/), [`emulate.yaml`](emulate.yaml), [`example.yaml`](example.yaml) and [`sentry-manual.yaml`](sentry-manual.yaml).

### How tracing works

After you register it, Sentry's Flue integration records these spans with no further code:

- an `invoke_agent` span for the lead agent and for each subagent
- a `chat` span for each model call, with model, tokens, prompts and replies
- an `execute_tool` span for each tool call, with its arguments and result
- a handled error event on a tool span when the tool throws

To get the same result in your own Flue app, make these changes:

1. Add `@sentry/node` to your dependencies.
2. Call `Sentry.init` and then `instrument(Sentry.createFlueInstrumentation())`, as [`src/instrument.ts`](src/instrument.ts) does.
3. Import that file at the top of the agent module, as [`src/agents/review.ts`](src/agents/review.ts) does. `flue run` loads only the agent module and what it imports.
4. Start the command with `NODE_OPTIONS='--import=@sentry/node/import'`, as the `review` script in [`package.json`](package.json) does. Without it, model calls get no `chat` spans. See [Gotchas](#gotchas) for why.
5. Register an extra instrumentation whose `dispose()` awaits `Sentry.flush(5000)`, before Sentry's own. It is the block marked `sentry-manual: flush-before-exit` in [`src/instrument.ts`](src/instrument.ts). It waits up to five seconds for buffered spans to send before the command exits. Without it, a short run sends nothing. The ledger entry `flush-before-exit` in [`sentry-manual.yaml`](sentry-manual.yaml) records why.

**Prompts and replies are recorded.** The example keeps the SDK's default for content and sets no content option. So the pull request's title, description and diff, and the review text, are stored in your Sentry project. Each subagent receives the diff in its system instructions, so the diff also appears in `gen_ai.system_instructions` on its `chat` span. Model requests to OpenRouter set `data_collection: "deny"`.

## Scenarios

Each scenario opens a pull request between two temporary branches cut from the default branch, the way its author would. The base branch holds [`fixtures/base/`](fixtures/base/). The head branch holds [`fixtures/first-push/`](fixtures/first-push/), a retry helper with an off-by-one loop and a dropped `response.ok` check. The scenario then runs the reviewer exactly as [`github-workflow/review.yml`](github-workflow/review.yml) does, with `PR_NUMBER=<n> pnpm review --message "Review pull request #<n> and post your review."`.

Run any scenario alone from the repository root after the [install step](#driving-it):

| Scenario | What it plays | Command |
| --- | --- | --- |
| `run` | Two runs one after the other, as the workflow's `opened` and `synchronize` events start them. Run 1 reviews the pull request as opened. The author then pushes [`fixtures/second-push/`](fixtures/second-push/), which fixes the findings, and run 2 reviews it again. | `CI=true pnpm --dir tools/checker check background/js-flue --scenario run` |
| `tool-failure` | One run with no GitHub token on a public repository, as when the workflow's `GITHUB_TOKEN` line is missing. Reading works, the subagents review, and `post_review` fails with GitHub's `401 Requires authentication`. | `CI=true pnpm --dir tools/checker check background/js-flue --scenario tool-failure` |

The checker runs `pnpm scenario run` and `pnpm scenario tool-failure` from this folder. You can run those yourself against a real repository, as [Run it for real](#run-it-for-real) shows.

<details>
<summary>What each scenario checks before it passes</summary>

The scenario points `GITHUB_API_URL` at a recording pass-through to GitHub, so it can check each call the reviewer made and GitHub's answer. At the end it closes the pull request and deletes both branches, also after a setup that failed halfway. It attempts every cleanup step and fails the run if any of them failed. Nothing is written to the default branch.

`run` fails unless all of these hold:

- Each run read the diff of the push it was started for. Run 1 holds the off-by-one loop. Run 2 holds the fix and not the loop.
- Each run added exactly one comment.
- Each run's trace has a `read_pull_request` result holding every file patch GitHub returned for that run's read.
- Each run's trace has an `execute_tool` span for `post_review`.
- Each run's trace has two delegated agent spans, each with a model call whose input, system instructions and messages, holds every one of those patches.

`tool-failure` fails unless GitHub answered the reviewer's `POST /repos/<repo>/issues/<n>/comments` with 401, no comment was posted, and the capture holds an `execute_tool` span for `post_review` with error status. The script finds that span by `gen_ai.operation.name` and `gen_ai.tool.name`. A real model reaches the same failure, because posting is the last step of every review.

The capture checks read the file the checker writes as items arrive, `CHECKER_CAPTURE_FILE`, after the reviewer process has exited. So they also prove the spans were delivered before the exit. When you run a scenario by hand without the checker, the capture checks are skipped with a warning.

</details>

## Entry points

- **`flue run src/agents/review.ts`**, started by `pnpm review --message ...`. This is the command a GitHub Actions job runs. Both scenarios drive it.
- **[`github-workflow/review.yml`](github-workflow/review.yml)**, the workflow that starts the command on `pull_request` events of type `opened` and `synchronize`. No scenario drives the workflow itself. The scenarios run the same command with the same environment, `GITHUB_API_URL`, `GITHUB_REPOSITORY` and `GITHUB_TOKEN`. The [install check](#install-check) runs the workflow on real GitHub Actions.

## Driving it

This path runs both scenarios offline. A local emulator stands in for GitHub and the models, and a local receiver stands in for Sentry. You need Node.js 24 or later and pnpm. No credentials are needed.

1. Clone the repository and change into it.

   ```bash
   git clone https://github.com/getsentry/sentry-agent-tracing-examples.git
   cd sentry-agent-tracing-examples
   ```

2. Install the checker and the example.

   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/background/js-flue install
   ```

3. Run both scenarios through the checker. Set `CI=true`, as GitHub Actions does.

   ```bash
   CI=true pnpm --dir tools/checker check background/js-flue
   ```

The checker seeds `@emulators/github` from the `github:` block of [`emulate.yaml`](emulate.yaml). The seed has users `jane` and `github-actions`, their tokens and the public repository `jane/storefront`. The checker resets the emulator to that seed before each scenario, so the scenario's pull request is always `#1`. Like GitHub, the emulator moves an open pull request's head to its branch's new tip after a push, so the second run reads the fix. The scripted lead replies delegate with one-line task instructions, as a real lead does. The checker sets `GITHUB_API_URL` and `MODEL_BASE_URL`. Against the emulator, the script always uses the seeded repository and tokens, and ignores an exported `GITHUB_REPOSITORY` or `GITHUB_TOKEN`.

For a result you did not expect, start with [doctor](../../../tools/checker/README.md#reading-a-run).

### What the trace holds

Each run writes `runs/examples/background/js-flue/<scenario>/capture.ndjson`. One run's trace looks like this:

```text
invoke_agent review-lead                  root span of the run's trace
├─ chat x-ai/grok-4.5                     asks for the pull request
├─ execute_tool read_pull_request         GET pulls/1, GET compare/<base>...<head>
├─ chat x-ai/grok-4.5                     delegates both passes in one batch
├─ execute_tool task
│  └─ invoke_agent review-lead            the correctness-reviewer subagent (named after the lead, see Gaps)
│     └─ chat openai/gpt-5.6-luna
├─ execute_tool task
│  └─ invoke_agent review-lead            the style-reviewer subagent
│     └─ chat openai/gpt-5.6-luna
├─ chat x-ai/grok-4.5                     writes the review
├─ execute_tool post_review               POST issues/1/comments
└─ chat x-ai/grok-4.5                     the verdict line
```

- Every AI span carries `gen_ai.conversation.id`. Each subagent's spans carry the child conversation Flue opened for its task. See [Gaps](#gaps).
- `run` produces 2 traces, one per run, with different conversation ids.
- `tool-failure` produces one trace. Its `execute_tool post_review` span has status `internal_error`. One handled error event, "GitHub POST /repos/jane/storefront/issues/1/comments failed: 401 …", sits in the same trace, on that span.
- In Sentry, open **Insights** > **AI Agents** for the runs and their tool errors, and **Explore** > **Traces** for each run's tree. The maintainers' project is `github-harness-flue` in the `sentry-developer-experience` organization.

## Gaps

These are the expected failures. Each one has a ledger entry in [`sentry-manual.yaml`](sentry-manual.yaml) and is listed under `expected-failures` in [`example.yaml`](example.yaml), except the pending check, which is reported and never fails.

| Check | Ledger entry | What happens | Draft or fix |
| --- | --- | --- | --- |
| `agents-named` | `subagents-named-as-lead` (visible, `missing: distinct participants`) | Both subagents' `invoke_agent` spans are named `invoke_agent review-lead`, with `gen_ai.agent.name: review-lead`. The AI Agents views count their runs and tokens as the lead's. | [Proposed fix](https://github.com/getsentry/sentry-javascript/pull/27453) |
| `agent-name-on-children` | `no-agent-name-on-children` (visible, `missing: gen_ai.agent.name`) | `chat` and `execute_tool` spans carry no `gen_ai.agent.name`. Only a missing name is expected. A child with a wrong name still fails. | [`flue-agent-names.md`](../../../docs/system/drafts/flue-agent-names.md) |
| `conversation-boundary` | `subagent-conversations` (visible, `missing: one conversation id per turn`) | Each subagent's spans carry the child conversation id Flue opens for a task. So one run has three ids and shows as three rows in **Explore** > **Conversations**. The provisional answer to PRD decision P2 is that subagents share the lead's id. Only that is expected. Two runs that share an id, or a run without one, still fail. | [`flue-subagent-conversation.md`](../../../docs/system/drafts/flue-subagent-conversation.md) |
| `failed-tool-is-error` | `no-tool-error-type` (visible, `missing: error.type`) | The failed `execute_tool post_review` span has error status but no `error.type`. A tool span without error status still fails. | [`flue-tool-error-type.md`](../../../docs/system/drafts/flue-tool-error-type.md) |
| `errors-carry-conversation` (pending, reported only) | `no-conversation-on-errors` (visible) | The handled error event of the failed `post_review` carries the trace but not the `gen_ai.conversation.id` tag. | [`conversation-id-on-errors-and-logs.md`](../../../docs/system/drafts/conversation-id-on-errors-and-logs.md) |

One workaround is in the code, also recorded in [`sentry-manual.yaml`](sentry-manual.yaml).

- **`flush-before-exit`.** `flue run` ends with `process.exit()` after it disposes the instrumentations, and the one from `createFlueInstrumentation()` never flushes. Without the extra instrumentation in `src/instrument.ts` whose `dispose()` awaits `Sentry.flush(5000)`, the `tool-failure` run sent 0 envelopes and every check was inconclusive. It is registered before Sentry's, so Flue disposes it after Sentry's has ended its spans. Tracked in [getsentry/sentry-javascript#27448](https://github.com/getsentry/sentry-javascript/issues/27448), with a [proposed fix](https://github.com/getsentry/sentry-javascript/pull/27449).

<details>
<summary>What the migration from <code>github-harness-flue</code> removed</summary>

The old `src/sentry.ts` had 470 lines. `src/instrument.ts` has 24, of which 8 code lines are the flush. `createFlueInstrumentation()` in `@sentry/node` 11.24.0 now does what the rest did by hand:

- agent, model and tool spans without `@flue/opentelemetry` and `enableOpenTelemetrySetup`
- no filtered integration list, because the pi-ai integration records each model call once
- tool arguments and results on the `gen_ai.tool.call.*` keys. The `flue.tool.call.*` rewrite was fixed in [withastro/flue#748](https://github.com/withastro/flue/pull/748).
- a failed tool captured as a handled error on its span

These were dropped as tuning rather than gaps: `environment`, `traceLifecycle: 'stream'` (the v11 default), `dataCollection` and the `SENTRY_AI_RECORD_*` switches, the content redaction and 16 KiB cap, `setUser` from `GITHUB_ACTOR`, and the sample-rate parsing. The example keeps the SDK's content default.

These were not brought back, and no contract check covers them: Flue's `log.*` events as Sentry Logs, and issues for a failed run (`operation` and `submission_settled` failures) with `flue.*` tags.

The app also dropped the hosted Sentry MCP "impact check", which needs a real Sentry org and has its own row, `mcp`. It dropped the `review.md` demo mode, so the review is always a pull request comment. The title and description now come from the API instead of `PR_TITLE` and `PR_BODY`.

</details>

## Gotchas

- `pnpm review` sets `NODE_OPTIONS='--import=@sentry/node/import'`. `flue run` loads `@flue/runtime`, and with it `@earendil-works/pi-ai`, before the agent module that calls `Sentry.init`. Without the loader, the model calls get no `chat` spans, and the SDK prints "Flue model calls are not being traced".
- Flue's built-in `openrouter` provider always calls `https://openrouter.ai`. [`src/openrouter.ts`](src/openrouter.ts) registers the same catalog under the same id with `MODEL_BASE_URL` and `provider: { data_collection: "deny" }`. It keeps only the Chat Completions models, because OpenRouter serves its Anthropic models over the Messages API at another base URL. So the subagents use `openai/gpt-5.6-luna`, not the old demo's `anthropic/claude-haiku-4.5`.
- [`pnpm-workspace.yaml`](pnpm-workspace.yaml) pins `@earendil-works/pi-ai` and `pi-agent-core` to 1.9.0 for the whole tree. The app's provider and Sentry's pi-ai integration then see the one copy `@flue/runtime` uses.
- `flue run` keeps conversations in `node_modules/.cache/flue/run.db`. Each run starts a new conversation, so the file only grows.
- The reviewer reads the pull request through the compare endpoint, `/compare/<base>...<head>`, which returns the pull request's diff. The GitHub emulator implements it with real patches. Its `pulls/<n>/files` returns placeholder files.
- The diff reaches each subagent in its system instructions, `gen_ai.system_instructions` on its `chat` span, not in the task message. The task message stays the lead's one-line instruction.
- Node.js 24 or later is required.

## Last live run

Live runs are paid and run by maintainers. They send real model calls to OpenRouter and real telemetry to Sentry, while GitHub stays on the checker's emulator. You do not need one to use or adapt the example.

| Field | Value |
| --- | --- |
| Date | 2026-12-10, on the example at commit `bcd6270` |
| SDK | `@sentry/node` 11.24.0, `@flue/runtime` 2.3.1, models through OpenRouter |
| Result | `PASS` (2 scenarios). `live-sentry-readback` passed in both. Sentry stored every captured span of each AI trace, every model call with its model, tokens and cost, every pair of trace and conversation id, and the `tool-failure` error event on its trace. `errors-carry-conversation` (pending, reported only) failed in `tool-failure`, as in emulated runs. See [Gaps](#gaps). |
| Cost | $0.065 on OpenRouter (`run` $0.037, `tool-failure` $0.027) |
| Where | GitHub was the checker's emulator, seeded from `emulate.yaml`. No GitHub credentials were set and nothing reached github.com. Sentry project `sentry-developer-experience/github-harness-flue`. |
| Run by | The example's author. No one else has run it from this README yet. |
| Command | `OPENROUTER_API_KEY=... SENTRY_DSN=<github-harness-flue DSN> SENTRY_AUTH_TOKEN=... pnpm --dir tools/checker check examples/background/js-flue --mode live` |

Traces, AI traces only, in run order:

- `run`: [dc4d3e91](https://sentry-developer-experience.sentry.io/explore/traces/trace/dc4d3e91fb3b42ae98d019ddf79cc7f9/) (pull request opened), [11a4063a](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a4063af94d456f9d1f63e6fcc6c4a0/) (after the author's push)
- `tool-failure`: [34f6ad1a](https://sentry-developer-experience.sentry.io/explore/traces/trace/34f6ad1ab605467591dda502f1ea4e68/)

### Running it live

Maintainers run `pnpm --dir tools/checker live background/js-flue` from the repository root. It fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)). GitHub stays on the checker's emulator, as in emulated runs, so no GitHub credentials are read and nothing is posted to GitHub.

The spend cap is $1. A full run cost $0.065. Record each run in this section.

## Last install check

The install check is maintainer-only. It proves that the files [Run it for real](#run-it-for-real) tells you to copy work on real GitHub Actions, with the real model and the real Sentry project.

| Field | Value |
| --- | --- |
| Date | 2026-12-10, on the example at commit `62d53a4` |
| Result | `PASS`. The `PR Review` workflow checked out the default branch's reviewer, ran on the pull request and succeeded. `github-actions[bot]` posted one review, which found the off-by-one loop and the dropped `response.ok` check. Its URL is the one the trace's `post_review` span returned. Sentry stored the run's trace with 3 `invoke_agent review-lead` spans, the lead and its two subagents (see [Gaps](#gaps)), and 6 model calls, each with provider `openrouter`, its models and tokens. |
| Cost | About $0.01 of model calls (Sentry's `gen_ai.cost.total_tokens`), plus under 1 minute of Actions time |
| Where | The private sandbox `sergical/flue-review-sandbox`, Sentry project `sentry-developer-experience/github-harness-flue` |
| Links | [Pull request #7](https://github.com/sergical/flue-review-sandbox/pull/7) (closed by the script), [workflow run](https://github.com/sergical/flue-review-sandbox/actions/runs/48608944274), [review comment](https://github.com/sergical/flue-review-sandbox/pull/7#issuecomment-7595191580), [trace 22555d5c](https://sentry-developer-experience.sentry.io/explore/traces/trace/22555d5ceef24fa3816d030b291609e6/). The sandbox is private, so the GitHub links open only for its owner. |
| Command | `pnpm --dir examples/background/js-flue install-check` |

**Found and fixed by earlier runs.** The copied `review.yml` never ran the reviewer. Its last step was a plain `run:` line holding `#${{ github.event.pull_request.number }}`, and YAML reads ` #` as the start of a comment. So the job ran `pnpm review --message "Review pull request` and failed with `unexpected EOF` ([failed run](https://github.com/sergical/flue-review-sandbox/actions/runs/48601956721)). The step is now a block scalar that reads `PR_NUMBER`.

### Install check

<details>
<summary>What <code>pnpm install-check</code> does and what it needs</summary>

[`scripts/install-check.mts`](scripts/install-check.mts) runs these steps:

1. It takes the copied files from the commit checked out, with `git archive HEAD`, so untracked or uncommitted local files are never published. Commit a change to them before you check it. It drops the `scenario` and `install-check` scripts from `package.json`, as step 1 of [Run it for real](#run-it-for-real) tells a user to.
2. It makes the sandbox's default branch hold exactly those files, and commits only when they changed.
3. It pushes a branch that adds [`fixtures/first-push/`](fixtures/first-push/), an off-by-one retry loop and a dropped `response.ok` check, under `src/lib/`, and opens a pull request.
4. It waits for the run of `review.yml` on that branch's head commit, 3 minutes to start and 20 to finish, and requires it to succeed.
5. It reads the run's trace back from Sentry for up to 10 minutes. Once, a span was searchable only about 6 minutes after the run. It finds the trace by the head SHA, which is in the reviewer's `GET /repos/<repo>/compare/<base>...<head>` request, an `http.client` span, between the start and end of the run's job, with 30 seconds of clock slack. The trace must hold an `invoke_agent review-lead` span, model-call spans that each have a provider, request and response models, and input and output tokens, and one `execute_tool post_review` span.
6. It requires exactly one `github-actions[bot]` comment on the pull request, the one whose URL that `post_review` span returned.
7. It closes every open pull request from its branch and deletes the branch if it exists, also when a step failed or the script got SIGINT or SIGTERM. It prints `PASS` only after the cleanup succeeded.

It prints the pull request, run, comment and trace links and the model cost Sentry computed.

The sandbox `sergical/flue-review-sandbox` and the Sentry project are fixed in the script, because it overwrites the sandbox's default branch and sends a Sentry token to `sentry.io`. The script needs these:

- `gh` logged in with push access to the sandbox, whose Actions secrets hold `OPENROUTER_API_KEY` and the `github-harness-flue` `SENTRY_DSN`
- `SENTRY_AUTH_TOKEN`, or a logged-in `sentry` CLI, from which it reads `sentry auth token`

The sandbox is private and has no people in it, so nobody is notified.

```bash
pnpm --dir examples/background/js-flue install-check
```

</details>

## Run it for real

These steps install the reviewer on your own repository, on GitHub Actions, as a user would for a demo or a workshop. The checker is not involved.

1. Copy these files into the root of the repository the reviewer should review, on its default branch. The workflow assumes the app sits at the root.
   - From this folder: `src/`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json` and `.gitignore`.
   - [`github-workflow/review.yml`](github-workflow/review.yml), to `.github/workflows/review.yml`.

   Then delete the two scripts that need this folder's `scripts/` and `fixtures/`.

   ```bash
   npm pkg delete scripts.scenario scripts.install-check
   ```

2. Add two Actions secrets to the repository, under **Settings** > **Secrets and variables** > **Actions**.
   - `OPENROUTER_API_KEY`.
   - `SENTRY_DSN`, your own Sentry project's DSN. Maintainers use the `github-harness-flue` project's DSN, from `sentry dsn list sentry-developer-experience/github-harness-flue --json | jq -r '.data[0].dsn'`.

   The workflow passes the job's own `GITHUB_TOKEN` to the reviewer, so you do not need a GitHub token.
3. Commit and push the files to the default branch. The workflow runs the reviewer from the base branch of each pull request, so the files must be there first. In an empty repository, this is the first commit.
4. Push a change on a second branch of the same repository and open a pull request into the default branch. The `PR Review` workflow runs on `opened` and on each push to the pull request, and `github-actions[bot]` posts the review as a comment. The run's trace appears in Sentry under **Insights** > **AI Agents** and **Explore** > **Traces** about a minute later.

**Security.** Pull requests from forks are not reviewed, because the job runs only for pull requests from a branch of the same repository. GitHub also withholds secrets from fork runs by default, but a private repository can turn that on. The workflow checks out the base branch, not the pull request, because the job holds the model key and a token that can comment. The pull request's code is never installed or run, and the reviewer reads its changes through the GitHub API. So a pull request that changes the reviewer is reviewed by the version on the default branch. This does not guard against someone with write access, who could change the workflow in their pull request.

### Run a scenario against a real repository

Without a workflow, a scenario can open and review a pull request from your machine in one command. The script opens the pull request itself, runs the reviewer, checks the comment, and then closes the pull request and deletes its branches. It needs these variables:

- `OPENROUTER_API_KEY`.
- `SENTRY_DSN`, your Sentry project's DSN. Maintainers use the `github-harness-flue` DSN, from `sentry dsn list sentry-developer-experience/github-harness-flue --json | jq -r '.data[0].dsn'`.
- `GITHUB_REPOSITORY`, a **public** test repository, for example a scratch repository under a test account. It must be public, because the `tool-failure` run reads it with no token. The script only creates and deletes `review-scenario-*` branches, so a protected default branch is fine.
- `GITHUB_TOKEN`, a token for that repository with read and write access to contents and pull requests, such as a fine-grained token scoped to that one repository. It creates the branches, opens, pushes to and closes the pull requests, and is the token the reviewer comments with in `run`.

Run it from this folder. Replace `run` with `tool-failure` for the other scenario.

```bash
OPENROUTER_API_KEY=... SENTRY_DSN=<your DSN> \
GITHUB_REPOSITORY=<owner>/<public-test-repo> GITHUB_TOKEN=... \
pnpm scenario run
```
