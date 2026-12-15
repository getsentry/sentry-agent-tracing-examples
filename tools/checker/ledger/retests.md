# Retest released SDK fixes

Run `pnpm --dir tools/checker ledger watch` to read upstream status. Add `--retest` to run the same emulated checks as the [Monday job](../../../.github/workflows/upstream-watch.yml).

A merge alone never starts a test. The [watcher](../src/ledger/watch.ts) asks GitHub whether the highest stable tag among the latest 50 releases contains the fixing commit. Backports and cherry-picks can need a manual check.

For each eligible example the [runner](../src/ledger/retest.ts) copies only tracked files into a temporary folder. In that copy it removes the relevant expected failure or applies a reviewed [workaround removal patch](without/), installs the exact released SDK, checks the installed version and runs all emulated scenarios. The child process has a temporary home and receives only the executable path and CI mode. The folder, captures and dependency changes are discarded afterwards.

Every target check has to run at least once and pass wherever applicable. A failed setup, stale patch, missing check or failed scenario fails the job. Live-only examples, fixes without checks and workarounds without a patch stay manual. The report gives the steps. A passing result covers the SDK and the exercised app behavior. Verify hosted data and the deployed UI separately before changing the example or its ledger.

## Adding a fix

Link the fixing pull request in the example's ledger. For a workaround, put a unified diff relative to the example in `without/<row>/<example>/<entry-id>.patch`. Remove only that workaround. To follow a replacement outside the ledger, set `tracking` to the active pull request in [upstream.yaml](upstream.yaml) and record the old URL in `replaces`.

A `probe` in that file checks behavior outside the normal contract.

| Check | Required evidence |
| --- | --- |
| `current-instructions` | Each Pydantic AI model span carries exactly the one instruction sent with that request, including after a previous turn. |
| `function-id` | The MCP client's agent, model and tool spans all carry the explicit function ID. |
| `invalid-photo` | Laravel [rejects a GIF](invalid-photo.php) before HTTP. Sentry Local receives one failed classification span. |
