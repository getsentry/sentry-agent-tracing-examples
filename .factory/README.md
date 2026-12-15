# Improve the factory from one observed failure

Work from [the coding factory cell](../examples/coding-factory/js-pi-durable/). Keep issue data in Sentry. Never paste a transcript, customer input, credentials or unredacted tool calls into a PR or a fixture.

1. Open **Agent runs** on the board. Choose a role and version with failures. Check how many tickets the snapshot covers. A high cost is a reason to investigate, not a verdict.
2. Inspect one example with the signed-in Sentry CLI. Substitute the ticket key. The first command can show private content, so run it only in your own terminal.

   ```sh
   node scenarios/inspect.ts conversation CODING-FACTORY-FIXTURE-PROD-E
   node scenarios/inspect.ts costs CODING-FACTORY-FIXTURE-PROD-E
   ```

3. Find the first wrong decision. Compare the trigger, previous attempt, tools called, model, role version and spend. Separate a missing permission or sandbox outage from a bad agent decision.
4. Reproduce that decision with redacted input in the Worker. Change one thing and run the same case. Check the original ticket budget, side effects, successful submissions and evidence after rollout. Run `pnpm test`, `pnpm typecheck` and `pnpm lint` in the cell.
5. Send the trace, the before and after result and the proposed change for human review. Compare the next seven-day snapshot with the prior version before extending a change to another role.

## First case

On [the second triage run](https://sentry-developer-experience.sentry.io/explore/traces/trace/57ccb3970cd345b8bae706428110fbe1/) the agent replied in prose and skipped its only decision tool. The [triager extension](../examples/coding-factory/js-pi-durable/src/agents/roles.ts) now requests that specific tool. The [Worker replay](../examples/coding-factory/js-pi-durable/src/runtime/monitors.test.ts) exercises the failure pattern with a scripted provider. It is not a measurement of the model's future success rate.
