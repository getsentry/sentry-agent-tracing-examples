# Draft upstream issue: Python AI integrations: set `error.type` on failed `execute_tool` spans

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

When a tool fails, the `gen_ai.execute_tool` span gets error status but no `error.type` (sentry-sdk 3.1.0). Sentry's GenAI conventions require it on a failed tool span.

| Integration | Where |
| --- | --- |
| pydantic-ai | `pydantic_ai/spans/execute_tool.py`, for a tool that raises `ToolFailed` |
| OpenAI Agents | `openai_agents/spans/execute_tool.py`, which sets error status only when the result starts with `"An error occurred while running the tool"` |

The [Vercel AI](vercel-ai-tool-error-type.md) and [Flue](flue-tool-error-type.md) integrations have the same gap.

## Expected behavior

`error.type` is set to the exception's class name.
