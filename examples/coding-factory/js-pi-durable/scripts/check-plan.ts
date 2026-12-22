import { readFileSync } from "node:fs";

import { reviewPlan } from "../infra/routine-plan.ts";

const [file] = process.argv.slice(2);
if (file === undefined) {
  throw new Error("Pass the output of stage:plan --log-format json.");
}
const { changes, needsPerson } = reviewPlan(readFileSync(file, "utf-8"));
for (const { name, action } of changes) {
  console.log(`${action.padEnd(8)} ${name}`);
}
if (needsPerson.length) {
  console.error(
    `Stopped before deploying. A person must review and apply: ${needsPerson.map(({ name, action }) => `${action} ${name}`).join(", ")}. See "Deploy production" in OPERATING.md.`
  );
  process.exitCode = 1;
}
