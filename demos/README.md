# Agent demos

[agent-demos.sentry.new](https://agent-demos.sentry.new) lists examples that Sentry employees can run in the browser. The first is the [ticket router](https://agent-demos.sentry.new/ticket-router/), which runs [this example](../examples/classifier/js-ai-sdk-decide/). Send an email, read the reply and select **Open the trace in Sentry**.

![A finished run: the billing agent's reply, its score and a link to the trace](docs/ticket-router.png)

## How it works

1. The [page](web/ticket-router.tsx) sends the name of one of the [prepared emails](web/emails.json). Visitors can't write their own.
2. The [Worker](src/worker.ts) starts a trace and forwards the email to the example, which runs in a [container](ticket-router.Dockerfile). The container stops a few minutes after the last email, and the next email starts it again.
3. The example continues the same trace. Both send to the `classifier-js-ai-sdk-decide` project with the environment `demo`. A trace takes about a minute to appear.

The pages use [Scraps](https://github.com/getsentry/sentry/tree/master/static/packages/scraps), the design system of the Sentry app. Vite builds them, and Wrangler runs that build when it starts and when it deploys.

Okta sign-in comes from the Cloudflare Access application `agent-demos.sentry.new` in the Sentry Internal account. The Worker has no other public address. The Worker copies only the chosen email out of each request, so the visitor's details stay out of Sentry.

## Add a demo

One Worker serves every demo, so the Okta sign-in covers each new one.

1. Give the example a Dockerfile, a container and a Durable Object class in [wrangler.jsonc](wrangler.jsonc), and a route in the [Worker](src/worker.ts).
2. Add its page to [web](web/) and wrap it in the shared [page](web/page.tsx). Give it an `index.html` in its own folder, like [ticket-router](ticket-router/index.html), and add that file to [vite.config.ts](vite.config.ts).
3. Add it to the [list](web/demo-list.tsx). Copy the bar timings from a real trace into [recorded-runs.ts](web/recorded-runs.ts).

## Run it locally

You need Docker, Node.js 24 and pnpm. Create `demos/.dev.vars` with `OPENROUTER_API_KEY` and `SENTRY_DSN`, then run:

```sh
pnpm --dir demos install --frozen-lockfile
pnpm --dir demos dev
```

Each email makes paid model calls and sends a real trace. `pnpm --dir demos test` sends one with scripted model replies instead. It needs Google Chrome, and the checker installed: `pnpm --dir tools/checker install --frozen-lockfile`.

## Deploy

Sign in once with `npx wrangler auth create sentry` and choose the **Sentry Internal** account. Start Docker, then run:

```sh
pnpm --dir demos run deploy
```

Then send one email on the live page and open its trace. CI sends the same email, but with scripted model replies and no Sentry project.

The deploy keeps the stored secrets. To replace one, run `npx wrangler secret put OPENROUTER_API_KEY --profile sentry` from this folder.

The OpenRouter key has its own monthly spending limit, which covers the model calls. Cloudflare bills the container separately, at most about $20 a month if it never stopped.

If the app does not start, look for the error in the [Sentry project](https://sentry-developer-experience.sentry.io/issues/?project=4512584132526081&environment=demo).
