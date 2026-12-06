# vercel-labs/emulate as the CI stand-in for model APIs, Slack and GitHub

Checked 2026-12-05 by reading the source at commit `1f4a16c` (2026-12-04) of [vercel-labs/emulate](https://github.com/vercel-labs/emulate), Apache-2.0. Download count from the npm API, 2026-11-04 to 2026-12-03.

## What it is

- A set of local HTTP servers that copy the API of a real service and keep state. The app's own SDK talks to it over HTTP after a base-URL change. Nothing is patched inside the process.
- Services in the repo: `ai`, `apple`, `aws`, `clerk`, `github`, `google`, `linear`, `microsoft`, `mongoatlas`, `okta`, `resend`, `slack`, `stripe`, `twilio`, `vercel`, plus `core` and adapters for Next.js and Nuxt.
- `@emulators/ai` is at 0.15.0. It first shipped in 0.14.0 (2026-11-18).
- 3.64M npm downloads in the month to 2026-12-03 (from [`adoption.md`](adoption.md)'s fetch window).

## The AI service

| Question | Finding (source file) |
| --- | --- |
| Wire formats | OpenAI Chat Completions and Responses, Anthropic Messages, Gemini, the Vercel AI Gateway protocol, images, audio, ElevenLabs, video (`src/types.ts`) |
| Decision APIs | `openai-decisions`, `gemini-decisions`, `typesafe-systemone`, `openrouter-decisions`, `perplexity-decisions` (`src/types.ts`) |
| Embeddings | **Not served.** No route or format for them in `src/dispatch.ts` or `src/types.ts`. |
| Scripted replies | Rules matched in order; the first rule under its `times:` budget answers (`src/engine.ts:157`). Replies can be text, tool calls, structured output, decisions or errors. |
| Strict mode | With `strict: true`, a request no rule matches fails and the error prints a seed rule and a `PUT /_ai/rules` body to paste (`src/defaults.ts:711`). |
| Control endpoints | `GET /_ai/calls` (the recorded requests), `PUT /_ai/rules`, `POST /_ai/reset` (`src/dispatch.ts:281-295`) |
| Token usage | Always returned. Estimated as `ceil(characters / 4)` for input and output (`src/defaults.ts:625-638`), so usage is above 0. |

## Why it fits this repo

- It works for every language, because every provider SDK lets you change its base URL.
- Slack and GitHub are covered by the same tool, which a model-only recorder could not do.
- Scripted tool calls come in a fixed order, so a prompt with a timestamp in it does not break replay.

## Gaps and what we do

| Gap | Plan |
| --- | --- |
| Embeddings | A custom emulator in the checker (`defineEmulator`) that returns fixed vectors |
| Mistral's own API | Route the cell through OpenRouter, or a custom emulator |
| Vercel Board | Not in the `vercel` service. The Board cell is live-only. |
| OpenRouter-only request fields (`provider.zdr`, `data_collection`) | Accepted and ignored. The checker reads them back from `GET /_ai/calls`. |

## Risk

It is a Vercel Labs project, versioned 0.x. A breaking change in a minor version is possible. The checker pins it by exact version and the weekly `latest` job shows when an update breaks.
