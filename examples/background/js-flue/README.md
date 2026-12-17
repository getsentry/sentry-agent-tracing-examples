# Pull request reviewer on GitHub Actions with Flue

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

When someone opens or updates a pull request, a GitHub Actions job starts a Flue agent. It asks two other agents to review correctness and style in parallel. The lead combines their findings and `github-actions[bot]` posts one comment. The [local check](#driving-it) simulates GitHub and the models with Node.js 24 and pnpm. It posts nothing.

The command exits as soon as the review finishes. See [how to send spans before exit](#how-tracing-works) or [install the reviewer](#run-it-for-real) in your repository. A real review sends the diff to the model and records it in Sentry.

<details>
<summary>Which model reads the diff and how the workflow selects it</summary>

The workflow sets `PR_NUMBER` from the event. Tools only read that pull request. The lead (`review-lead`, `x-ai/grok-4.5`) runs `read_pull_request`, which saves the diff with `usePersistentState`. Each helper loads the diff with `useInstruction` when Flue starts it. Both `correctness-reviewer` and `style-reviewer` use `openai/gpt-5.6-luna` through OpenRouter. Each run starts a new conversation.

The example uses [Flue](https://flueframework.com) 2.3.1 and `@sentry/node` 11.24.0.

</details>

### Where the code is

| File | What it does |
| --- | --- |
| [`src/agents/review.ts`](src/agents/review.ts) | The lead agent, its two subagents and the `read_pull_request` and `post_review` tools |
| [`src/github.ts`](src/github.ts) | The GitHub API calls: read the pull request diff and post a comment |
| [`src/openrouter.ts`](src/openrouter.ts) | The OpenRouter model provider, with a configurable base URL |
| [`src/instrument.ts`](src/instrument.ts) | All of the Sentry setup |
| [`package.json`](package.json) | The `review` script that starts the reviewer with the Sentry loader |
| [`github-workflow/review.yml`](github-workflow/review.yml) | The GitHub Actions workflow to copy into your repository |

These files exist only to check the example, and you can skip them when you adapt it: [`scripts/scenario.mts`](scripts/scenario.mts), [`scripts/install-check.mts`](scripts/install-check.mts), [`fixtures/`](fixtures/), [`emulate.yaml`](emulate.yaml) and [`example.yaml`](example.yaml).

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
4. Start the command with `NODE_OPTIONS='--import=@sentry/node/import'`, as the `review` script in [`package.json`](package.json) does. Without it, model calls get no `chat` spans. See [Setup notes](#setup-notes) for why.
5. Register the [shutdown hook](src/instrument.ts) before the Sentry integration. Its `dispose()` calls `await Sentry.flush(5000)`, giving buffered spans up to five seconds to leave the process.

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
- **[`github-workflow/review.yml`](github-workflow/review.yml)**, the workflow that starts the command on `pull_request` events of type `opened` and `synchronize`. No scenario drives the workflow itself. The scenarios run the same command with the same environment, `GITHUB_API_URL`, `GITHUB_REPOSITORY` and `GITHUB_TOKEN`. The [install check](scripts/install-check.mts) runs the workflow on real GitHub Actions.

## Driving it

Run from the repository root with Node.js 24 or later and pnpm. Both scenarios use a local GitHub server, scripted models and Sentry Local. They need no credentials and post nothing to GitHub.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/background/js-flue install --frozen-lockfile
CI=true pnpm --dir tools/checker check background/js-flue
```

Look for `PASS (2 scenarios)`. The [GitHub fixture](emulate.yaml) supplies a pull request and test accounts. The first review finds a bug. The second review reads the fix on the same branch. The scenario ignores your GitHub repository and token.

For a result you did not expect, start with [doctor](../../../tools/checker/README.md#reading-a-run).

### What the trace holds

Each run writes `runs/examples/background/js-flue/<scenario>/capture.ndjson`. One run's trace looks like this:

```text
invoke_agent review-lead                  root span of the run's trace
├─ chat x-ai/grok-4.5                     asks for the pull request
├─ execute_tool read_pull_request         GET pulls/1, GET compare/<base>...<head>
├─ chat x-ai/grok-4.5                     delegates both passes in one batch
├─ execute_tool task
│  └─ invoke_agent                        runs the correctness review
│     └─ chat openai/gpt-5.6-luna
├─ execute_tool task
│  └─ invoke_agent                        runs the style review
│     └─ chat openai/gpt-5.6-luna
├─ chat x-ai/grok-4.5                     writes the review
├─ execute_tool post_review               POST issues/1/comments
└─ chat x-ai/grok-4.5                     the verdict line
```

- Every AI span carries `gen_ai.conversation.id`. Each subagent's spans carry the child conversation Flue opened for its task.
- `run` produces 2 traces, one per run, with different conversation ids.
- `tool-failure` produces one trace. Its `execute_tool post_review` span has status `internal_error`. One handled error event, "GitHub POST /repos/jane/storefront/issues/1/comments failed: 401 …", sits in the same trace, on that span.
- In Sentry, open **Insights** > **AI Agents** for the runs and their tool errors, and **Explore** > **Traces** for each run's tree.

## Setup notes

- `pnpm review` sets `NODE_OPTIONS='--import=@sentry/node/import'`. `flue run` loads `@flue/runtime`, and with it `@earendil-works/pi-ai`, before the agent module that calls `Sentry.init`. Without the loader, the model calls get no `chat` spans, and the SDK prints "Flue model calls are not being traced".
- Flue's built-in `openrouter` provider always calls `https://openrouter.ai`. [`src/openrouter.ts`](src/openrouter.ts) registers the same catalog under the same id with `MODEL_BASE_URL` and `provider: { data_collection: "deny" }`. It keeps only the Chat Completions models, because OpenRouter serves its Anthropic models over the Messages API at another base URL. So the subagents use `openai/gpt-5.6-luna`, not the old demo's `anthropic/claude-haiku-4.5`.
- [`pnpm-workspace.yaml`](pnpm-workspace.yaml) pins `@earendil-works/pi-ai` and `pi-agent-core` to 1.9.0 for the whole tree. The app's provider and Sentry's pi-ai integration then see the one copy `@flue/runtime` uses.
- `flue run` keeps conversations in `node_modules/.cache/flue/run.db`. Each run starts a new conversation, so the file only grows.
- The reviewer reads the pull request through the compare endpoint, `/compare/<base>...<head>`, which returns the pull request's diff. The GitHub emulator implements it with real patches. Its `pulls/<n>/files` returns placeholder files.
- The diff reaches each subagent in its system instructions, `gen_ai.system_instructions` on its `chat` span, not in the task message. The task message stays the lead's one-line instruction.
- Node.js 24 or later is required.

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
   - `SENTRY_DSN`, your own Sentry project's DSN.

   The workflow passes the job's own `GITHUB_TOKEN` to the reviewer, so you do not need a GitHub token.
3. Commit and push the files to the default branch. The workflow runs the reviewer from the base branch of each pull request, so the files must be there first. In an empty repository, this is the first commit.
4. Push a change on a second branch of the same repository and open a pull request into the default branch. The `PR Review` workflow runs on `opened` and on each push to the pull request, and `github-actions[bot]` posts the review as a comment. The run's trace appears in Sentry under **Insights** > **AI Agents** and **Explore** > **Traces** about a minute later.

**Security.** Pull requests from forks are not reviewed, because the job runs only for pull requests from a branch of the same repository. GitHub also withholds secrets from fork runs by default, but a private repository can turn that on. The workflow checks out the base branch, not the pull request, because the job holds the model key and a token that can comment. The pull request's code is never installed or run, and the reviewer reads its changes through the GitHub API. So a pull request that changes the reviewer is reviewed by the version on the default branch. This does not guard against someone with write access, who could change the workflow in their pull request.

### Run a scenario against a real repository

Without a workflow, a scenario can open and review a pull request from your machine in one command. The script opens the pull request itself, runs the reviewer, checks the comment, and then closes the pull request and deletes its branches. It needs these variables:

- `OPENROUTER_API_KEY`.
- `SENTRY_DSN`, your Sentry project's DSN.
- `GITHUB_REPOSITORY`, a **public** test repository, for example a scratch repository under a test account. It must be public, because the `tool-failure` run reads it with no token. The script only creates and deletes `review-scenario-*` branches, so a protected default branch is fine.
- `GITHUB_TOKEN`, a token for that repository with read and write access to contents and pull requests, such as a fine-grained token scoped to that one repository. It creates the branches, opens, pushes to and closes the pull requests, and is the token the reviewer comments with in `run`.

Set those variables in your shell and run this from the example folder. Replace `run` with `tool-failure` for the other scenario.

```bash
pnpm scenario run
```
