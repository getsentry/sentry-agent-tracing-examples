# Laravel AI: a failed tool span has no error type

> Evidence for the [tool error discussion](https://github.com/getsentry/sentry-javascript/discussions/27457). Not filed.

---

sentry-laravel 4.32.0 finishes the `gen_ai.execute_tool` span with `internal_error` when `laravel/ai` fires `ToolFailed` ([#1287](https://github.com/getsentry/sentry-laravel/pull/1287)). The event carries the exception, but the span has no `error.type`. So a query can count failed tools but can't group them by cause.

To see it, run the queue example from the repository root. The only gap left on the failed `CheckStock` span is `error.type`:

```bash
pnpm --dir tools/checker check background/laravel-ai-queue --scenario tool-failure
```

`handleToolFailedForTracing` in `AiIntegration.php` could set `error.type` to `$event->exception::class`, as the JavaScript SDK does for [Vercel AI tools](https://github.com/getsentry/sentry-javascript/pull/27601).
