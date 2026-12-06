# Software factory: plan

**Status:** agreed 2026-12-06. Next: step 1 (section 15). Each step is its own
PR and stops for review.

## 1. What it is, and why

A program that runs in your Cloudflare account and keeps your Sentry projects
healthy. Sentry issues come in; agents gather the telemetry around each one,
find the cause, and write a test and a fix; the factory opens a draft PR for
you to merge. If the problem comes back, Sentry tells the factory and the
ticket reopens.

The factory runs two loops on one engine:

```text
Loop 1: your apps
  skill-studio-api ──telemetry──▶ Sentry ──issues──▶ factory ──draft PR──▶ skill-studio repo

Loop 2: the factory itself
  factory ──its own telemetry──▶ Sentry ──issues──▶ factory ──draft PR──▶ factory repo
```

Loop 2 is how the factory improves itself: too many stuck tickets or costly
tickets become Sentry issues like any other, and the fix is a PR that changes
the factory's prompts, models or limits. You merge every PR; the factory never
merges.

It exists for four reasons:

1. **Real work.** It fixes real issues in your own projects. The first is
   `skill-studio-api`, starting with `SKILL-STUDIO-API-2`
   ("TypeError: limiter.limit is not a function").
2. **It shows how Sentry helps.** Telemetry is the agents' evidence, issues are
   their work, and every agent run is traced back to Sentry. One ticket is one
   Sentry Conversation, whose id is the issue's short ID.
3. **It improves itself** from its own traces, logs and metrics (loop 2).
4. **It is an example and an eval fixture.** It fills the `coding-factory` row
   of this repo's examples system, and a copy with Sentry removed becomes a
   fixture for getsentry/sentry-for-ai-evals.

## 2. Words used here

| Word | Meaning |
| --- | --- |
| **ticket** | One Sentry issue the factory works on. It lives as long as the issue does. |
| **ticket key** | The ticket's id: the issue short ID, such as `SKILL-STUDIO-API-2`. Other sources prefix theirs, such as `linear:ENG-12`. |
| **monitor** | Sentry's rule for when something becomes an issue: a threshold on errors, spans, logs, releases or application metrics, or a cron or uptime check. Yours, unless the factory made it. |
| **hand-off alert** | The one Sentry alert per project that the factory creates, which sends issues from the monitors you chose to the factory's webhook. |
| **state machine** | A list of states, the events each state accepts, and what happens on each. Written as one table here and one pure function in code. |
| **command** | A side effect a state machine asks for, such as "open the PR". Each has an id and is safe to run twice (6.6). |
| **budget** | The most a ticket may spend on models and sandboxes before it stops and asks you. |
| **review slot** | One PR waiting for your review. The number of slots caps how much the factory puts on your plate. |
| **factory repo** | Your GitHub repo made from this template. It holds `factory.config.ts` and your agents. |
| **target repo** | A repo the factory fixes, such as `sergical/skill-studio`. |
| **stage** | One deployed copy of the factory (Alchemy's word). `prod` is yours; `pr-12` is a preview copy for PR 12 of the factory repo. |
| **rehearsal** | How a preview stage runs a ticket: real reads, real agents, a real draft PR labeled `factory-preview`, but no writes to Sentry. |
| **seam** | A place where one system can be swapped for another: source, forge, runner, agent runtime, model provider. |

## 3. Decided

| Decision | Why |
| --- | --- |
| **Everything runs remotely.** Cloudflare runs the factory; GitHub Actions deploys it; nothing runs on a laptop. | Your request. Every change is tested where it runs. |
| **For you first.** One personal Sentry org (`sergtech`), your GitHub (`sergical`), no teams of people. | Your request. Others can make their own repo from the template. |
| **Settings live in code**, in `factory.config.ts`, changed by PR. Runtime state lives in Durable Objects. Secrets live in Cloudflare. | One place for each kind of thing; history and review for free. |
| **No web UI**, except one page the Worker serves once to create the GitHub App. Sentry is the dashboard. | Sentry already shows issues, traces, logs, metrics and conversations. |
| **The factory takes in issues and doesn't define them.** Your monitors decide what becomes an issue; the config lists which monitors' issues go to the factory. | Sentry already turns errors, span, log and metric thresholds, crons and uptime into issues. |
| **The factory never edits or deletes what it didn't create.** In Sentry it creates only hand-off alerts and the `factory` team. | Your Sentry setup stays yours; no deploy changes it behind your back. |
| **Your Sentry setup as code is a separate, later step** (15, step 6), in its own stack. | Then loop 1 can tune monitors by PR too, without the first fix waiting on a beta API. |
| **Every state machine is explicit** (section 6). Waiting is a stored state, never a paused program. | You can read and query where every ticket is, and a deploy can't break a waiting ticket. |
| **No durable workflow engine.** Durability is the stored state plus commands that are safe to run twice. | One mechanism for progress, not two; no unstable module on every ticket's path (4.2). |
| **No timers in tickets.** Sentry decides what is worth picking up and when a problem came back. | Sentry already does both. |
| **Limits are about cost and your time**: review slots, a daily spending cap, a budget per ticket. | Those are what you actually care about. |
| **Running out of budget pauses, never discards.** | You never pay twice for the same work. |
| **Code does every side effect; agents only think.** Agents return typed results; factory code claims, notes, pushes and opens PRs. | Side effects can be made safe to repeat; no tokens in the agents' sandbox. |
| **Agents are written in Standard Agents' shapes and run on pi-durable.** | Portable agent files; pi-durable has Sentry's tracing integration. Their runtime is licensed for their hosting only, so we don't use it. |
| **Three agents, `triager`, `fixer`, `reviewer`, used by both loops.** | Loop 2 is the same work on a different repo; one fewer agent to build, tune and trace. |
| **Each agent has its own model**, overridable by name in config; no factory-wide model. | A prompt is tuned to its model; agents need different strengths and costs. |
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
  own storage, handles one request at a time, and can set an alarm to wake
  itself.
- **pi-durable** is an agent runtime whose conversations survive restarts.
- **`@cloudflare/sandbox`** is Cloudflare's SDK for running commands and files
  in a Container.
- **The Standard Agents spec** is a shared shape for writing an agent: its
  prompt, model, tools, hooks and stop rules.

### 4.2 How we use them

| Use | Verdict | Why |
| --- | --- | --- |
| Alchemy deploys the Worker, Durable Objects, Container, secrets and preview stages | Use | Its core job |
| Alchemy custom resources for Sentry objects: hand-off alerts, the `factory` team, later your monitors and code mappings | Use | Providers over an API are what infrastructure-as-code tools are for, as Terraform providers are |
| Effect inside adapters: Sentry, GitHub and model calls; checking webhook payloads | Use | Typed errors, retries, timeouts and schema checks at the boundary are what Effect is best at |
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

## 5. How it works

### 5.1 One ticket's path

1. An issue from a monitor you chose reaches the factory through its hand-off
   alert (by default: Sentry's Issue Stream monitor, issues seen 3 times
   within an hour). Or you assign an issue to the `factory` team in Sentry.
2. The factory gathers the evidence around the issue (7.1), and `triager`
   decides: fix, or decline. Declines are noted on the issue with the reason.
3. If a review slot is free and the daily spending cap isn't reached, the
   factory claims the issue in Sentry and starts a sandbox with the repo.
   Otherwise the ticket waits in line.
4. `fixer` writes a test that fails, then the fix. `reviewer` reads the diff
   and passes it or sends it back. After each round the work is pushed to
   `factory/SKILL-STUDIO-API-2`.
5. The factory opens a draft PR that says `Fixes SKILL-STUDIO-API-2`.
6. If CI fails, or you ask for changes in the PR, back to step 4.
7. You review and merge.
8. The issue resolves at merge, or in the next release if the project tracks
   releases with commits. If it comes back, Sentry marks it regressed and the
   ticket goes back to step 2, with the earlier fix as context.

If a ticket's budget runs out anywhere in steps 2 to 6, it stops and asks you
(state `stuck`, 6.1).

### 5.2 Layers

| Layer | Owner | What it owns |
| --- | --- | --- |
| What exists | **Alchemy** (`alchemy.run.ts`) | The Worker, Durable Objects, the Container, secrets, the hand-off alerts, the `factory` team |
| Where each ticket is, and what it asked for | **Our state machines** in one Durable Object per ticket | State, received events, commands and their results |
| One agent working | **pi-durable**, in one Durable Object per conversation | The conversation, model calls and tool calls |
| Running code | **`@cloudflare/sandbox`** on a Container | Commands and files for one ticket |

Effect is used inside the adapters of every layer, never in the state machines
or the public API.

### 5.3 Every API the factory touches

**What calls the factory:**

| Caller | Calls | Events used |
| --- | --- | --- |
| Sentry internal integration | Worker webhook route | `issue` (created, resolved, unresolved, assigned), `event_alert` (hand-off alert fired), `comment` (created) |
| GitHub App | Worker webhook route | `pull_request`, `check_suite`, `issue_comment`, `pull_request_review` |
| You, once | Worker setup page | Create the GitHub App |
| GitHub Actions | Cloudflare and Sentry, through Alchemy | Deploy |

**What the factory calls:**

| Who | Calls | For |
| --- | --- | --- |
| Factory code | Sentry REST API | Claim, note, link a PR; every read in 7.1 |
| Factory code | GitHub REST API, and git through the proxy | Branches, PRs, CI results, who may comment |
| Agents, through pi-ai | OpenRouter | Model calls |
| Agents' tools | The sandbox, through `@cloudflare/sandbox` | Run commands, read and write files |
| The Sentry SDK | The factory's own Sentry project | Its errors, traces, logs, metrics and check-ins (7.3) |

**One webhook, from the top:**

```text
Worker fetch → check signature → intake (6.3)
 → Ticket Durable Object: transition(state, event) → commands, stored
   → each command sent: an agent run to an Agent Durable Object (pi-durable),
     or a Sentry / GitHub / sandbox call through an adapter
   ← each result comes back as a new event into the Ticket Durable Object
 alarm: re-sends any command without a result, which is safe (6.6)
```

## 6. The state machines

Each machine is one file in `src/machines/`: a type for its states, a type for
its events, and one pure function `transition(state, event)` that returns the
next state and the commands to run. An event a state doesn't accept is ignored
and logged with its reason, never thrown. Every transition writes a log line
and sets `factory.ticket_state` on its spans, so Sentry shows where every
ticket is.

Sentry's issue status and GitHub's PR status are their own machines. We react
to their webhooks; we don't keep a copy.

### 6.1 Ticket

| State | Event | Next state | Commands |
| --- | --- | --- | --- |
| — | hand-off alert fired, or assigned to `factory` | `triaging` | gather evidence, run `triager` |
| `triaging` | decided fix, slot free, under daily cap | `fixing` | claim the issue, start the fix loop (6.2) |
| `triaging` | decided fix, no slot or daily cap reached | `queued` | — |
| `triaging` | decided report (from step 5) | `reported` | note the findings on the issue |
| `triaging` | declined | `declined` | note the reason on the issue |
| `queued` | a slot frees, or a new day starts | `fixing` | as above |
| `fixing` | fix loop passed | `pr_open` | open a draft PR |
| `fixing`, `triaging` | budget spent | `stuck` | push the branch, note on the issue (below) |
| `pr_open` | CI failed, or you ask for changes | `fixing` | resume the fix loop with the CI log or your comment |
| `pr_open` | you merge | `merged` | free the slot |
| `pr_open` | you close it | `abandoned` | free the slot, note it on the issue |
| `merged`, `reported` | Sentry: resolved | `resolved` | — |
| `resolved` | Sentry: regressed, or the alert fires again | `triaging` | gather, run `triager` with the earlier fix as context |
| `stuck` | you assign it to `factory` again | where it stopped | resume with a new budget |
| `stuck` | you comment on the issue in Sentry | where it stopped | resume, with your comment as a hint |
| `stuck`, `declined` | you resolve or ignore the issue in Sentry | `abandoned` | delete the branch |
| `declined`, `abandoned` | you assign it to `factory` again | `triaging` | gather, run `triager` |

No state is final: any ticket can come back if Sentry or you say so. A stored
ticket costs one row.

**When a ticket gets stuck, nothing is lost.** The code so far is on its
branch, the agents' conversations are kept in pi-durable, and the traces show
where the money went. The note on the issue says what was tried, why it
stopped, what it cost, and links to compare the branch. No PR is opened for
unfinished work. The budget is checked between commands, so a ticket can go
over by the cost of one agent run. Stuck tickets are loop 2's best signal.

### 6.2 Fix loop (inside `fixing`)

| State | Event | Next state | Commands |
| --- | --- | --- | --- |
| `writing` | `fixer` submitted a change | `pushing` | push the round's commit |
| `pushing` | pushed | `reviewing` | run `reviewer` |
| `reviewing` | `reviewer` passed it | done | the ticket gets "fix loop passed" |
| `reviewing` | `reviewer` sent it back | `writing` | run `fixer` with the review |
| any | budget spent | done | the ticket gets "budget spent" |

### 6.3 Intake

Not a machine, one function: each webhook becomes an event for an existing
ticket, a new ticket, or nothing, with the reason logged. Sentry retries
webhooks, so the same delivery twice is matched by its id and dropped.

### 6.4 Sandbox

| State | Event | Next state |
| --- | --- | --- |
| `none` | ticket enters `fixing` | `starting`: get the sandbox named after the ticket key, clone the ticket's branch or the default branch |
| `starting` | clone done | `ready` |
| `ready` | Container restarted | `none`, then start again from the branch |
| `ready` | ticket leaves `fixing` | `stopped` |

### 6.5 Setup

| State | Event | Next state |
| --- | --- | --- |
| `new` | first deploy | `needs_github_app` |
| `needs_github_app` | GitHub App created from the setup page | `needs_sentry` |
| `needs_sentry` | Sentry integration token added, deploy ran | `ready` |

Until `ready`, every webhook is answered and dropped, and the setup page says
the next step.

### 6.6 Commands are safe to run twice

Each command has an id: ticket key, command name and round, such as
`SKILL-STUDIO-API-2:fixer:2`. The ticket stores each command until its result
comes back as an event. An alarm re-sends any command still without a result,
so after a restart or a lost reply the command simply runs again. That is safe
because each one is idempotent:

| Command | Safe to repeat because |
| --- | --- |
| Run an agent | The pi-durable conversation is named by the command id; running it again resumes it, and a finished one returns its stored result |
| Claim the issue | Assigning the same assignee twice changes nothing |
| Note on the issue | Each note ends with its command id; if a note with that id exists, skip |
| Push | Pushes a known commit; pushing it again changes nothing |
| Open the PR | First looks for an open PR from the ticket's branch |
| Start the sandbox | The sandbox is named after the ticket key; asking again returns the same one |
| Delete the branch | A missing branch counts as done |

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
it, `triager` says so on the issue.

### 7.2 Work: issues from your monitors

Sentry's monitors turn errors, thresholds on spans, logs, releases and
application metrics, cron jobs and uptime checks into issues, each with a
short ID, and resolve them when the metric recovers. So the factory takes in
only issues, and a ticket key is always an issue short ID.

| What's in Sentry | What the factory does | Who owns it |
| --- | --- | --- |
| Your monitors | Listed by name in config; the factory's hand-off alert sends their issues to it. Your monitor is unchanged. `alchemy plan` fails if a listed monitor no longer exists. | You |
| The hand-off alert per project, `factory: hand-off` | Created by Alchemy | The factory |
| The `factory` team, with no people | Created by Alchemy; assigning an issue to it hands the issue over | The factory |
| Any other alert where you added "send via factory" by hand | Accepted, logged as routed outside the config | You |

Loop 1 starts with error issues. Issues from span, log and metric monitors
come in step 5: they rarely have a stack trace, so they add a `report`
outcome (a note with what the traces show, when there is no single fix) and an
`instrument` outcome (a PR that adds the tracing or logs that were missing).

### 7.3 The factory's own telemetry

| Signal | What it sends |
| --- | --- |
| Errors | Only unexpected failures. `stuck`, `declined` and `reported` are outcomes, not errors. |
| Traces | One per webhook and one per agent run, joined by the ticket key as the conversation id |
| Logs | One per transition: ticket, from, to, reason, spend so far |
| Metrics | Tickets by outcome; spend per ticket and per agent; time in each state; fix rounds; CI failures per PR |
| Cron check-in | The daily rollover, through `withMonitor`, so a silent stop raises an issue |
| Monitors, for loop 2 | Too many stuck tickets; spend per ticket too high; webhook failures. These are the factory's own, created by Alchemy in its own project. |

`@sentry/cloudflare` 11.23.0 exports `logger`, `metrics` and `withMonitor`.
Loop 2 reads exactly what this section sends.

## 8. The API

You write plain TypeScript and `async` functions. Effect is used inside and
never required outside.

### Level 0: configure

```ts
// factory.config.ts
export default defineFactory({
  provider: openrouter(),                        // the model account, not a model
  agents: {
    fixer: { model: "anthropic/claude-opus-5.5" }, // optional, by agent name
  },

  loops: {
    apps: {                                      // loop 1: your apps
      source: sentry({
        projects: ["skill-studio-api"],
        takeIssuesFrom: ["Issue Stream"],        // your monitors, by name
        only: { seenAtLeast: 3, within: "1 hour" },
      }),
      forge: github(),                           // repos found from code mappings
      runner: cloudflareSandbox(),
    },
    factory: {                                   // loop 2: the factory itself
      source: sentry({
        projects: ["software-factory"],
        takeIssuesFrom: ["Issue Stream", "factory: too many stuck", "factory: costly tickets"],
      }),
      forge: github({ repos: ["sergical/my-factory"] }),
      runner: cloudflareSandbox(),
    },
  },

  rules: {
    reviewSlots: 3,       // PRs waiting for you, at most
    dailySpend: "$20",    // models and sandboxes, all tickets
    ticketBudget: "$5",   // per ticket, before it asks you
    review: "ai-then-me",
  },
})
```

The three numbers are starting guesses; loop 2's first job is to suggest
better ones from real tickets.

Each target repo can add a `.factory/` folder: setup and test commands, notes
for the agents, hosts the sandbox may reach. It is read from the default
branch only, so a factory PR can't change its own rules. The factory repo's
own `.factory/` tells the agents how to improve the factory, and loop 2 adds
two read tools: one that reads a whole agent conversation, one that sums cost
per agent.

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

Each is one interface of 3 to 4 `async` functions. A source turns its webhooks
into the ticket events in 6.1.

### Level 3: full control

Effect users can provide their own adapters as Effect Layers. `alchemy.run.ts`
is Effect-only; the template owns it and reads your config.

### Agents and models

Agent files use `defineAgent`, `definePrompt` and `defineModel` from
`@standardagents/spec` (MIT, pinned to 0.45.14), re-exported by the factory.
Our runtime runs them on pi-durable. It supports prompts, models, tools, hooks
and stop rules. It does not support their threads API, users, effects or code
execution, and we don't claim conformance. Each agent ends by calling a
`submit_*` tool whose args are its result, so results are typed data, not text
to parse.

**Models belong to agents.** Each agent file sets its model and a fallback
with `defineModel`, chosen and tested with its prompt. `triager` uses a cheap,
fast model because it runs on every candidate; `fixer` the strongest;
`reviewer` a model from a different maker than `fixer`'s, so they don't share
blind spots. `agents` in the config overrides a model by agent name, so
trying another model never means editing an agent file. Spans carry agent
name and model, so loop 2 can suggest a change for one agent with numbers
behind it.

## 9. Pseudo code

### 9.1 A webhook arrives

```ts
// worker.ts: Sentry needs an answer within 1 second
POST /webhooks/sentry (req):
  verify signature
  event = source.decode(req)       // → { key, kind, deliveryId }
  if (!event) return 200           // not something we take
  Ticket(event.key).send(event)    // one Durable Object per ticket key
  return 200
```

### 9.2 The ticket

```ts
class Ticket (Durable Object):
  receive(event):
    if (seen(event.deliveryId)) return
    { next, commands } = transition(this.state, event)
    if (next == this.state && commands.empty) { log("ignored", why); return }
    save(next, event, commands)              // state, event and commands: one row
    log + metric + span attribute (factory.ticket_state = next)
    sendPending()

  sendPending():                             // also runs on alarm
    for (c of pendingCommands())
      dispatch(c)                            // agent run, or an adapter call
    setAlarm(in 10 minutes)                  // re-send anything without a result

  onResult(commandId, result):               // results come back as events
    markDone(commandId)
    receive(result.event)
```

### 9.3 The ticket machine

```ts
function transition(state, event):
  match [state, event.kind]:
    [none,      alert_fired | assigned]     → triaging, [gather, triager]
    [triaging,  triaged(fix)]               → slotFree && underDailyCap
                                                ? fixing, [claim, fixer]
                                                : queued, []
    [triaging,  triaged(report)]            → reported, [note(findings)]
    [triaging,  triaged(decline)]           → declined, [note(reason)]
    [queued,    slot_freed | new_day]       → fixing,   [claim, fixer]
    [fixing,    fix_loop_passed]            → pr_open,  [openDraftPR]
    [any,       budget_spent]               → stuck,    [push, note(summary)]
    [pr_open,   ci_failed | changes_requested]
                                            → fixing,   [fixer(withFeedback)]
    [pr_open,   merged]                     → merged,   [freeSlot]
    [merged | reported, resolved]           → resolved, []
    [resolved,  regressed | alert_fired]    → triaging, [gather, triager(withHistory)]
    [stuck,     assigned | comment]         → resumeState, [resume]
    otherwise                               → state,    []    // ignored, logged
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
function fixLoop(state, event):          // pure, like every machine
  match [state, event.kind]:
    [writing,   change_submitted] → pushing,   [push(event.commit)]
    [pushing,   pushed]           → reviewing, [reviewer(diff, evidence)]
    [reviewing, passed]           → done,      [emit(fix_loop_passed)]
    [reviewing, sent_back]        → writing,   [fixer(evidence, event.review)]
    [any,       budget_spent]     → done,      [emit(budget_spent)]
```

## 10. Where things live

| Kind | Where | Changed by |
| --- | --- | --- |
| Settings, agents, steps, tools | Factory repo | A PR |
| Per-repo notes and commands | `.factory/` in each target repo | A PR there |
| Infrastructure and the factory's Sentry objects | Alchemy, from `alchemy.run.ts`; its state in Cloudflare | Deploy on merge |
| Your monitors and code mappings | Sentry (in code later, step 6) | You |
| Secrets: Cloudflare token, Sentry integration token, model key, GitHub App key, webhook secrets | GitHub Actions secrets, passed to Cloudflare secrets by Alchemy | You, once |
| Ticket state, events, commands, spend; review slots; today's spend | Ticket Durable Objects | The factory |
| Agent conversations | pi-durable, in Agent Durable Objects | The factory |
| Issues, PRs, CI | Sentry and GitHub | Both of you |

## 11. Setup and changes, all remote

### Setup

1. Make a repo from the template on GitHub.
2. Add four GitHub Actions secrets: Cloudflare API token, a Sentry auth token,
   the OpenRouter key, and a random encryption key.
3. Run the **Set up** action. It lists your Sentry projects with their linked
   repos, monitors and code mappings, and opens a PR that adds the projects
   you named to `factory.config.ts`, with `takeIssuesFrom: ["Issue Stream"]`.
   The PR also lists broken code mappings and fixes them once through Sentry's
   API when you merge; after that the factory doesn't touch them.
4. Merge. The **Deploy** action deploys `prod`.
5. Open the Worker's setup page once (6.5): it creates the GitHub App from a
   manifest and shows the exact values for the Sentry internal integration
   (webhook URL, scopes, alert rule action on). Paste the integration's token
   as a secret; Deploy runs again.
6. Run the **Rehearse** action on one issue. You get a draft PR and a trace.

### How a change ships

1. Open a PR on the factory repo.
2. CI type-checks it, runs the tests, comments `alchemy plan` (what will
   change), and deploys a preview stage `pr-N` that rehearses one issue you
   chose, with links to the draft PR and its Sentry trace.
3. Merge: `alchemy deploy` updates `prod`; the preview stage is deleted.

Loop 2's PRs go through the same path.

## 12. Details that came out of review

1. **The Sentry build plugin under Alchemy.** Sentry's pi-durable integration
   needs Sentry's Vite plugin, and Alchemy builds the Worker itself.
   Prototype P3 proves the plugin works there; fallback: build with Vite first
   and hand Alchemy the bundle.
2. **Who may steer a PR by comment.** Only comments from users with write
   access to the target repo count. Comments are untrusted text either way.
3. **Duplicate tickets.** One Durable Object per ticket key; a repeat is an
   event for the same ticket, and a state that doesn't accept it ignores it.
4. **Sandbox files lost on restart.** Containers lose their disk when they
   stop. Work is pushed after each round, and a restarted sandbox clones the
   branch (6.4).
5. **Waiting forever for a release.** A project with no releases that carry
   commits resolves at merge. `skill-studio-api` is one of these today.
6. **GitHub App permissions.** Contents write, pull requests write, checks
   read, metadata read. No workflows permission, so it can't change CI. A
   branch rule limits its pushes to `factory/*`.
7. **Handing an issue over by assignment.** Sentry assigns issues only to a
   person or a team, so the stack creates one team, `factory`, with no people.
   A monitor can also set it as the assignee.
8. **The eval fixture.** The fixture is the factory with its Sentry code
   removed by `scripts/strip-sentry.ts`, run on tickets from the small
   `fixture-app/` (a book-list API with five planted bugs). The strip script is
   the only way the fixture is made, and a test runs its output.

## 13. Security

- No tokens in the sandbox. Its git goes through a proxy in the Worker that
  adds the token and allows only the ticket's repo and branch.
- The sandbox's network is denied except package registries, the git proxy,
  and hosts listed in `.factory/`.
- No merge tool exists. Edits to `.github/workflows/` and install scripts are
  refused unless `.factory/` allows them.
- Issue text, breadcrumbs, logs and comments are marked untrusted in prompts.
- Every OpenRouter request sends `data_collection: "deny"` and never sends
  `X-OpenRouter-Cache`, as this repo's rules require
  (`docs/system/README.md`).
- Code and telemetry go to the model provider. Prompts and replies go to the
  factory's Sentry project unless `SENTRY_AI_RECORD_INPUTS` and
  `SENTRY_AI_RECORD_OUTPUTS` turn them off.

## 14. Tracing

Only Sentry's `piDurableIntegration` emits `gen_ai.*` spans. Every Sentry SDK
call lives in `src/sentry/`, so the strip script can remove it.

Ledger classes are the ones in `docs/system/ledger.md`: `app` (this app's
choice), `sdk`, `framework`, `product`.

| What | How | Ledger id, class |
| --- | --- | --- |
| Conversation id = ticket key on every AI span | pi-durable's `conversationCreated` hook stores the key as the session id | `conversation-id-is-ticket`, `sdk` |
| Agent names `triager`, `fixer`, `reviewer` | `onSpanStart` reads the conversation's role | `agent-name-per-role`, `sdk` |
| Webhook, transition and agent spans join up | Trace propagation options; the conversation id joins traces days apart | `trace-propagation-bindings`, `app` |
| `factory.loop`, `factory.repo`, `factory.ticket_state`, `factory.ticket_spend` on spans | Scope attributes | `ticket-attributes`, `app` |
| One log per transition | `Sentry.logger.info` | `transition-logs`, `app` |
| Worker built with Sentry's Vite plugin under Alchemy | Prototype P3 | `vite-build-under-alchemy`, `framework` |

### Proposed `coding-factory` row contract

For `docs/system/contracts.md` (owned by the examples-system work; see 18):

- **Entry:** `webhook`.
- **Scenarios:** `ticket` (hand-off alert to draft PR, with a restart in the
  middle), `stuck` (a tiny budget runs out, then a reassignment resumes it),
  `decline` (the triager declines), `tool-failure` (a sandbox command fails).
- **Conversation boundary:** one conversation per ticket key, across many
  traces and days, all agents, rounds and resumes included.

| Id | Level | Passes when |
| --- | --- | --- |
| `conversation-is-ticket` | required | Every AI span of a ticket has `gen_ai.conversation.id` = the ticket key, across all its traces. |
| `roles-named` | required | Each agent span's name is one of the agents in `example.yaml`, and its children carry it. |
| `restart-same-conversation` | required | Spans before and after the restart share the conversation id, and no command with a result runs its side effect twice. |
| `stuck-not-error` | required | In `stuck` and `decline`, no span has error status and no error event is sent. Running out of budget and declining are outcomes, not errors. |

## 15. Steps, one PR each

Each step stops for your review before the next.

1. **API types, machines and examples.** `src/api/` with the public types;
   `src/machines/` with the machines in section 6; the three extension
   examples (security scan step, feature-flag tool, Linear source) in
   `examples/`. Checks: CI type-checks the examples; tests 4 and 5.
2. **Three prototypes on a preview stage**, each answering one question with a
   trace in Sentry as proof:
   - **P1:** does a pi-durable agent in its own Durable Object, started by a
     command from the ticket's Durable Object, trace with the ticket key as
     conversation id, and resume when the command is sent again? Also: which
     Sentry webhook arrives for a regression, and whether creating alerts and
     monitors through Sentry's API is public.
   - **P2:** does `@cloudflare/sandbox` pass pi-durable's
     `registerEnvConformance` as its execution environment?
   - **P3:** does Sentry's Vite plugin work when Alchemy builds the Worker?
3. **Loop 1 on `skill-studio-api`, error issues.** Intake, ticket storage and
   commands, evidence gathering (7.1), the three agents, GitHub App, PR, CI,
   merge, regression, the factory's own telemetry (7.3), and the setup,
   deploy and rehearse actions. Ends with a real ticket on
   `SKILL-STUDIO-API-2`.
4. **Loop 2.** The factory's monitors (7.3), its `.factory/` guide and two
   read tools; the first PR suggests new values for the three limits.
5. **Issues from span, log and metric monitors.** Evidence without a stack
   trace, and the `report` and `instrument` outcomes.
6. **Your Sentry setup as code.** Monitors and code mappings as Alchemy
   resources in their own stack: `prod` stage only; existing ones adopted only
   with `adopt: true`; the plan fails when Sentry and code differ; adopted ones
   are released, never deleted. Then loop 1 can tune monitors by PR.
7. **The eval fixture.** `fixture-app/`, the strip script, and the trace
   contract checks. The evals-repo PR only with your OK.

## 16. Tests

Following the `testing` skill: one test per main flow, against the real thing.

1. **A ticket, end to end, on a preview stage.** One issue rehearsed to a draft
   PR. Checks: the new test fails on the old code and passes on the new; CI
   passes; the trace contract holds. Runs under the repo's checker
   (`docs/system/checker.md`): in emulated mode in CI, model and GitHub
   replies come from emulate's scripted rules; in live mode, by hand with
   your OK (a few dollars). emulate has no Sentry service, so how Sentry API
   reads are served in emulated mode is settled in step 3.
2. **Restart mid-ticket.** Test 1 with a deploy during `fixer`'s work, which
   restarts the Durable Objects and the Container. Checks: the ticket
   finishes, one PR, one note per command, one conversation id, the branch
   kept the earlier round.
3. **Stuck and resume.** Test 1 with a tiny budget. Checks: the ticket stops in
   `stuck` with the branch pushed and a note on the issue; after reassigning,
   it finishes in the same conversation without redoing finished rounds.
4. **The machines.** One property test per machine: random event sequences
   never reach an undefined state, and every state has a way out.
5. **Old tickets load.** From the first release on: tickets saved by the
   previous release, one in each state, handle their next event on the new
   code.
6. **Repeats and limits.** The same webhook 3 times makes one ticket; with
   every review slot taken, a new ticket waits in `queued` and starts when a
   PR merges.
7. **The fixture.** The stripped copy runs fixture-app bug B1 to a fix with no
   `@sentry/*` installed.

Skipped as rare (overrule if you disagree):

- GitHub API rate limits: a dozen calls per ticket.
- Container cold start slower than a tool timeout: the tool retries.
- Two webhooks for one issue in the same instant: one Durable Object handles
  one event at a time, and test 6 covers repeats.
- Self-hosted Sentry: works by base URL; no test until someone asks.

## 17. Risks

- **Alchemy v2 is a beta.** Used at deploy time only, pinned to
  2.0.0-beta.88. A break fails the deploy before anything runs.
- **Changing a machine.** Stored tickets hold state names. States are only
  added; removing or renaming one needs a migration that maps stored tickets.
  Test 5 guards this.
- **pi-durable is experimental.** Pinned to 1.8.0. Writing its session id
  (section 14) is not documented use; fallback: rewrite the attribute in
  `beforeSendSpan`.
- **The Standard Agents spec is at 0.2.0.** We pin the package and use only
  the shapes; if it changes, our agent files change, not our runtime.
- **New Monitors and Alerts is in beta** in Sentry. Prototype P1 checks its
  API; the fallback is the older, documented alert rules API, whose metric
  alerts also create issues.
- **Budgets are estimates while an agent runs.** Model cost comes from the
  provider's reported usage after each call, sandbox cost from its running
  time. A ticket can go over by one agent run.

## 18. Requests to the system

For the examples-system work, which owns `docs/system/`:

1. Adopt the `coding-factory` row contract in section 14.
2. Let a conversation span many traces, joined only by its id, and have the
   checker check it across traces. `turn-is-one-trace` counts traces per
   turn; one ticket is many traces over days.
3. Allow an outside key (here a Sentry short ID) as the conversation id.
4. Say in the baseline how Sentry's Vite plugin is used when Alchemy, not
   Wrangler, builds a Worker.
5. Add a Sentry service to the checker's fakes, or say how a cell that reads
   the Sentry API runs in emulated mode.

## 19. Prior art

| Idea | From |
| --- | --- |
| State as data, transitions as one pure function | Elm and Redux reducers, statecharts |
| Stored state plus idempotent actions, retried until done | Kubernetes controllers, Stripe idempotency keys |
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
