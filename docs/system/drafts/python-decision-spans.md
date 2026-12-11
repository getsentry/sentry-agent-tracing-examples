# Draft upstream issue: Decision models: enable TypeSafe by default, and trace the other decision APIs

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

- `TypeSafeIntegration` is opt-in (sentry-sdk 3.1.0). It supports `typesafe-sdk` 0.7 and later but is missing from the list of integrations that turn themselves on. In JavaScript the same integration is on by default since 11.1.0. An app that installs `typesafe-sdk` gets no `gen_ai.decide` spans until someone finds the option.
- OpenAI's and Google's `decisions.create`, and pydantic-ai's decision models, produce no `gen_ai.decide` spans in Python. The JavaScript SDK covers the first two (11.8.0 and 11.14.0).

## Expected behavior

TypeSafe is auto-enabled when `typesafe-sdk` is installed, and the other decision APIs emit `gen_ai.decide`.
