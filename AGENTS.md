# Sentry agent tracing examples

Example AI-agent apps, one per agent type and language, that show how Sentry traces them with as little Sentry code as possible. The rules live in [`docs/system/`](docs/system/README.md); the reasons live in [`docs/examples-prd.md`](docs/examples-prd.md).

- **Adding or changing an example** under `examples/`: follow [Adding a cell](docs/system/README.md#adding-a-cell). Each step ends on a check; move on only when it is green.
- **Writing Sentry code beyond the baseline** ([`baseline.md`](docs/system/baseline.md)): mark the line and write its ledger entry ([`ledger.md`](docs/system/ledger.md)). The lint fails on an unmarked line.
- **Running or reading a check:** [`checker.md`](docs/system/checker.md). Start with `doctor` when a result looks wrong.
- **Running live:** `pnpm --dir tools/checker live <cell>`. It fetches the OpenRouter key and the Sentry credentials itself; don't ask for them ([where they come from](docs/system/checker.md#3-live-mode)).
- **Picking a library, provider or model:** [`coverage.md`](docs/system/coverage.md).
- **A rule in `docs/system/` looks wrong:** propose the change in your pull request description. The examples-system work owns that folder.
- **Upstream issues** (getsentry/*, framework repos): draft them under `docs/system/drafts/`. Filing one notifies maintainers, so it waits for the repo owner's OK.

The old demo folders `storefront-commerce`, `slack-agent-eve` and `github-harness-flue` are being moved into `examples/`, and `slack-agent-eve-otel` is being retired. `mistral-support` and `dashboards/` stay where they are.
