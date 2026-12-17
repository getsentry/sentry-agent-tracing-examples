# Sentry agent tracing examples

## Find or adapt an example

- **Choose by task and language** in the [catalog](README.md#choose-an-example). For an exact match, search the tracked manifests. For example, `git grep -l '^row: mcp$' -- 'examples/*/*/example.yaml' '*/example.yaml'` finds all MCP servers. Include top-level apps such as Mistral.
- **Before copying code**, read that example’s "How tracing works" and "Setup notes". Follow the source links and check installed SDK versions. In `example.yaml`, `baseline` names the setup files and `scenarios` lists the exercises.
- **While adapting**, reuse the target app's startup and privacy settings. Leave out scripted replies, test credentials, checker evidence and demo sampling rates. Some scenario files contain real server code alongside the test driver.
- **Verify locally** with the example's "Driving it" commands. Check a normal action, a failure and any private data the app must withhold. Report what you actually observed. [Hosted storage and the UI](tools/checker/outcomes.md) need separate evidence.

## Change this repository

Keep examples standalone. Minimize the Sentry code someone must copy. [Why these examples exist](docs/examples-prd.md).

- Adding or changing an example? Follow [Adding a cell](docs/system/README.md#adding-a-cell) and [coverage](docs/system/coverage.md). Use the locations below for the setup records and verification results in steps 8 and 10.
- Keep the example focused on a working setup. Explain the task, the code to copy, privacy choices and how to verify success and failure. Keep investigations, run history and SDK issue lists out of example guides.
- Mark instrumentation beyond the [baseline](docs/system/baseline.md) with `sentry-manual:`. Put its `entries` and any `expected-failures` in [the checker’s records](tools/checker/ledger/apps/) at `<example-id>.yaml`. See [how to verify an example](tools/checker/README.md#how-to-verify-an-example).
- Keep investigation notes and raw evidence in ignored `runs/`. The checker’s rules are visible to everyone with access to the repository.
- Unexpected result? Start with [the local setup check](tools/checker/README.md#reading-a-run), then the [checker guide](docs/system/checker.md).
- For [live verification](docs/system/checker.md#3-live-mode), run `pnpm --dir tools/checker live <cell>`. It fetches its own credentials. Don't ask for keys.
- The examples-system team owns [the rules](docs/system/README.md). Propose rule changes in the PR description.
- [Verify user impact](tools/checker/outcomes.md#before-asking-a-maintainer-to-act) before drafting SDK or framework issues in [drafts](docs/system/drafts/). Get the repo owner's OK before filing.

Keep `storefront-commerce`, `slack-agent-eve`, `github-harness-flue` and `slack-agent-eve-otel` as redirects. Leave `mistral-support` and `dashboards/` in place.
