# Agent demos

[agent-demos.sentry.new](https://agent-demos.sentry.new) lists examples that Sentry employees can run in the browser. Each one links to what it recorded in Sentry.

| Demo | Example | Try |
| --- | --- | --- |
| [Ticket router](https://agent-demos.sentry.new/ticket-router/) | [classifier/js-ai-sdk-decide](../examples/classifier/js-ai-sdk-decide/) | Send an email, then open its trace. |
| [Storefront](https://agent-demos.sentry.new/storefront) | [chat/js-ai-sdk](../examples/chat/js-ai-sdk/) | Ask for a hoodie, then for a refund of order 1029, which always fails. |

![The storefront's assistant after finding a hoodie, with a link to the chat in Sentry](docs/storefront.png)

## How it works

One [Worker](src/worker.ts) serves every demo. Each example runs in its own [container](src/example-app.ts), which stops a few minutes after the last visit. The next visit starts it again.

- **Ticket router.** The [page](web/ticket-router.tsx) sends the name of one of the [prepared emails](web/emails.json). The [Worker](src/ticket-router.ts) starts a trace, and the example continues it. Both send to the `classifier-js-ai-sdk-decide` project.
- **Storefront.** The [Worker](src/storefront.ts) passes requests to the example, which sends to the `storefront-commerce` project. Visitors can write anything, so each person gets 30 messages a day. The [Dockerfile](storefront.Dockerfile) holds the few changes the example needs to run under `/storefront`.

Both use the environment `demo`. New data takes about a minute to appear in Sentry.

The list and the ticket router page use [Scraps](https://github.com/getsentry/sentry/tree/master/static/packages/scraps), the design system of the Sentry app. Vite builds them, and Wrangler runs that build when it starts and when it deploys.

Okta sign-in comes from the Cloudflare Access application `agent-demos.sentry.new` in the Sentry Internal account. The Worker has no other public address. The Worker removes the visitor's sign-in, IP address and location before a request reaches an example, so they stay out of Sentry. The storefront records what people write to its assistant, and the chat says so. Its pages also report the browser and time zone, as Sentry's browser SDK always does.

## Add a demo

One Worker serves every demo, so the Okta sign-in covers each new one.

1. Give the example a Dockerfile, a container and a Durable Object class in [wrangler.jsonc](wrangler.jsonc), and a route in the [Worker](src/worker.ts). If visitors can write their own messages, limit them as the [storefront](src/storefront.ts) does.
2. If it has no page of its own, add one to [web](web/) and wrap it in the shared [page](web/page.tsx). Give it an `index.html` in its own folder, like [ticket-router](ticket-router/index.html), and add that file to [vite.config.ts](vite.config.ts).
3. Add it to the [list](web/demo-list.tsx).

## Run it locally

You need Docker, Node.js 24 and pnpm. Create `demos/.dev.vars` with `OPENROUTER_API_KEY` and `SENTRY_DSN`, then run:

```sh
pnpm --dir demos install --frozen-lockfile
pnpm --dir demos dev
```

Each email and chat message makes paid model calls and sends real traces. `pnpm --dir demos test` uses both demos with scripted model replies instead. It needs Google Chrome, and the checker installed: `pnpm --dir tools/checker install --frozen-lockfile`.

## Deploy

Sign in once with `npx wrangler auth create sentry` and choose the **Sentry Internal** account. Start Docker, then run:

```sh
pnpm --dir demos run deploy
```

Then use the demo you changed on the live site and open its trace. CI does the same, but with scripted model replies and no Sentry project.

The deploy keeps the stored secrets. To replace one, run `npx wrangler secret put OPENROUTER_API_KEY --profile sentry` from this folder.

The OpenRouter key has its own monthly spending limit, which covers the model calls. Cloudflare bills each container separately, at most about $20 a month if it never stopped.

If a demo does not start, look for the error in the [ticket router's Sentry project](https://sentry-developer-experience.sentry.io/issues/?project=4512584132526081&environment=demo).
