# Draft upstream issue: Let an app decide per request whether to record AI content

**Target repo:** `getsentry/sentry-php`, for use by `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)

## Summary

Apps with customers on zero-retention contracts must record prompts and replies for some requests and not for others. In PHP, `data_collection.gen_ai.inputs` and `.outputs` are fixed booleans for the whole process (sentry-laravel 4.31.0). JavaScript takes a function for each call since 11.15.0 (`recordInputs`, `recordOutputs`).

## Workaround required today

A `before_send_transaction` callback, also set as `before_send`, that knows the current customer and empties the content attributes of every span:

```php
foreach ($transaction->getSpans() as $span) {
    $span->setData(['gen_ai.input.messages' => null, 'gen_ai.output.messages' => null, /* ... */]);
}
```

`before_send` needs it because an error event copies the data of the span it happened in, prompt included, into `contexts.trace.data`.

The callback has to name every content attribute, so one that a later SDK version adds is sent until the app's list is updated. `Span` also has no way to remove an attribute, so the keys stay, with the value null.

## Expected behavior

`data_collection.gen_ai.inputs` and `.outputs` also accept a callable, called for each AI span.
