# Software factory: plan

**Status:** agreed 2026-12-06. Steps 1 and 2 merged; step 2's prototype
results are in section 21. Step 3 is split into several PRs; the split and
step 3a's results are in section 22. Each step is its own PR and stops for
review.

## 1. What it is, and why

A program that runs in your Cloudflare account and keeps your Sentry projects
healthy. Sentry issues come in; agents gather the telemetry around each one,
find the cause, and write a test and a fix; the factory opens a draft PR for
you to merge. If the problem comes back, Sentry tells the factory and the
ticket reopens.

The reference deployment has two loops. Both stop for human review before merge.

```text
Loop 1: your apps
  skill-studio-api ──telemetry──▶ Sentry ──issues──▶ factory ──draft PR──▶ skill-studio repo

Loop 2: the factory itself
  factory ──its own telemetry──▶ Sentry ──issues──▶ factory ──draft PR──▶ factory repo
```

Loop 2 investigates the factory itself. Three distinct application tickets
stopping in one hour trigger a review. An operator can also flag a single
agent run, even if the app fix succeeded. The factory can report findings
or propose a tested change anywhere in the factory directory, including the
runtime and deployment code. You decide what to merge and deploy.

It exists for four reasons:

1. **Real work.** It fixes real issues in your own projects. The first is
   `skill-studio-api`, starting with `SKILL-STUDIO-API-2`
   ("TypeError: limiter.limit is not a function").
2. **It shows how Sentry helps.** Telemetry is the agents' evidence, issues are
   their work, and every agent run is traced back to Sentry. One ticket is one
   Sentry Conversation, whose id is the issue's short ID.
3. **It improves itself** from its own traces, logs and metrics (loop 2).
4. **It is an example and an eval fixture.** It is the `coding-factory` cell of
   this repo's examples system. A copy without the tracing SDK is the starting
   point for an instrumentation task in [sentry-for-ai-evals](https://github.com/getsentry/sentry-for-ai-evals).

## 2. Words used here

| Word | Meaning |
| --- | --- |
| **ticket** | One issue the factory works on. It lives as long as the issue does. |
| **ticket key** | The ticket's id: the issue short ID, such as `SKILL-STUDIO-API-2`. Other sources prefix theirs, such as `linear:ENG-12`. |
| **attempt** | One go at a ticket. A regression or a reassignment after the ticket ended starts a new attempt; a retry does not. |
| **monitor** | Sentry's rule for when something becomes an issue: a threshold on errors, spans, logs, releases or application metrics, or a cron or uptime check. |
| **hand-off alert** | The one Sentry alert per project that the factory creates, which sends issues from the monitors you chose to the factory's webhook. |
| **state machine** | A list of states, the events each state accepts, and what happens on each. Written as one table here, and as that same table in code. |
| **command** | A side effect a state machine asks for, such as "open the PR". Each has an id and is safe to run twice (6.7). |
| **capacity** | The one place that grants review slots and daily spend to tickets (6.6). |
| **budget** | The most one attempt may spend on models and sandboxes before it stops and asks you. |
| **review slot** | One PR waiting for your review. The number of slots caps how much the factory puts on your plate. |
| **factory repo** | Your GitHub repo made from this template. It holds `factory.config.ts` and your agents. |
| **target repo** | A repo the factory fixes, such as `sergical/skill-studio`. |
| **stage** | One deployed copy of the factory (Alchemy's word). `prod` is yours; `pr-12` is a preview copy for PR 12 of the factory repo. |
| **rehearsal** | How a preview stage runs a ticket: real reads, real agents, a real draft PR on its own branch, but no writes to Sentry. |
| **fixture app** | A small book-list API with five planted bugs, with its own repo ([getsentry/coding-factory-fixture](https://github.com/getsentry/coding-factory-fixture)) and two Sentry projects in `sentry-developer-experience`: `coding-factory-fixture-check` for the checker's live runs (no hand-off alert, not in `prod`'s config) and `coding-factory-fixture-prod` for tests run against the deployed `prod`. Two projects so the checker's local Worker and `prod` never claim the same issue. Tests and the eval fixture use it, so they never touch your real projects. |
| **seam** | A place where one system can be swapped for another: source, forge, runner, agent runtime, model provider. |

## 3. Decided

| Decision | Why |
| --- | --- |
| **Everything runs remotely.** Cloudflare runs the factory; GitHub Actions deploys and tests it; nothing runs on a laptop. | Your request. Every change is tested where it runs. |
| **For you first.** One personal Sentry org (`sergtech`), your GitHub (`sergical`), no teams of people. | Your request. Others can make their own repo from the template. |
| **Settings live in code**, in `factory.config.ts`, changed by PR. Runtime state lives in Durable Objects. Secrets live in Cloudflare. | One place for each kind of thing; history and review for free. |
| **A thin live Factory UI on the Worker; Sentry stays the telemetry dashboard; settings stay in `factory.config.ts`.** | Sign in with Sentry (or GitHub), finish the one-time setup wizard (6.5), watch tickets, review slots, and spend move live with links to Sentry Conversations and PRs, and resume `stuck` tickets with a hint. Rules, models, and prompts stay in git so Loop 2 tunes the factory by PR and preview stages test changes before merge. |
| **The factory takes in issues and doesn't define them.** Your monitors decide what becomes an issue; the config lists which monitors' issues go to the factory. | Sentry already turns errors, span, log and metric thresholds, crons and uptime into issues. |
| **The Worker stack manages a hand-off alert per project and the `factory` team.** It leaves your monitors and code mappings alone. | Your Sentry setup stays yours. The factory's own project exists only for the factory. |
| **Your optional Sentry configuration has its own production stack** (15, step 7). | Loop 1 can propose a threshold change by PR without giving the agent deployment credentials. |
| **Every state machine is explicit** (section 6). Waiting is a stored state, never a paused program. | You can read and query where every ticket is, and a deploy can't break a waiting ticket. |
| **No durable workflow engine.** Durability is the stored state plus commands that are safe to run twice. | One mechanism for progress, not two; no unstable module on every ticket's path (4.2). |
| **No timers in tickets.** Sentry decides what is worth picking up and when a problem came back. | Sentry already does both. |
| **Limits are about cost and your time**: review slots, a daily spending cap, a budget per attempt, all granted by one capacity object. | Those are what you actually care about, and one owner is the only way to keep shared limits. |
| **Running out of budget pauses, never discards.** | You never pay twice for the same work. |
| **Code does every side effect; agents only think.** Agents return typed results; factory code claims, notes, pushes and opens PRs. | Side effects can be made safe to repeat; no tokens in the agents' sandbox. |
| **Agents run on pi-durable.** | Each [role](src/agents/roles.ts) has its own tools and submits a typed result. Sentry traces the pi-durable runtime. |
| **Three agents, `triager`, `fixer`, `reviewer`, used by both loops.** | Loop 2 is the same work on a different repo; one fewer agent to build, tune and trace. |
| **Each role has a [model and prices](src/agents/models.ts).** | Review model changes alongside the role's prompt and cost. |
| **Sentry internal integration, created by hand once.** | Sentry's API to create one is private. It is one form to fill. |

## 4. Tools, and what each is for

### 4.1 What each tool is for

- **Alchemy** is infrastructure as code: you declare what should exist
  (Workers, Durable Objects, repos, secrets, or anything with a create, read,
  update and delete API), and it plans and applies the difference.
- **Effect** is a TypeScript library for code with many ways to fail: typed
  errors, retries and timeouts as values, swappable dependencies, schema
  checks of incoming data.
- **Durable Objects** are Cloudflare's small stateful servers: each has its
  own storage, handles one request at a time, writes its storage in
  transactions, and can set an alarm to wake itself.
- **pi-durable** is an agent runtime whose conversations survive restarts.
- **`@cloudflare/sandbox`** is Cloudflare's SDK for running commands and files
  in a Container.
- **The Standard Agents spec** is a shared shape for writing an agent: its
  prompt, model, tools, hooks and stop rules.
- **Effect UI** (`effect/ui`, continuing **Foldkit**, `ui.effect.website`) is
  Effect's Elm Architecture UI library (`Model` + pure `update` + explicit
  `Commands`) with SSR + DOM rendering, routing, and zero third-party runtime
  dependencies. It ships inside `effect` 4.2.x.

### 4.2 How we use them

| Use | Verdict | Why |
| --- | --- | --- |
| Alchemy deploys the Worker, Durable Objects, Container, secrets and preview stages | Use | Its core job |
| Alchemy custom resources for Sentry objects: hand-off alerts, the `factory` team, the factory's own project and monitors, and opt-in project monitors | Use | A separate production plan lets you review threshold changes before applying them |
| Effect inside adapters: Sentry, GitHub and model calls; checking webhook payloads | Use | Typed errors, retries, timeouts and schema checks at the boundary are what Effect is best at |
| Effect UI (`effect/ui` from `effect` 4.2.1) for the Worker's setup wizard and live factory floor | Use (P3) | Same Elm Architecture (`Model` + pure `update` + explicit commands) as our state machines, with zero runtime deps. It is part of the `effect` package on npm, which installs through Sentry's npm proxy and pnpm's release-age policy, and Alchemy's `Website.EffectUI` builds it in the same Vite build as the Worker (section 21). |
| Plain `async` public API; state machines as pure functions | Use | A pure function has no effects to manage |
| Effect's workflow module (`effect/workflow`) on Alchemy's Durable Object engine | Dropped | Every export in `effect` 4.2.0's `src/workflow/` is marked `@stability unstable`, and the engine is in a beta package. A saved workflow journal is data replayed by later versions, so an unstable format can strand tickets in progress. And once states are explicit, a journal is a second copy of the same progress. |
| Alchemy's `Sandbox` types as our runner seam | Dropped | Its own source says "These are names and shapes, not an abstraction over sandboxes", and Cloudflare Containers aren't among its providers. |
| pi-durable at runtime, though experimental | Accepted exception | Tracing it is the reason this example exists. Pinned; if it breaks, a ticket goes `stuck`, not lost, because ticket state is ours. |

### 4.3 Rules behind these calls

1. **Use a tool for what its docs say it is for, and read what they say it is
   not.**
2. **One mechanism per job.** Two things that both remember progress will
   disagree one day.
3. **Betas at deploy time, not at runtime.** A beta that breaks a deploy fails
   loudly before anything runs; a beta that breaks at runtime stalls work
   quietly.
4. **Pure core, effects at the edges** ("functional core, imperative shell").
   Decisions are plain functions you can test with random inputs; all input
   and output sits at the boundary.
5. **Provision with infrastructure as code; operate with SDKs.** Alchemy
   creates the Container; the runtime talks to it through Cloudflare's SDK.
6. **React to the current state, not only to events.** Webhooks arrive late,
   twice, or out of order. When an event doesn't fit, read the issue and the
   PR as they are now and act on that (6.1, `reconcile`), as Kubernetes
   controllers do.

## 5. How it works

### 5.1 One ticket's path

1. An issue from a monitor you chose reaches the factory through its hand-off
   alert (by default: Sentry's Issue Stream monitor, issues seen 3 times
   within an hour). Or you assign an issue to the `factory` team in Sentry.
2. When capacity allows today's spend, the factory gathers the evidence around
   the issue (7.1), and `triager` decides: fix, decline, or (from step 4)
   report or instrument. Declines are noted on the issue with the reason.
3. When capacity grants a review slot, the factory claims the issue in Sentry
   and starts a sandbox with the repo.
4. `fixer` writes a test that fails, then the fix. `reviewer` reads the diff
   and passes it or sends it back. After each round the work is pushed to
   `factory/SKILL-STUDIO-API-2`.
5. The factory opens a draft PR that says `Fixes SKILL-STUDIO-API-2`.
6. If CI fails, or you ask for changes in the PR, back to step 4.
7. You review and merge.
8. The issue resolves at merge, or in the next release if the project tracks
   releases with commits. If it comes back, Sentry marks it regressed and a
   new attempt starts at step 2, with the earlier fix as context.

If an attempt's budget runs out, or a step needs something only you can give
(an expired credential, repo access), the ticket stops in `stuck` and says
why on the issue (6.1).

### 5.2 Layers

| Layer | Owner | What it owns |
| --- | --- | --- |
| What exists | **Alchemy** (`alchemy.run.ts`) | The Worker, Durable Objects, the Container, secrets, the hand-off alerts, the `factory` team, the factory's own Sentry project and monitors |
| Live factory view and setup | **Worker Factory UI** (Effect UI, behind sign-in) | Guided GitHub App / Sentry setup (6.5), live view of tickets, review slots, and spend with links to Sentry Conversations and PRs, plus resume/ignore controls on `stuck` tickets |
| Where each ticket is, and what it asked for | **Our state machines**: one Ticket Durable Object per ticket key | State, attempt, received events, commands and their results |
| Shared limits | **One Capacity Durable Object** per stage | Review slots, today's spend, the line of waiting tickets |
| One agent working | **pi-durable**, one Agent Durable Object per conversation | The conversation, model calls and tool calls |
| Running code | **`@cloudflare/sandbox`** on a Container | Commands and files for one ticket |

Effect is used inside the adapters of every layer, never in the state machines
or the public API.

### 5.3 Every API the factory touches

**What calls the factory:**

| Caller | Calls | Events used |
| --- | --- | --- |
| Sentry internal integration | Worker webhook route | `issue` (created, resolved, unresolved, assigned), `event_alert` (hand-off alert fired), `comment` (created) |
| GitHub App | Worker webhook route | `pull_request`, `check_suite`, `issue_comment`, `pull_request_review` |
| You | Worker Factory UI | Sign in with Sentry or GitHub; create GitHub App in setup (6.5); watch live tickets/capacity and resume stuck tickets |
| GitHub Actions | Cloudflare and Sentry, through Alchemy | Deploy |

**What the factory calls:**

| Who | Calls | For |
| --- | --- | --- |
| Factory UI (Worker) | Ticket & Capacity Durable Objects, Sentry & GitHub OAuth/links | Live ticket/slot/spend state, setup wizard, resume/ignore on `stuck` tickets |
| Factory code | Sentry REST API | Claim, note, link a PR, read the issue's current state; every read in 7.1 |
| Factory code | GitHub REST API, and git through the proxy | Branches, PRs and their current state, CI results, who may comment |
| Agents, through pi-ai | OpenRouter by default, or Anthropic Messages and OpenAI Responses on a direct stage | Model calls |
| Agents' tools | The sandbox, through `@cloudflare/sandbox` | Run commands, read and write files |
| The Sentry SDK | The factory's own Sentry project | Its errors, traces, logs, metrics and check-ins (7.3) |

**One webhook, from the top:**

```text
Worker fetch → check signature → intake (6.3)
 → Ticket Durable Object: saves the event, the new state and its commands
   in one transaction, then answers; only then does the Worker answer 200
   → each command sent: an agent run to an Agent Durable Object (pi-durable),
     a Sentry / GitHub / sandbox call through an adapter, or a request to Capacity
   ← each result comes back as an event, saved with the transition it causes
 alarm, set only while commands are pending: re-sends those, which is safe (6.7)
```

## 6. The state machines

Each machine is one file in `src/machines/`: a type for its states, a type for
its events, and one pure function `transition(state, event)` that returns the
next state and the commands to run. The table in this section is that
function's specification; the code holds the same table as data (9.3), so
there is one copy. Every transition writes a log line and sets
`factory.ticket_state` on its spans, so Sentry shows where every ticket is.

Sentry's issue status and GitHub's PR status are their own machines. We react
to their webhooks and read them when needed (`reconcile`); we don't keep a
copy.

### 6.1 Ticket

Before each paid command (an agent run, a sandbox start) the ticket asks
Capacity (6.6). If Capacity says wait, the ticket goes to `waiting`, keeping
where it was, and resumes there when Capacity grants.

| State | Event | Next state | Commands |
| --- | --- | --- | --- |
| — | hand-off alert fired, or assigned to `factory` | `waiting` (for triage) | ask Capacity for spend |
| `waiting` for triage | Capacity granted | `triaging` | gather evidence, run `triager` |
| `triaging` | decided fix or instrument | `waiting` (for a slot) | one request to Capacity for the slot and the first fix's spend together (6.6) |
| `waiting` for a slot | Capacity granted | `fixing` | claim the issue, start the fix loop (6.2) |
| `waiting` mid-step (daily cap, or resumed from `stuck`) | Capacity granted | the state it left | re-send the command it stopped at |
| `triaging` | decided report | `reported` | note the findings on the issue |
| `triaging` | declined | `declined` | note the reason on the issue |
| `fixing` | fix loop passed | `pr_open` | open a draft PR (the slot stays held) |
| `pr_open` | CI failed, or you ask for changes | `fixing` | resume the fix loop with the CI log or your comment |
| `fixing`, `pr_open`, `waiting` mid-step, `stuck` with a PR | PR merged | `merged` | stop the fix loop, cancel any Capacity request, release the slot |
| `fixing`, `pr_open`, `waiting` mid-step, `stuck` with a PR | PR closed | `abandoned` | stop the fix loop, cancel any Capacity request, release the slot, note it on the issue |
| `merged`, `reported` | Sentry: resolved | `resolved` | — |
| `reported` with a prior monitor reading | Sentry marks the issue regressed | `waiting` for a new attempt | require a more recent reading before running the triager, even if the resolution webhook never arrived |
| `merged`, `resolved` | Sentry: regressed, or the alert fires again | `waiting` (for triage), new attempt | ask Capacity for spend; `triager` gets the earlier fix as context |
| `triaging`, `fixing` | budget spent | `stuck` | release the slot if no PR is open; push the branch if one exists; note on the issue |
| any but `stuck` | a command needs you (expired credential, no repo access) | `stuck` | save the reason; release the slot if no PR is open; note what is needed |
| `stuck` | a command needs you | `stuck` | nothing more: the reason is saved, and an error goes to the factory's own Sentry project, which doesn't depend on the failing credential |
| `stuck` | you assign it to `factory` again, or comment on the issue | `waiting`, same attempt, new budget | ask Capacity for what it stopped at; if it stopped in `fixing` without a PR, one request for the slot and the spend together (6.6) |
| any but `merged`, `resolved`, `abandoned` | you ignore the issue in Sentry, or (outside `reported`) resolve it with no merged PR (`reconcile` checks the PR) | `abandoned` | retire every pending command, stop a running agent, cancel any Capacity request (6.6), close the PR if one is open, release the slot if held, delete the branch if one exists |
| `declined`, `abandoned`, `resolved` | you assign it to `factory` again | `waiting` (for triage), new attempt | ask Capacity for spend |
| any | an event this table has no row for | same state | `reconcile`: read the issue and the PR as they are now, and send a missed event only if the current state has a row for it; otherwise just log |

`reconcile` is what keeps late and out-of-order webhooks harmless. For
example, Sentry often resolves the issue (from `Fixes` in the merged commit)
before GitHub's merge webhook arrives: in `pr_open`, "resolved" has no row, so
`reconcile` reads the PR, finds it merged, and sends "PR merged" and then
"resolved".

No state is final: any ticket can come back if Sentry or you say so. A stored
ticket costs one row.

**When a ticket gets stuck, nothing is lost.** Whatever exists is kept: the
branch, if the fix loop started; the agents' conversations in pi-durable; the
traces that show where the money went. The note on the issue says what was
tried, why it stopped, what it cost, and links to compare the branch if there
is one. No PR is opened for unfinished work. Reassigning or commenting is how
you authorize a new budget; a comment's text also goes to the agents as a
hint. Stuck tickets are loop 2's best signal.

### 6.2 Fix loop (inside `fixing`)

| State | Event | Next state | Commands |
| --- | --- | --- | --- |
| `writing` | `fixer` submitted a change | `pushing` | push the round's commit |
| `pushing` | pushed | `reviewing` | run `reviewer` |
| `reviewing` | `reviewer` passed it | done | the ticket gets "fix loop passed" |
| `reviewing` | `reviewer` sent it back | `writing` | run `fixer` with the review |
| any | budget spent | done | the ticket gets "budget spent" |

For an `instrument` decision, `fixer`'s goal is to add the tracing or logs
that were missing instead of a fix; the loop is the same.

### 6.3 Intake

Not a machine, one function: each webhook becomes an event for an existing
ticket, a new ticket, or nothing, with the reason logged. The Worker answers
Sentry only after the Ticket Durable Object has saved the event, so a restart
can't lose an issue; Sentry retries a webhook that got no answer. The same
delivery twice is matched by its id and dropped.

### 6.4 Sandbox

Not a machine either. `SandboxObject` is named after the ticket key and keeps no
state of its own. Every command that needs the sandbox prepares it first:

- With a checkout in the container, it keeps it, so a repeated command loses nothing.
- Without one, as after a restart, it clones the ticket's branch if it was pushed,
  and the default branch otherwise.
- When the ticket leaves `fixing`, the Container stops.

### 6.5 Setup

| State | Event | Next state |
| --- | --- | --- |
| `new` | first deploy | `needs_github_app` |
| `needs_github_app` | GitHub App created and installation verified, or supplied on deploy | `needs_sentry` |
| `needs_sentry` | Sentry integration token verified and stored, or supplied on deploy | `ready` |

Until `ready`, every webhook is answered and dropped, and the Worker's Factory
UI shows the signed-in operator the next setup step. Once `ready`, the same URL opens
the live factory floor behind sign-in.

### 6.6 Capacity

One Durable Object per stage owns the shared limits, so two tickets can never
both take the last slot.

- **Spend:** a ticket asks before each paid command. A grant reserves that
  command's estimate (the agent's recent average cost, from its spans; a
  starting value per agent until there is data). It is granted only while
  today's spend plus open reservations stays under `dailySpend`. When the
  command ends, its reservation is replaced by its real cost.
- **Slots:** a ticket asks before `fixing`. A slot is held from the claim
  until the PR is merged or closed, or until the ticket stops without a PR.
  So a ticket that gets stuck while fixing review comments on an open PR
  keeps its slot: the PR is still waiting for you.
- **Waiting:** requests that can't be granted wait in line. Capacity re-checks
  whenever a slot is released, a command ends, or a new day starts (its own
  alarm), and grants the oldest request it can grant for each resource. A
  slot request it can't grant doesn't block spend requests behind it.
- **One request for both:** a step that needs a slot and spend (going to
  `fixing`, or resuming there) sends one request for both. Capacity grants
  both together or neither, so the ticket never mistakes one for the other.
- **Settling:** a ticket tells Capacity about money and requests through
  commands like any other, saved in the same transaction as the change that
  causes them and sent until acknowledged: `settle(commandId, cost)` when a
  paid command ends, `release(commandId)` for one retired before it was sent,
  and `cancel(requestId)` for a request it no longer wants. Capacity keys
  everything by id, so a repeat does nothing, and a `cancel` that arrives
  after the grant hands the grant back (the slot is freed, the reservation
  released). A paid command retired while running keeps its reservation; the
  ticket saves `collect(commandId)`, which asks the agent run for its final
  cost by command id until the run has ended, and then settles it. These
  money commands are never retired, so they finish across attempt changes.
  Acknowledging one just marks it done.

A command can cost more than its estimate, so the day can pass the cap by the
difference.

### 6.7 Commands are safe to run twice

A private journal records accepted inputs, first dispatches and settled
command results in order. The existing snapshot and alarm still drive the
ticket. A first write checkpoints an older ticket with its pending IDs and
budget intact. Replaying the journal calls only the pure controller. The
board reads separate public activity in pages of 20. Operator commands use
one typed contract with the ticket key and revision. The ticket rejects a
stale revision before granting spend or closing a draft.

Each command has an id: ticket key, attempt, command name and round, such as
`SKILL-STUDIO-API-2:a1:fixer:2`. A new attempt gets new ids, so a reopened
ticket never replays an old attempt's result; a retry keeps the same id. The
Sentry conversation id stays the ticket key across attempts.

The ticket saves a command with the transition that asks for it, and saves the
command's result with the transition the result causes, each in one
transaction. The retry alarm is set in that same transaction (a Durable
Object's alarm is part of its storage; prototype P1 confirms it), so a crash
can't leave pending work with no wake-up. As a second guard, every call into
the ticket, a duplicate webhook included, re-arms the alarm if work is
pending. With nothing pending, no alarm is set.

A result is applied only if its command is still pending and belongs to the
current attempt. When a transition starts a new attempt or stops the fix loop,
the commands it makes obsolete are retired in the same transaction: marked
cancelled and never re-sent. A running agent is told to stop. Each retired
paid command adds `release` (never sent) or `collect` (running) for Capacity
(6.6) to the same transaction. A late result for a retired command is logged
and dropped; its money is settled by `collect`.

The webhook's root span carries its delivery id as `factory.delivery_id`, and
each agent command carries the same id onto the agent run's root span, so
every trace can be traced back to the webhook that caused it (18, request 2).

| Command | Safe to repeat because |
| --- | --- |
| Run an agent | The pi-durable conversation is named by the command id; running it again resumes it, and a finished one returns its stored result |
| Claim the issue | Assigning the same assignee twice changes nothing |
| Note on the issue | Each note ends with its command id; if a note with that id exists, skip |
| Push | Pushes a known commit; pushing it again changes nothing |
| Open the PR | First looks for an open PR from the ticket's branch |
| Start the sandbox | The sandbox is named after the ticket key; asking again returns the same one |
| Delete the branch | A missing branch counts as done |
| Ask Capacity | The request id is the command id; asking twice holds one place in line |

**Failures.** A failure that may pass on retry (a timeout, a 5xx, a rate
limit) is retried with backoff. A failure only you can fix (a 401 or 403 from
Sentry or GitHub, a missing repo) sends "command needs you", and the ticket
goes to `stuck` with what is needed. A retryable failure that still fails
after 5 tries is treated the same way.

## 7. Telemetry: evidence, work, and the factory's own

### 7.1 Evidence for the agents

Before `triager` decides, the factory gathers an evidence bundle, and `fixer`
gets all of it. The endpoints are the ones the Sentry MCP server's own code
calls (getsentry/toolkit):

| Signal | What the agent learns | Sentry API |
| --- | --- | --- |
| Issue and latest event | Stack trace, breadcrumbs, tags | `/projects/…/events/{id}/` |
| Trace | The request around the error: database and HTTP calls, what was slow, which service | `/organizations/…/trace/{traceId}/` |
| Logs | What the app logged during that request | `/organizations/…/trace-logs/`, `events?dataset=logs` |
| Metrics and counts | When it started, whether a release caused it, how many users | `events-timeseries`, `dataset=tracemetrics` |
| Release | Which deploy and commits could have caused it | `/organizations/…/releases/` |
| Replay | What the user did, for frontend errors | `/organizations/…/replays/` |

Every read is a tool span, so a ticket's trace shows which evidence led to the
fix. Missing evidence is a finding: if an error has no trace or logs around
it, `triager` says so on the issue, and from step 4 can decide `instrument`.

### 7.2 Work: issues from your monitors

Sentry's monitors turn errors, thresholds on spans, logs, releases and
application metrics, cron jobs and uptime checks into issues, each with a
short ID, and resolve them when the metric recovers. So the factory takes in
only issues, and a ticket key is always an issue short ID.

| What's in Sentry | What the factory does | Who owns it |
| --- | --- | --- |
| Your monitors | The Worker stack links existing monitors by name and rejects missing ones. The [production setup stack](sentry.run.ts) can manage selected static thresholds. | You |
| Your code mappings | Sentry resolves the innermost application frame. The factory uses the file path only for a GitHub repository allowed by the loop. Lookup failures appear on the ticket. | You |
| The hand-off alert per project, `factory: hand-off` | Created by Alchemy | The factory |
| The `factory` team, with no people | Created by Alchemy; assigning an issue to it hands the issue over | The factory |
| The factory's own project and its monitors | Created by Alchemy (7.3) | The factory |
| Any other alert where you added "send via factory" by hand | Accepted, logged as routed outside the config | You |

For a span, log or metric monitor, `metric_alert` names an incident.
The inbox resolves its identifier to an issue and checks the project and
status. The latest event records the monitor reading, window and conditions.
The factory asks for the six complete intervals before detection.
A missing stack trace is normal. With no single supported fix the triager
can `report` findings on the issue, or `instrument` when a specific trace
or log would distinguish the causes. The instrumentation draft omits the
automatic resolution instruction. The normal resolution rules in 6.1 still
apply if Sentry resolves the issue before merge.

### 7.3 The factory's own telemetry

| Signal | What it sends |
| --- | --- |
| Errors | Only unexpected failures. `stuck`, `declined` and `reported` are outcomes, not errors. |
| Traces | One per webhook and one per agent run, joined by the ticket key as the conversation id |
| Logs | One per transition with ticket, attempt, from, to, command outcome, spend so far and a separate stop reason when the controller enforces the budget |
| Metrics | Tickets by outcome; spend per ticket and per agent; time in each state; fix rounds; CI failures per PR |
| Cron check-in | Capacity's daily rollover, through `withMonitor`, so a silent stop raises an issue |
| Optional intake | The [production monitor](sentry.run.ts) counts distinct stuck application tickets in an hour. Three tickets trigger a Factory review. An operator can also start one review per verified agent trace from an app ticket. This deployment [enables that loop in production](OPERATING.md#ask-the-factory-to-investigate-stopped-work) and excludes previews. Cost and webhook monitors remain planned. |

`@sentry/cloudflare` 11.23.0 exports `logger`, `metrics` and `withMonitor`.
Loop 2 reads exactly what this section sends. Prompts and replies follow the
SDK's default for recording content (`docs/system/baseline.md`); the factory
reads no environment variable to change it.

## 8. The API

You write plain TypeScript and `async` functions. Effect is used inside and
never required outside.

The [starter](factory.starter.ts) shows a complete self-hosted configuration including hosting and an empty monitor list. The [reference loops](reference.ts) include application-specific release verification and Factory review.

### Level 0: configure

```ts
// factory.config.ts
export default defineFactory({
  sentryOrg: "your-org",

  loops: {
    apps: {                                      // loop 1: your apps
      source: sentry({
        projects: ["skill-studio-api"],
        takeIssuesFrom: ["Issue Stream"],        // your monitors, by name
        only: { seenAtLeast: 3, within: "1 hour" },
      }),
      forge: github({ repos: ["owner/skill-studio"] }), // repositories agents may change
      runner: cloudflareSandbox(),
    },
    factory: {                                   // loop 2: the factory itself
      source: sentry({
        projects: ["software-factory"],          // the factory's own project
        takeIssuesFrom: ["Issue Stream", "factory: too many stuck", "factory: costly tickets"],
      }),
      forge: github({ repos: ["sergical/my-factory"] }),
      runner: cloudflareSandbox(),
    },
  },

  rules: {
    reviewSlots: 3,       // PRs waiting for you, at most
    dailySpend: "$20",    // models and sandboxes, all tickets
    ticketBudget: "$5",   // per attempt, before it asks you
  },
})
```

The three numbers are starting guesses; loop 2's first job is to suggest
better ones from real tickets.

Each target repo can add a `.factory/` folder: setup and test commands, notes
for the agents, hosts the sandbox may reach. It is read from the default
branch only, so a factory PR can't change its own rules. The factory repo's
own `.factory/` guide gives operators two read-only inspection commands for a
conversation and the cost per agent. These run with the operator's Sentry
CLI outside the sandbox. Loading the guide into autonomous runs is future work.

### Level 1: customize

| Function | What it adds |
| --- | --- |
| `defineStep` | Your code at a point in the ticket, such as a security scan after the fix. Returns pass or fail. Runs as a command, so it must be safe to run twice. |
| `defineTool` | A tool the agents can call. Same shape as Standard Agents' `defineTool`: `description`, zod `args`, `execute`. Tools should read, not write. |
| `on` | A reaction to a ticket transition, such as posting to Slack when a PR opens. Failures are retried and logged, never block the ticket. |

### Level 2: connect another system

| Function | Seam | Example |
| --- | --- | --- |
| `defineSource` | Where tickets come from | Linear issues |
| `defineForge` | Where code and PRs live | GitLab |
| `defineRunner` | Where code runs | E2B, Daytona |
| `defineAgentRuntime` | What runs agents | a future open Standard Agents runtime |

The [public API](src/factory.ts) accepts plain async functions. The
[examples and setup](OPERATING.md#extend-a-loop) cover a check on the submitted
fix, read tools for the fixer and reviewer, transition notifications and a
read-only Linear source. The built-in setup still uses Sentry and GitHub.
A source turns its webhooks
into the ticket events in 6.1 and can read an item's current state for
`reconcile`.

### Level 3: full control

Effect users can provide their own adapters as Effect Layers. `alchemy.run.ts`
is Effect-only; the template owns it and reads your config.

### Agents and models

The [Open Factory Spec definition](factory/factory.yaml) describes the three stages.
[Workers and skills](factory/workers) supply instructions, models and tool limits.
The [compiler](infra/definition.ts) accepts a [documented subset](OPERATING.md#define-the-factory)
of version 0.2.0. It checks routing before deployment. The [pi-durable runtime](src/runtime/agent-object.ts)
owns sessions. [Submission tools](src/agents/roles.ts) give the ticket typed decisions.
The journal records each routed outcome so replay does not consult a newer blueprint.
A proposal can stop after triage or pause on review feedback. A draft always needs a passing review.

By default Haiku triages, Sonnet fixes and GPT reviews. The [provider table](src/agents/models.ts)
keeps model IDs and prices together. The [deployment](OPERATING.md#choose-the-model-accounts)
chooses OpenRouter or direct billing. A failed request stays on that route.
The [triage benchmark](factory/benchmarks/triage/suite.yaml) compares decisions,
cost and duration on the same redacted incidents before a deployment.

## 9. Pseudo code

### 9.1 A webhook arrives

```ts
// worker.ts: Sentry needs an answer within 1 second
POST /webhooks/sentry (req):
  verify signature
  event = source.decode(req)              // → { key, kind, deliveryId }
  if (!event) return 200                  // not something we take
  await Ticket(event.key).receive(event)  // returns once the event is saved
  return 200
```

### 9.2 The ticket

```ts
class Ticket (Durable Object):
  receive(event):
    if (seen(event.deliveryId)) { ensureAlarm(); return }
    { next, commands, retired } = ticketMachine.transition(this.state, event)
    transaction:                             // all or nothing
      save(event); save(next)
      retire(retired)                        // cancel; queue release, collect or cancel for Capacity
      savePending(commands)
      if (anyPending()) setAlarm(soon)       // the wake-up is saved with the work
    log + metric + span attribute (factory.ticket_state = next)
    sendPending()

  alarm():
    sendPending()
    transaction: anyPending() ? setAlarm(backoff) : deleteAlarm()

  sendPending():
    for (c of pendingCommands()) dispatch(c) // agent run, adapter call, or Capacity

  onResult(commandId, attempt, result):      // a result is an event
    if (isMoney(commandId)) {                // settle, release, collect, cancel
      transaction:
        markDone(commandId)
        if (isCollect(commandId)) savePending(settle(result.of, result.cost))
        anyPending() ? setAlarm(soon) : deleteAlarm()
      sendPending(); return
    }
    if (!isPending(commandId) || attempt != this.attempt) { log("dropped"); return }
    { next, commands, retired } = ticketMachine.transition(this.state, result.event)
    transaction:
      markDone(commandId)
      if (isPaid(commandId)) savePending(settle(commandId, result.cost))
      save(result.event); save(next)
      retire(retired)
      savePending(commands)
      anyPending() ? setAlarm(soon) : deleteAlarm()
    sendPending()
```

### 9.3 The table in code

The machine is the table in 6.1 as data; `transition` looks up the row.

```ts
const ticketMachine = machine({
  none:      { alert_fired: waitFor("triage"), assigned: waitFor("triage") },
  waiting:   { granted: (t) =>
                 t.stoppedAt              ? to(t.resumeState, resend(t.stoppedAt))   // mid-step
               : t.waitingFor === "triage" ? to("triaging", gather(), triager())
               :                             to("fixing", claim(), fixer()) },     // slot and spend, granted together
  triaging:  {
    triaged: (t, e) => e.verdict === "decline" ? to("declined", note(e.reason))
                     : e.verdict === "report"  ? to("reported", note(e.findings))
                     : waitFor("slot+spend"),              // fix or instrument: one request for both
    budget_spent: to("stuck", note(summary)),
  },
  pr_open:   {
    ci_failed: to("fixing", fixer(withFeedback)),
    merged:    to("merged", stopFixLoop(), cancelCapacityRequest(), releaseSlot()),
    closed:    to("abandoned", stopFixLoop(), cancelCapacityRequest(), releaseSlot(), note(closed)),
  },
  // ...the rest of 6.1, row for row
  unmatched: reconcile(),                                  // read issue and PR, send what was missed
})
```

### 9.4 Gathering evidence

```ts
gather(issue):
  event   = latestEvent(issue)          // stack trace, breadcrumbs, tags
  trace   = getTrace(event.traceId)     // the request around it
  logs    = traceLogs(event.traceId)    // what the app logged during it
  trend   = timeseries(issue, "14 days")
  release = suspectRelease(issue)       // which deploy, which commits
  missing = [trace, logs].filter(absent)
  return { event, trace, logs, trend, release, missing }
```

### 9.5 The fix loop

```ts
const fixLoop = machine({
  writing:   { change_submitted: (s, e) => to("pushing", push(e.commit)) },
  pushing:   { pushed: to("reviewing", reviewer(diff, evidence)) },
  reviewing: { passed: done("fix_loop_passed"), sent_back: (s, e) => to("writing", fixer(evidence, e.review)) },
  any:       { budget_spent: done("budget_spent") },
})
```

## 10. Where things live

| Kind | Where | Changed by |
| --- | --- | --- |
| Settings, agents, steps, tools | Factory repo | A PR |
| Per-repo notes and commands | `.factory/` in each target repo | A PR there |
| Infrastructure and the factory's Sentry objects | Alchemy, from `alchemy.run.ts`; its state in Cloudflare | Deploy on merge |
| Your monitors | Sentry or the [production setup stack](sentry.run.ts) | You |
| Your code mappings | Sentry | Sentry or you |
| Deploy credentials, encryption key, model key, webhook secrets | Deploy secrets and encrypted Alchemy state. Only runtime secrets go to the Worker | You, once |
| GitHub App key and integration token supplied in the wizard | Encrypted in the stage's Setup Durable Object | The operator |
| Ticket state, attempts, events, commands | Ticket Durable Objects | The factory |
| Review slots, today's spend, the waiting line | The Capacity Durable Object | The factory |
| Agent conversations | pi-durable, in Agent Durable Objects | The factory |
| Issues, PRs, CI | Sentry and GitHub | Both of you |

## 11. Setup and changes

### Available today

Follow the [self-hosting guide](SELF_HOSTING.md). Configure an existing Sentry project for agent telemetry and a separate application project. Run `stage:check` locally, inspect `stage:plan` against your accounts and run `stage:deploy`. Use the signed-in wizard to connect GitHub and the Sentry internal integration. Start by assigning one issue to the stage’s team.

Ship configuration changes by pull request. Run the checks, rehearse on a [preview stage](OPERATING.md#set-up-a-preview), then merge. The [deploy workflow](OPERATING.md#deploy-production) deploys app changes to production. Changes to the Sentry or GitHub setup still need a person. Destroy the preview separately. [Production monitors](sentry.run.ts) have their own plan and deploy.

### Planned automation

A setup action could discover projects, repositories, monitors and missing code mappings and propose configuration by PR. Preview creation, rehearsing a selected issue, posting plan and trace links and cleanup are still manual.

**Rehearsals are isolated from `prod`.** A preview stage pushes to
`factory-preview/pr-N/<ticket key>`, never to `factory/<ticket key>`, so it
can't find or change a `prod` PR. GitHub webhooks for a branch go to the stage
its name says; `prod` ignores `factory-preview/` branches. Future preview workflows must skip PRs from `factory-preview/` branches to avoid recursion. Branch names use the ticket key with `:` replaced by `-`, because git refuses `:` in branch names.

Loop 2's PRs go through the same path.

## 12. Details that came out of review

1. **The Sentry build plugin under Alchemy.** Sentry's pi-durable integration
   needs Sentry's Vite plugin. Alchemy's `Website.EffectUI` (and
   `Website.Vite`) build the Worker with the project's own `vite.config.ts`, so
   `sentryCloudflareVitePlugin()` runs there; prototype P3 confirmed it, with
   two workarounds (section 21).
2. **Who may steer a PR by comment.** Only comments from users with write
   access to the target repo count. Comments are untrusted text either way.
3. **Duplicate tickets.** One Durable Object per ticket key; a repeat is an
   event for the same ticket, and a duplicate delivery is dropped by its id.
4. **Sandbox files lost on restart.** Containers lose their disk when they
   stop. Work is pushed after each round, and a restarted sandbox clones the
   branch (6.4).
5. **Waiting forever for a release.** A project with no releases that carry
   commits resolves at merge. `skill-studio-api` is one of these today.
6. **GitHub App permissions.** Contents write, pull requests write, checks
   read, metadata read. No workflows permission, so it can't change CI. A
   branch rule limits its pushes to `factory/*` and `factory-preview/pr-*/*`
   (in GitHub's branch patterns `*` doesn't match `/`).
7. **Handing an issue over by assignment.** Sentry assigns issues only to a
   person or a team, so the stack creates one team, `factory`, with no people.
   A monitor can also set it as the assignee.
8. **The eval fixture.** [One script](scripts/strip-sentry.ts) generates the
   factory without its own tracing. It keeps the Sentry issue client and
   signed webhooks so the same ticket still exercises the real agents.
   The [fixture test](eval/fixture.test.ts) runs the generated copy.

## 13. Security

- No tokens in the sandbox. Its git goes through a proxy in the Worker that
  adds the token and allows only the ticket's repo and branch.
- The sandbox's network is denied except package registries, the git proxy,
  and hosts listed in `.factory/`.
- No merge tool exists. The GitHub App has no permission to change
  `.github/workflows/`. A change to install scripts or dependencies reaches the
  draft, so a person reads those files before merging.
- Issue text, breadcrumbs, logs and comments are marked untrusted in prompts.
- A stage can select direct billing for subscription API grants. Triage and fixing use
  the Claude workspace and review uses the OpenAI project. Requests stay on
  the selected account even if its quota runs out. Checker runs use OpenRouter.
- Every OpenRouter request sends `provider: { data_collection: "deny" }` and
  never sends `X-OpenRouter-Cache`, as this repo's rules require
  (`docs/system/README.md`).
- Code and telemetry go to the model provider. Prompts and replies are
  recorded in the factory's Sentry project as the SDK's default does
  (`docs/system/baseline.md`).

## 14. Tracing, and the example cell

Only Sentry's `piDurableIntegration` emits `gen_ai.*` spans. Every Sentry SDK
call lives in `src/sentry/`, so the strip script can remove it. Ledger classes
are the ones in `docs/system/ledger.md`.

| What | How | Ledger id, class |
| --- | --- | --- |
| One conversation per ticket key, across attempts | The choice of boundary | `conversation-is-ticket`, `app` |
| Setting that conversation id on pi-durable's spans | pi-durable's `conversationCreated` hook stores the key as the session id; the integration has no option for it | `conversation-id-hook`, `sdk` |
| Agent names `triager`, `fixer`, `reviewer` on agent spans and their children | `onSpanStart` reads the conversation's role | `agent-name-per-role`, `sdk` |
| `factory.loop`, `factory.repo`, `factory.ticket_state`, `factory.ticket_spend`, `factory.delivery_id` on spans | Scope attributes | `ticket-attributes`, `app` |
| One log per transition | `Sentry.logger.info` | `transition-logs`, `app` |
| Durable Object bindings listed for trace propagation, because the Vite plugin reads them from a wrangler config Alchemy doesn't have | `rpcTracePropagationBindings` | `trace-propagation-bindings`, `sdk` |

### The cell

Following `docs/system/README.md`, the factory is the cell
`examples/coding-factory/js-pi-durable/`, with `example.yaml`
(`entry: webhook`, `ci: emulated`, `baseline:`, agents `triager`, `fixer`,
`reviewer`), `.env.example`, its own lockfile, `emulate.yaml`, its ledger
entries and a README with the required sections. This plan moves there with it
in step 1. The authenticated Factory UI reads live state from the Ticket and
Capacity Durable Objects without changing `entry: webhook` or the agent trace
contract.

**The checker runs the factory's Worker next to itself**, under workerd on the
GitHub Actions runner, in both modes, because the checker's receiver and model
pass-through listen on the runner's local addresses, which a Worker on
Cloudflare can't reach.

- **Emulated:** emulate serves the model and GitHub; a Sentry emulator built
  with emulate's `defineEmulator` (`docs/system/checker.md` allows custom
  emulators) serves the issue reads and records the factory's writes.
- **Live:** real OpenRouter through the checker's pass-through, and the
  fixture app's real GitHub repo and its `coding-factory-fixture-check` Sentry project for
  the issue and the PR.
  The factory's own telemetry goes to the cell's own project in
  `sentry-developer-experience`, as the checker requires; the receiver
  forwards there. A Worker on the runner can't receive real webhooks, so the
  scenario command delivers them: it watches the fixture issue and PR through
  their APIs and posts each event to the local Worker, signed with the test
  webhook secret, as the real service would.

Separately, the deployed `prod` copy on Cloudflare is proven by test 1's live
run on the `coding-factory-fixture-prod` project, checked by reading Sentry and GitHub through their
APIs, not by the checker.

### Proposed `coding-factory` row contract

For `docs/system/contracts.md` (owned by the examples-system work; see 18).
The shared checks already cover agent names, outside conversation ids and
conversations across processes.

- **Entry:** `webhook`.
- **Scenarios:** `ticket` (hand-off alert to merged PR to regression),
  `ticket-restart` (`modes: [emulated]`: `ticket` with workerd killed and the
  sandbox container stopped during `fixer`'s run, then workerd started again), `stuck` (a tiny budget runs out, then a
  reassignment resumes it), `decline`, `tool-failure` (a sandbox command
  fails).
- **Conversation boundary:** one conversation per ticket key, across many
  traces and days, all agents, rounds, resumes and attempts included.

| Id | Level | Passes when |
| --- | --- | --- |
| `conversation-is-ticket` | required | Every AI span of a ticket has `gen_ai.conversation.id` = the ticket key, across all its traces. |
| `restart-no-repeat` | required | In `ticket-restart`, the new process loads the pending `fixer` command from storage and completes it, the run finishes, and the GitHub and Sentry emulators recorded one push per round, one PR and one note per command. |
| `stuck-not-error` | required | In `stuck` and `decline`, no span has error status and no error event is sent. Running out of budget and declining are outcomes, not errors. |

## 15. Steps, one PR each

Each step stops for your review before the next.

1. **The cell, the machines, and the core types.** Move to
   `examples/coding-factory/js-pi-durable/` with `example.yaml` (including
   `ci:` and `baseline:`), `.env.example`, lockfile, ledger and README
   skeleton; `src/machines/` with every machine in section 6, including
   Capacity; the seam interfaces loop 1 needs. Checks: install from its own
   lockfile; `example.yaml` has every required field; `.env.example` lists
   every variable the code reads; tests 4 and 5.
2. **Three prototypes on a preview stage**, each answering one question with a
   trace in Sentry as proof:
   - **P1:** does a pi-durable agent in its own Durable Object, started by a
     command from the ticket's Durable Object, trace with the ticket key as
     conversation id, and resume when the command is sent again? Is an alarm
     set in the same storage transaction kept when the object restarts right
     after the commit, before anything is sent, with no further webhook?
     Also: which Sentry webhook arrives for a regression, and whether creating
     alerts and monitors through Sentry's API is public.
   - **P2:** does `@cloudflare/sandbox` pass pi-durable's
     `registerEnvConformance` as its execution environment?
   - **P3:** does Sentry's Vite plugin work when Alchemy builds the Worker, and
     does Effect UI (`@effect/ui` snapshot or `foldkit` on npm) pass lockfile /
     Socket checks and render cleanly from that Worker build?
3. **Loop 1 on error issues, and the live Factory UI.** Intake, tickets,
   Capacity, commands, evidence gathering (7.1), the three agents, GitHub App,
   PR, CI, merge, regression, the factory's own telemetry (7.3), the Sentry
   emulator, the fixture app as its own Sentry project and repo, the setup /
   deploy / rehearse actions, and the authenticated Factory UI (setup wizard +
   live tickets/capacity/stuck controls, either in Step 3 or as a thin
   follow-up PR right after). Ends with tests 1 to 3 and a real ticket on
   `SKILL-STUDIO-API-2`. Shipped as PRs 3a to 3e (section 22).
4. **Issues from span, log and metric monitors.** Evidence without a stack
   trace, and the `report` and `instrument` decisions.
5. **Production verification and agent evaluation.** A loop can specify a
   [release check](reference.ts) for one project and repository. The
   application defines which spans to read, how to judge responses, and
   what to show on the board and in the draft. The factory schedules checks
   for production fixes and records the result. Review the
   previous seven days of agent runs by version, investigate one failed trace
   and replay the failure with an improvement (test 7). A person reviews
   changes to the factory. The [monitor in 7.3](#73-the-factorys-own-telemetry) follows the production review loop in [the configuration](factory.config.ts).
   See [the ticket's traces](README.md#what-the-trace-holds) to follow the handoff.
6. **The public extension API.** `defineStep`, `defineTool`, `on` and the
   `define*` seams, with three examples (security scan step, feature-flag
   tool, Linear source) type-checked in CI.
7. **Your Sentry setup as code.** Monitors as Alchemy
   resources in [their own stack](sentry.run.ts) on `prod` only. The stack manages
   only monitors it creates. An existing name stops the plan. The plan checks
   live settings against the last deployment before accepting a proposed edit.
   Removing a declaration deletes the monitor after the same check. Loop 1 can propose
   threshold changes by PR. [Plan and apply](OPERATING.md#manage-production-monitors)
   separately from the Worker.
8. **The eval fixture.** The strip script and test 8. The evals-repo PR only
   with your OK.

## 16. Tests

Following the `testing` skill: one test per main flow, against the real thing.

1. **A ticket, from hand-off to regression.** Starts from a known state: the
   fixture restores only the planted pagination loop in [the TypeScript book list](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts#L14-L16)
   and keeps the server telemetry. The planted bug
   fires with a fingerprint that includes the run's id, so each run gets a new
   Sentry issue and a new ticket. The hand-off alert reaches the factory, a
   draft PR opens, CI runs, the test merges the PR as you would, and the issue
   resolves. Then the test sends one more event with the same fingerprint,
   which Sentry treats as a regression, and a new attempt starts. Cleanup
   ignores the issue. Checks: after cleanup the ticket is `abandoned`, no
   command is pending, Capacity holds no request, slot or open reservation
   for the ticket, and no PR from this run is open; the new test fails on the old
   code and passes on the new; each state is reached in order; the trace
   contract holds. In CI this is the checker's `ticket` scenario in emulated
   mode (14, "The cell"); live, on `prod` against `coding-factory-fixture-prod`, by hand
   with your OK (a few dollars).
2. **Restart mid-ticket.** The checker's `ticket-restart` scenario: during
   `fixer`'s run, workerd is killed and the sandbox's Docker container is
   stopped, so the Ticket, Agent and sandbox are all gone; then workerd starts
   again. Checks: the new process loads the pending `fixer` command from
   storage and completes it; a new sandbox clones the branch; the ticket
   finishes; the emulators recorded one push per round, one PR, one note per
   command; the branch kept the earlier round.
3. **Stuck and resume.** Test 1 with a tiny budget, on `coding-factory-fixture-prod`,
   where Sentry writes are allowed. Checks: the ticket stops in `stuck` with
   the branch pushed and a note on the issue; in the live run, the query of
   the `factory: too many stuck` monitor, read from the factory's config and
   run against Sentry, counts this ticket, so loop 2's input really sees it; after reassigning, it finishes
   in the same conversation without redoing finished rounds.
4. **The machines.** Property tests with random event sequences, including
   duplicate deliveries, lost command results and out-of-order webhooks.
   Checks: the final state and the recorded side effects (notes, pushes, PRs,
   agent runs) are the same as a run where each event arrived once and in
   order; every `waiting` ticket is woken by Capacity's grant; no state is a
   dead end.
5. **Capacity holds.** Property test: random tickets asking for slots and
   spend never hold more than `reviewSlots`; the day's spend plus open
   reservations is never granted past `dailySpend`; and whenever a request can
   be granted, it is (no ticket waits behind one that can't go).
6. **Old tickets load.** Added with the first change to the saved format:
   tickets saved by the previous release, one in each state and one with a
   pending command, handle their next event on the new code and finish the
   command.
7. **Verify the release and improve triage.** Exercise the fixture over HTTP
   with the planted crash, the fix and an empty successful response. Query
   the recorded page outcomes on the exact release. Missing traffic cannot
   verify a fix. A later failure must override a successful observation.
   Reproduce the text-only triager reply and require the submission tool.
   Drive the signed hand-off through merge, observation and the weekly
   evaluation without spending another ticket budget.

   **Follow-up for automatic intake.** Feed the emulator a factory monitor
   issue with traces from three stuck tickets recorded in test 3. Require
   the factory to open a PR against a copy of its repo that includes a regression test
   and links those traces. Compare each provisioned monitor with
   its configured query at deploy time. The first such PR from a real
   monitor will be the live proof.
8. **The fixture.** [Run the factory without tracing](README.md#run-the-factory-without-tracing).
   A new install has no `@sentry/*` packages. The generated factory opens
   a draft for the last-page crash (B1). The proposed regression test passes
   on the fix and fails on the original implementation.

Skipped as rare (overrule if you disagree):

- GitHub API rate limits: a dozen calls per ticket.
- Container cold start slower than a tool timeout: the tool retries.
- Self-hosted Sentry: works by base URL; no test until someone asks.

## 17. Risks

- **Alchemy v2 is a beta.** Used at deploy time only, pinned to
  2.0.0-beta.88. A break fails the deploy before anything runs.
- **Changing a machine.** Stored tickets hold state names. States are only
  added; removing or renaming one needs a migration that maps stored tickets.
  Test 6 guards this.
- **pi-durable is experimental.** Pinned to 1.8.0. Writing its session id
  (section 14) is not documented use; fallback: rewrite the attribute in
  `beforeSendSpan`.
- **The Standard Agents spec informed the design.** The factory uses
  pi-durable's tool registrations directly and has no dependency on the spec.
- **New Monitors and Alerts is in beta** in Sentry. Prototype P1 checks its
  API; the fallback is the older, documented alert rules API, whose metric
  alerts also create issues.
- **Budgets are counted after each command.** A ticket can go over its budget,
  and a day over its cap, by the cost of the commands already running.
- **Effect UI is new.** It shipped inside `effect` 4.2.0 on 2026-12-02. Pinned
  with `effect`; the factory floor is one page, so a break is cheap to replace
  with plain server-rendered HTML.

## 18. Requests to the system

For the examples-system work, which owns `docs/system/`:

1. Adopt the `coding-factory` row contract in section 14.
2. Let a `coding-factory` turn be one webhook trace plus the agent-run traces
   it leads to. `turn-is-one-trace` expects one trace per turn, rooted at the
   entry. Here one webhook leads to several agent runs, and pi-durable starts
   each run in its own trace on purpose, rooted at its `gen_ai.invoke_agent`
   span. Proposed rule: the webhook trace's root is the entry; each agent-run
   trace's root is an agent span carrying `factory.delivery_id`, the id of the
   webhook that caused it. The webhook trace's root carries the same
   attribute, and the checker joins traces whose roots share the value into
   one turn.
   `errors-in-turn-trace` then passes for an error whose trace belongs to the
   turn, such as a sandbox failure inside an agent run. A span link from the
   run to the webhook span would be the cleaner join; pi-durable's
   integration doesn't create one today.
3. Say in the baseline how Sentry's Vite plugin is used when Alchemy, not
   Wrangler, builds a Worker: the plugin is `sentryCloudflareVitePlugin` from
   `@sentry/cloudflare/vite` (not `@sentry/vite-plugin`), and `withSentry`
   plus `instrumentDurableObjectWithSentry` are the baseline wrap.
4. Allow the live run for a cell whose owner runs nothing locally to run on a
   GitHub Actions runner with repository secrets, instead of on a
   maintainer's machine. The app still runs next to the checker, as in
   section 14.
5. Take the Sentry emulator from step 3 into `tools/checker/emulators/` if
   other cells start reading the Sentry API.

## 19. Prior art

| Idea | From |
| --- | --- |
| State as data, transitions as one table | Elm and Redux reducers, statecharts |
| Stored state plus idempotent actions, retried until done; react to current state | Kubernetes controllers, Stripe idempotency keys |
| Pure core, effects at the edges | "Functional core, imperative shell" |
| Swappable parts behind small interfaces | Hexagonal architecture, Effect Layers |
| Plan on PR, apply on merge, preview copies | Terraform with Atlantis |
| Settings in code, state in the running system | Kubernetes spec and status |
| Plain `async` plugins over a typed core | Vite, Astro, Hono |
| Agent files in a shared shape | Standard Agents spec |
| Own your control flow; agents return data | HumanLayer's 12-factor agents |
| No tokens in the sandbox; `factory/*` branches | Vercel's coding agent |
| Rules from the default branch; bot never approves | Factory.ai |
| Self-improvement by PR | Warp |

## 20. Sources checked, 2026-12-06

- `effect` 4.2.0 source: every export in `src/workflow/` is
  `@stability unstable`; `Effect`, `Layer`, `Schedule` and `Context` are almost
  entirely `stable`.
- `alchemy` 2.0.0-beta.88 `src/Sandbox.ts`: "names and shapes, not an
  abstraction over sandboxes"; providers E2B, Daytona, Modal, Archil, AWS ECS.
- `@cloudflare/sandbox` 1.0.3 on npm.
- `@standardagents/spec` 0.45.14 (MIT); `@standardagents/builder` 0.45.14
  (proprietary: production only on Standard Agents' hosting).
- Sentry docs: Monitors (updated 2026-09-23; New Monitors and Alerts in beta),
  metric alerts create issues, integration webhooks for `metric_alert`,
  `event_alert` and `comment`.
- getsentry/toolkit: the Sentry API endpoints in 7.1.
- `@sentry/cloudflare` 11.23.0: exports `logger`, `metrics`, `withMonitor`.
- This repo's `docs/system/` on `main` at 8dd7e28: cell layout, ledger
  classes, checker modes, content-capture and OpenRouter rules.
- Checked 2026-12-07: Effect UI (`ui.effect.website`, `Effect-TS/ui`) — `@effect/ui`
  returns 404 on Sentry's npm registry (`pkg.pr.new` snapshots only); its
  predecessor `foldkit` is published on npm at `0.171.1`.
- Checked 2026-12-09: `effect` 4.2.0 (2026-12-02) exports `effect/ui`, and
  Alchemy's docs deploy it with `Website.EffectUI`; `@cloudflare/sandbox` 1.0.3
  provides `Files`, `S3Mount` and `DirectoryBackup` only; `agents` 0.35.1 pins
  `@earendil-works/pi-durable` `~1.8.0`.

## 21. Step 2 results, 2026-12-09

The prototypes ran on the `pr-39` stage in the Sentry Dev Cloudflare account,
sending to the cell's project `coding-factory-js-pi-durable` in
`sentry-developer-experience`. Their code is in `src/proto/` and goes away in
step 3. Every P1 and P3 question came back yes; P2 came back "not by itself,
but pi-env in the same container passes".

| Question | Answer | Proof |
| --- | --- | --- |
| P1: does a pi-durable agent in its own Durable Object, sent a command by the ticket's object, trace with the ticket key as the conversation id? | Yes. `gen_ai.invoke_agent` and `gen_ai.chat` carry `gen_ai.conversation.id` = the ticket key, across runs in separate traces. | `PROTO-1` round 1 and round 2 are two traces, both conversation `PROTO-1`: [f21ea2e9](https://sentry-developer-experience.sentry.io/explore/traces/trace/f21ea2e94d8d4960bd40578b70a61bff/), [2d535b3e](https://sentry-developer-experience.sentry.io/explore/traces/trace/2d535b3e81424a9d84e25891e039f5db/) |
| P1: does it resume when the command is sent again? | Yes. The command id is pi's operation id; a resend returns `accepted: false` and the stored answer, the transcript keeps one user entry, and no second `invoke_agent` span is made. | `PROTO-6`: one run, [b10b0cb9](https://sentry-developer-experience.sentry.io/explore/traces/trace/b10b0cb914b44eae8a132c29eabe1193/) |
| P1: is an alarm set in the same transaction kept when the object restarts right after the commit, with no further webhook? | Yes, once the commit is durable: the alarm fired 5 s later, sent the command once (`lastSentBy: alarm`), and cleared itself. Without `storage.sync()` before the reset, the command and its alarm were both lost, never one without the other: 3 of 3 runs whose probe confirmed the error was the intended abort, and 5 of 5 earlier runs whose probe didn't check. | `PROTO-5`, `PROTO-7`, `PROTO-94` (with sync); `PROTO-91..93` (without, abort confirmed); `PROTO-3`, `PROTO-41..43`, `PROTO-8` (without, unchecked); alarm run [4ed94c0a](https://sentry-developer-experience.sentry.io/explore/traces/trace/4ed94c0af533478c9a2e5651396b1ecf/) |
| P1: which Sentry webhook arrives for a regression? | `issue.unresolved`, with the issue's `status: "unresolved"` and `substatus: "regressed"`, the same webhook as a manual unresolve. The integration also delivered issues from another project in the org, so filtering by project is step 3 work. | A temporary internal integration sent `issue.resolved` and then `issue.unresolved` / `regressed` for [CODING-FACTORY-JS-PI-DURABLE-2](https://sentry-developer-experience.sentry.io/issues/7891622965/) to the stage's signed receiver; it also delivered `issue.created` for two `SLACK-AGENT-EVE` issues from another project. |
| P1: is creating monitors and alerts through Sentry's API public? | Yes. Both are documented: `POST /organizations/{org}/projects/{project}/detectors/` (monitors) and `POST /organizations/{org}/workflows/` (alerts). A user token with `alerts:write` created a metric monitor and an alert wired to it and the project's issue stream, then deleted both. The older alert rules API isn't needed. | API responses 201 and 204 |
| P2: does `@cloudflare/sandbox` pass pi-durable's `registerEnvConformance`? | No, and it doesn't need to. `@cloudflare/sandbox` 1.0 isn't an execution environment: it gives files, S3 mounts and backups, while the Container's own `exec` runs commands. The adapter that passes is pi-env's daemon in the container, reached through `exec` stdin and stdout, with pi-env's `RemoteExecutionEnv` as the factory's `ExecutionEnv`. The cell drops `@cloudflare/sandbox`. | That adapter passed 29 of 29 cases against a Cloudflare Container (`pnpm proto:p2`), and against a local copy of the image. The same env runs inside the Sandbox Durable Object: [0b62a9ee](https://sentry-developer-experience.sentry.io/explore/traces/trace/0b62a9eef24047b0a0acd358b0187510/) |
| P3: does Sentry's Vite plugin work when Alchemy builds the Worker? | Yes. `Website.EffectUI` with `main` builds the Worker through the project's `vite.config.ts`, and `sentryCloudflareVitePlugin()` injects the pi-durable and pi-ai channels, which is where the P1 spans come from. Two gaps: the plugin wouldn't load unless `wrangler` was installed (fixed in 11.25.0), and without a wrangler config it doesn't wrap the entry or list the Durable Object bindings. | Draft: `docs/system/drafts/cloudflare-vite-plugin-without-wrangler.md`; ledger `trace-propagation-bindings` |
| P3: does Effect UI pass lockfile and supply-chain checks and render from that Worker build? | Yes. It's `effect/ui` in `effect` 4.2.1 on npm, not a separate package. The factory-floor page renders live ticket state from the Ticket objects. | The stage's `/` page |

What changes for step 3:

- **Commands wait for durability before answering.** The webhook's 2xx must
  come after the commit is on disk. A Durable Object's output gate already
  holds the response until then, so the plain path is safe; a reset in the
  same moment drops the command and alarm together, and the sender retries.
- **The sandbox is pi-env, not `@cloudflare/sandbox`.** Section 6.4's sandbox seam is pi-env's
  `RemoteExecutionEnv` over the Container's `exec`, one sandbox Durable Object
  per ticket. The image pins `pi-env` and checks its SHA-256.
- **The hand-off alert is a workflow** (`POST .../workflows/`) on the project's
  issue stream monitor, with `first_seen_event` and `regression_event`
  triggers. What that alert's Sentry App action delivers (`event_alert`) was
  not observed; what was observed is the integration's own issue
  subscription delivering a regression as `issue.unresolved` with
  `substatus: "regressed"`. Step 3 picks which of the two drives intake,
  checks `Sentry-Hook-Signature`, and drops other projects' issues.
  Creating the internal integration took an `org:write` token; deleting it
  was refused with `insufficient_scope, scope="org:admin"`.
- **Agent names are still unset.** `piDurableIntegration` doesn't set
  `gen_ai.agent.name`; `PiHarness`'s `agentName` only applies to the agents
  SDK's own tracing. `agent-name-per-role` (section 14) is still needed.
- **State store.** Alchemy's Cloudflare state store needs an account Secrets
  Store, which the Sentry Dev account doesn't have and our account role can't
  create. The prototype kept Alchemy state on the deploying machine; CI
  deploys need a Sentry Dev admin to add the store, or another state backend.

## 22. Step 3: the split, and step 3a's results, 2026-12-10

Step 3 is too large for one review, so it ships as these PRs, each stopping
for review:

- **3a. The Worker, intake and the stack.** The real Worker with the Ticket
  and Capacity Durable Objects driving the step 1 machines; Sentry intake
  (alert and issue webhooks); the Alchemy stack on the Sentry Internal
  Cloudflare account with state in R2. Replaces `src/proto/`.
- **3b. The three agents** on pi-durable with the pi-env sandbox.
- **3c. The GitHub App**, branches, draft PRs, CI and merge handling.
- **3d. The Factory UI** in Effect UI.
- **3e. Scenarios, the Sentry emulator and tests 1 to 3**, ending with a real
  ticket on `SKILL-STUDIO-API-2`.

What 3a decided and found:

- **Account and URLs.** Stages deploy to the Sentry Internal Cloudflare
  account. `prod` serves at `https://factory.sentry.new` (the `sentry.new`
  zone is already in that account); a preview stage `pr-N` serves at
  `https://coding-factory-pr-N.sentry-internal.workers.dev`. The webhook URL
  comes from the fixed Worker name or domain, so the integration and the
  Worker don't depend on each other's deploy.
- **State in R2, without a Secrets Store.** `infra/r2-state.ts` gives
  Alchemy's bucket state backend an R2 client over the REST API, so no admin
  role is needed. The backend encrypts every object with
  `ALCHEMY_STATE_PASSPHRASE`. R2's REST API ignores `If-Match` and
  `If-None-Match`, so the backend reads before it writes; deploying each stage
  from one place at a time is the lock.
- **Per stage in Sentry:** a team (`factory` on `prod`, `factory-pr-N`
  otherwise) added to each watched project, one alertable internal
  integration subscribed to `issue` and `comment`, and one hand-off alert per
  watched project (Monitors and Alerts API, `POST /workflows/`) on the
  project's issue stream detector, with `first_seen_event` and
  `regression_event` triggers, "seen 3 times within an hour", and the
  integration as its action.
- **`event_alert` delivery, verified.** The alert's action delivers
  `event_alert` with `data.event.issue_id`, the numeric project id and
  `data.triggered_rule`, but no short ID, so a small Issue Inbox Durable
  Object per issue looks up the short ID (the ticket key) and passes the
  delivery to the Ticket. The "3 times" filter is checked as events arrive, so
  the alert fires on the third event of a new issue; a regression fires it
  again, alongside `issue.unresolved` with `substatus: "regressed"`. The
  delivery id is the `request-id` header.
- **The integration's token needs a person.** Creating an internal
  integration's token through the API returns 403 even with `org:write`, so a
  person creates it in the UI and the next deploy passes it in. Until then
  the stage reports setup "not ready" and drops webhooks. The client secret
  can read back as null later, so the stack keeps it in state and rotates it
  only when it has none.
- **Sentry's webhooks carry an unsampled trace.** The tasks that send them run
  at sample rate 0 and pass on `sentry-sampled=false`, so the webhook request
  had no spans. A `tracesSampler` samples that route itself
  (`webhook-ignores-unsampled-parent`, drafted upstream in
  `docs/system/drafts/sentry-webhooks-propagate-unsampled-trace.md`).
- **Sentry is one ticket source.** The Worker routes `/api/webhooks/<source>` to
  that source's `TicketSource` (`src/seams/ticket-source.ts`), and tickets
  claim, note and read their issue through the source named by their key, so
  the same ticket can follow the whole loop from another source. Step 6 adds
  [a Linear example](extensions/linear.ts) using `defineSource`.
- **Preview stages don't write to Sentry issues.** Only `prod` claims issues
  and posts notes; a preview stage logs what it would have done.
- **Checked live on `pr-44`:** assigning `CODING-FACTORY-FIXTURE-PROD-2` to
  `factory-pr-44` moved its ticket `none -> waiting -> triaging -> stuck`
  within a second, stopping at `gather_evidence` because the agents arrive in
  3b. Removing integrations needs `org:admin`. The prototype integration and
  the retired preview integrations and teams were removed on 2026-12-13.

What 3c decided and found:

- **The GitHub App has no webhook of its own.** An App has one webhook URL, but
  every stage needs deliveries, so Alchemy gives each stage a webhook on each
  repository its loops may change (`infra/github.ts`), with its own secret. A
  stage drops deliveries for another stage's branches.
- **The App is public and owned by a person** (`sergical`). Creating one in
  `getsentry` needs an org owner, and only a public App can be installed on an
  account other than its owner's. The factory acts only on the repositories in
  `factory.config.ts`.
- **The sandbox has no internet and no token.** Its container starts with
  internet off; requests to the git proxy and the npm registry go to a Worker
  entrypoint (`src/runtime/sandbox-egress.ts`), which adds the App's token and
  refuses a push to any ref but the ticket's branch. More hosts, from a
  repository's `.factory/`, are not read yet.
- **A push never overwrites a person's commit** on the ticket's branch: it uses
  a lease, and a refused push retries, then leaves the ticket `stuck`.
- **CI output is what checks report**, not the job log: reading logs needs the
  App's `actions` permission, which it doesn't have.
- **A rehearsal's pull request doesn't say `Fixes`,** so merging it doesn't
  resolve the issue in Sentry.

What 3d decided and found:

- **One operator per stage.** Register a confidential OAuth application in
  [Sentry Account Settings](https://sentry.io/settings/account/api/applications/).
  Sentry requires a browser session to register it. Its only redirect is the
  stage's callback at `/api/factory/callback`. Supply the client ID and secret
  with the operator ID on deploy. Retire the application with the stage. The Worker
  checks the user ID and selected organization, discards the OAuth token and
  signs an hour-long session for this origin. OAuth and setup requests stay
  outside the webhook tracing wrapper. Sign-in and the integration that works
  on issues have different credentials and lifetimes.
- **Live state.** Every five seconds the UI asks Capacity for limits and a
  page of ticket names, then reads the corresponding Ticket objects. Capacity
  saves one row per ticket in a list alongside the current counters, in the
  same transaction as each change. Older stages import the queue, grants
  and cancelled request IDs once. Repeated deliveries keep their place.
- **Project board.** The Effect UI board groups each page by who acts next.
  Paused tickets and pull requests with a confirmed GitHub number need the
  operator. A draft still being created stays in progress. Each Ticket saves
  up to 20 recent changes with its state. Older tickets start with an empty
  history. No prompts, hints or command errors go into the activity list.
- **Stuck tickets.** Resume and Ignore use the same transitions as reassignment
  and ignoring the issue. Both check the attempt and command sequence that the
  operator saw. A stale form cannot grant another budget or abandon a later stop.
