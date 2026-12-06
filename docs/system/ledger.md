# The manual-instrumentation ledger

**Status:** draft, updated 2026-12-06.

Every Sentry-related line beyond the [baseline](baseline.md) carries a marker comment. The marker points to an entry in the cell's ledger, `sentry-manual.yaml`, which says what the line does, why it is needed, and who would have to act to remove it. A lint in CI fails on any unmarked Sentry line. A script adds up all ledgers into one table for the repo.

## The marker

```ts
Sentry.setConversationId(chatId); // sentry-manual: conversation-id
```

```python
# sentry-manual: agent-spans
with sentry_sdk.start_span(op="gen_ai.invoke_agent", name="invoke_agent billing-agent") as span:
    span.set_attribute("gen_ai.agent.name", "billing-agent")
    ...
```

- **Syntax:** `sentry-manual: <entry-id>` inside any comment: `//`, `#`, `/* */`, `{{-- --}}` or `<!-- -->`. The entry id is a kebab-case name local to the cell.
- **Trailing marker:** a marker at the end of a code line covers that line.
- **Marker on its own line:** covers the lines that follow, up to the first blank line. If the block must contain blank lines, end it with `sentry-manual-end`.
- **Several items on one block:** list the ids separated by commas: `sentry-manual: agent-spans, agent-name`.

## The ledger entry

```yaml
# examples/chat/python-pydantic-ai/sentry-manual.yaml
- id: conversation-id
  what: Sets the conversation id from the chat session id on every request.
  why: pydantic-ai has no conversation concept, so nothing tells the SDK which turns belong together.
  class: app
  owner: this-repo
  status: app-choice
  checks: [conversation-boundary]
  since: 2026-12-04

- id: conversation-on-errors
  what: Copies the conversation id onto the scope as a tag, so errors carry it.
  why: set_conversation_id only stamps gen_ai spans (sentry-python 3.0.2).
  class: sdk
  owner: sentry-python
  tracking: draft:docs/system/drafts/conversation-id-on-errors-and-logs.md
  status: worked-around
  checks: [errors-carry-conversation]
  since: 2026-12-04
```

| Field | Meaning |
| --- | --- |
| `id` | The name the markers use. |
| `what` | What the code does, in one sentence. |
| `why` | Why the cell needs it: what breaks without it. Cite the version and source for SDK or framework behavior. |
| `class` | Who could make this line unnecessary. See below. |
| `owner` | Who would act. Examples: `this-repo`, `sentry-javascript`, `sentry-python`, `sentry-laravel`, `sentry-php`, `sentry-go`, `sentry-rust`, `sentry-conventions`, `sentry-product`, or a framework repo such as `vercel/ai` or `withastro/flue`. |
| `tracking` | A link to the upstream issue or pull request. If none exists yet, `draft:<path>` to a draft in `docs/system/drafts/`. Nobody files an upstream issue without the repo owner's OK, because filing notifies maintainers. |
| `status` | See below. |
| `checks` | The contract checks this item makes pass, or that fail because of it. |
| `since` | The date the entry was written or last re-verified. |

### Classes

| Class | Meaning | Example |
| --- | --- | --- |
| `app` | A real choice this app makes, which a different app would make differently. It is not a gap. | What counts as one conversation in this app; business logs; spans around the app's own database. |
| `sdk` | The Sentry SDK should do this without app code. | Copying the conversation id onto errors and logs. |
| `framework` | The agent framework should expose or emit it. | A framework that gives subagents the lead agent's name. |
| `product` | A Sentry-wide decision about conventions, ingest or the UI. These entries also go on the decisions list. | `gen_ai.evaluate` versus `gen_ai.decide`; no retrieval span in the conventions. |

### Status

| Status | Meaning |
| --- | --- |
| `app-choice` | Class `app` only. Stays. |
| `worked-around` | A gap the cell covers with code. The check passes. |
| `visible` | A gap the cell leaves showing. There is no code, and the check is listed under `expected-failures` in `example.yaml`. The marker rule does not apply, because there is no line to mark. |
| `fixed-upstream` | The upstream fix has shipped. Remove the code and the entry. |
| `declined` | The upstream owner said no, for example an issue closed as not planned. The item stays until a product decision changes that. |
| `todo` | Still being written. Allowed while a cell is in progress, so the lint never blocks a showcase; none may remain when the cell's wave closes. |

## Work around a gap, or leave it visible?

Work around a gap only when, without the workaround, the view the row exists to show would be empty or wrong. Examples: a channel bot whose threads do not group into conversations, or a plain PHP app with no AI spans at all. Otherwise leave the gap visible. A visible gap is the honest baseline that an SDK team can use as its acceptance target, and the checker reports when an SDK release closes it.

## The lint: `pnpm --dir tools/checker ledger lint`

It fails when:

1. A line matches a Sentry pattern for its language, is outside the baseline, and has no marker.
2. A marker names an id that is not in the cell's ledger.
3. A ledger entry has no marker and is not `visible`.
4. An `expected-failures` entry in `example.yaml` does not point to a ledger entry with status `visible`.
5. A required field is missing, or `class`, `status` or `owner` has a value not listed on this page.

**Sentry patterns,** first version. Each column adds to this list when a new manual pattern turns up:

| Column | Patterns |
| --- | --- |
| `js` | `Sentry.` outside the baseline file and imports; `from "@sentry/` in files other than the baseline file; framework switches that exist only to feed Sentry: `experimental_telemetry`, `functionId`, `recordInputs`, `recordOutputs`, `onSpanStart`, `onSpanEnd` |
| `python` | `sentry_sdk` outside the init call and imports |
| `laravel` | `\Sentry\`, `SentrySdk`, `Sentry\Laravel\` outside baseline files; any line of `config/sentry.php` that differs from the file `sentry:publish` writes for the locked version; `SENTRY_*` keys in `.env.example` beyond the baseline ones |
| `php` | `\Sentry\`, `SentrySdk` outside the init call |
| `go` | `sentry.`, `sentryotlp.`, `sentryhttp.` outside the baseline block; OpenTelemetry attributes named `gen_ai.*` or `sentry.*` |
| `rust` | `sentry::` outside the init; `sentry.op` or `gen_ai.` fields in `tracing` spans |

The baseline is recognized by its files (the `baseline:` list in `example.yaml`, which for Next.js holds several files and for Laravel includes `config/sentry.php`) together with the option names the baseline allows. Inside that file, an option that is not in the allowed list needs a marker.

## The report: `pnpm --dir tools/checker ledger report`

It writes three generated files into this folder. They appear once the tool exists. CI fails if they are out of date.

- **`ledger-table.md`:** one row per cell. It has items and covered lines by class, the gap lines (classes `sdk`, `framework` and `product`), the app lines, the contract checks passed and expected to fail, the locked SDK version, and whether the baseline needed a framework hook.
- **`decisions.md`:** every `product` entry across all cells, grouped by question, with the cells it affects.
- **`metrics.csv`:** one row per (date, cell, SDK version) with the same numbers. A new row is added whenever a cell's locked SDK version changes, which gives the trend across SDK releases.

**Covered lines:** non-blank, non-comment lines under a marker. A line counts once, even if several entries cover it.

## Watching upstream

A weekly job reads each `tracking` link, read-only through `gh`. When the issue or pull request is closed or merged, it opens a pull request in this repo that sets the entry to re-verify. A `visible` gap needs no watcher: the weekly latest-versions run fails when its expected failure starts passing.
