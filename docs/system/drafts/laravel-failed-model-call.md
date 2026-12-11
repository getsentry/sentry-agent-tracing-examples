# When a `laravel/ai` agent run fails, its model-call spans have no prompt or reply

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-laravel 4.31.0 (same code on `master` and the `5.x` branch), laravel/ai 1.6.0; checked 2026-12-11

## Problem
When the model provider returns an error during a `laravel/ai` agent run, the failed run's `gen_ai.chat` spans have no `gen_ai.input.messages`, even with prompt recording on. The run that failed is the one a developer most needs to read. Only the parent `gen_ai.invoke_agent` span has the prompt. No existing issue found. Open PR [#1287](https://github.com/getsentry/sentry-laravel/pull/1287) fixes failed tool and embeddings spans in the same integration, not this.

## Steps to reproduce
```php
// config/sentry.php
'traces_sample_rate' => 1.0,
'data_collection' => ['gen_ai' => ['inputs' => true, 'outputs' => true]],

// a route; make the provider fail, e.g. an invalid API key or a 500 from a mock
Route::post('/ask', fn (Request $r) => ['reply' => (new SupportAssistant)->prompt($r->input('message'))->text]);
```
Call the route and open the failed transaction.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/laravel-ai

## Expected
The failed `gen_ai.chat` span has `gen_ai.input.messages` with the messages that were sent (for the first call, the user's prompt), set when the request goes out, and an error status.

## Actual
The `gen_ai.chat` span has an error status, model, provider and agent name, but no `gen_ai.input.messages`. If earlier model calls in the same run succeeded (say, before a tool call), their spans also have no input, output or token usage. The `gen_ai.invoke_agent` span has the prompt and `gen_ai.system_instructions`.

## Cause
Chat spans start in `handleHttpRequestSending` with no messages ([AiIntegration.php#L263-L310](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L263-L310)). Messages, outputs and usage are added only by `enrichChatSpansWithStepData()` ([#L541-L597](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L541-L597)), which is called only from `handleAgentPromptedForTracing` on success ([#L220](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L220)). `handleAgentFailedForTracing` ends the spans without it ([#L244-L261](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L244-L261)).

Related, not a sentry-laravel bug: if the first model call of a brand-new remembered chat (`continueOrStart(null, as: $user)`) fails, the turn has no `gen_ai.conversation.id`. laravel/ai's `RememberConversation` middleware creates a pending id but stores the conversation only after a step completes, so no conversation exists to report.

## Workaround
None for the prompt. For the conversation id, create the chat first (`ConversationStore::storeConversation()`) and `continue()` it, as the example does.

## Who it affects
Laravel apps using `laravel/ai` agents with tracing and `data_collection.gen_ai.inputs` on, whenever a model call fails (provider outages, rate limits, bad keys, timeouts).
