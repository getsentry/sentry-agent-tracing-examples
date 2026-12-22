import { expect, test } from "vitest";

import { reviewPlan } from "./routine-plan.ts";

const ready = { type: "plan.phase", phase: "plan-ready" };
const row = (
  fqn: string,
  action: string,
  bindings: readonly { sid: string; action: string }[] = []
) => ({ type: "plan.resource.completed", fqn, action, bindings });
const output = (...events: readonly object[]) =>
  events.map((data) => JSON.stringify({ level: "info", data })).join("\n");

test("a new app version deploys on its own", () => {
  const plan = reviewPlan(
    output(
      row("FactoryTeam", "noop"),
      row("SandboxImage", "update"),
      row("Factory", "update", [
        { sid: "SANDBOX", action: "update" },
        { sid: "NEW_SETTING", action: "create" },
        { sid: "TICKET", action: "noop" },
      ]),
      ready
    )
  );
  expect(plan.changes).toHaveLength(4);
  expect(plan.needsPerson).toStrictEqual([]);
});

test.each([
  ["a Sentry or GitHub setup change", row("GitHubWebhooks", "update")],
  ["replacing the Worker", row("Factory", "replace")],
  [
    "removing storage from the Worker",
    row("Factory", "update", [{ sid: "TICKET", action: "delete" }]),
  ],
])("%s waits for a person", (_name, event) => {
  expect(reviewPlan(output(event, ready)).needsPerson).toHaveLength(1);
});

test("an unfinished plan is refused", () => {
  expect(() => reviewPlan(output(row("Factory", "update")))).toThrow(
    "did not finish"
  );
});
