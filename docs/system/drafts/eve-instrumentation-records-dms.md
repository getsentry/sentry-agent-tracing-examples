# Let Eve keep private prompts out of AI telemetry

> **Proposal** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> Intentional behavior. Ask for a documented choice that keeps usage and tool diagnostics.

---

[Eve’s production policy](https://eve.dev/docs/observability/instrumentation) records content for public audiences. [Sentry requests content for all audiences](https://github.com/getsentry/sentry-javascript/pull/26150) to preserve usage and tool errors. That choice also affects other AI SDK observers.

Can we respect Eve’s audience policy by default and keep usage and failures? Please document the trade-off and the separate HTTP body setting in the [setup guide](https://docs.sentry.io/platforms/javascript/guides/eve/).

<details>
<summary>Reproduce with synthetic Slack messages</summary>

In a disposable checkout of the [Eve example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve), replace `agent/instrumentation/sentry.ts` with the guide’s setup below before building. Use synthetic messages only.

```ts
// agent/instrumentation/sentry.ts, in an eve app with slackChannel()
import * as Sentry from "@sentry/node";
import { defineInstrumentation } from "eve/instrumentation";
export default defineInstrumentation(
  Sentry.eveInstrumentation({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 }),
);
```

Use the example with `@sentry/node` 11.24.0, `eve` 1.10.0 and `ai` 7.1.4. From the repository root with Node 24, run the synthetic two-turn conversation against emulated Slack and model endpoints. The checker starts Sentry Local. No Slack account is needed.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check examples/channel-bot/js-eve --scenario dm --mode emulated
```

The check for private test values (`seeded-values-absent`) should fail. In the capture, `jane.doe@example.com` appeared in AI messages and in the webhook body. Turning off HTTP bodies alone left the address in 12 AI spans.

Restore the example’s audience policy and body settings, rebuild and rerun. Neither test string appeared. All seven model calls retained usage. The example also applies the audience rule to a nested model call. Eve combines policies across observers. If another observer asks for content, the call can still include it.

</details>
