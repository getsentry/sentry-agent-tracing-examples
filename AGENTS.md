# Sentry agent tracing examples

Keep each example standalone and minimize the Sentry code a user must copy. See [why](docs/examples-prd.md).

- When changing an example, follow [Adding a cell](docs/system/README.md#adding-a-cell). Pass each check before moving on.
- Mark instrumentation beyond the [baseline](docs/system/baseline.md) and [record why](docs/system/ledger.md).
- Start with [doctor](tools/checker/README.md#reading-a-run) for unexpected results. See the [checker guide](docs/system/checker.md).
- Run `pnpm --dir tools/checker live <cell>` for [live checks](docs/system/checker.md#3-live-mode). It fetches its own credentials. Don't ask for keys.
- Choose libraries, providers and models using [coverage](docs/system/coverage.md).
- The examples-system team owns [the rules](docs/system/README.md). Propose rule changes in the PR description.
- [Verify user impact](tools/checker/outcomes.md#before-asking-a-maintainer-to-act) before drafting SDK or framework issues in [drafts](docs/system/drafts/). Get the repo owner's OK before filing.

Keep `storefront-commerce`, `slack-agent-eve`, `github-harness-flue` and `slack-agent-eve-otel` as redirects. Leave `mistral-support` and `dashboards/` in place.
