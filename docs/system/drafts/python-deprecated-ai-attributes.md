# Draft upstream issue: Python AI integrations: write `gen_ai.input.messages` instead of `gen_ai.request.messages`

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

In sentry-sdk 3.1.0, several AI integrations write attributes that Sentry's conventions mark as deprecated, without their replacements:

| Written | Replacement | Seen in |
| --- | --- | --- |
| `gen_ai.request.messages` | `gen_ai.input.messages` | pydantic-ai, OpenAI Agents, OpenAI |
| `gen_ai.response.text` | `gen_ai.output.messages` | pydantic-ai (agent span), OpenAI Agents, OpenAI |
| `gen_ai.request.available_tools` | `gen_ai.tool.definitions` | pydantic-ai, OpenAI Agents |

Within pydantic-ai, `chat` spans already write `gen_ai.output.messages`, so one span mixes old and new names.

## Impact

- Sentry renames the first two on ingest (checked 2026-12-11), so the Conversations transcript still shows.
- Privacy code in an app does see the old names. A `before_send_span` that strips or masks `gen_ai.input.messages`, the documented name, silently misses the prompt.

## Expected behavior

The replacements are written, in the conventions' message format.
