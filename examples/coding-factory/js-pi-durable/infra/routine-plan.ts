// Decides whether the deploy workflow may apply a plan on its own. It may update the app: the
// Worker and its sandbox image. Anything else needs a person, because the workflow has no access
// to change the Sentry and GitHub setup, and a removal can delete the tickets a Durable Object holds.
import { z } from "zod";

const record = z.object({
  data: z.looseObject({ type: z.string().optional() }),
});
const change = z.object({
  fqn: z.string(),
  action: z.string(),
  bindings: z.array(z.object({ sid: z.string(), action: z.string() })),
});

const isApp = (name: string) =>
  name === "SandboxImage" || name === "Factory" || name.startsWith("Factory/");

/** Reads `alchemy plan --log-format json` and returns what changes, and which changes need a person. */
export const reviewPlan = (output: string) => {
  const events = output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => record.parse(JSON.parse(line)).data);
  if (
    !events.some(
      ({ type, phase }) => type === "plan.phase" && phase === "plan-ready"
    )
  ) {
    throw new Error("The plan did not finish.");
  }
  const changes = events
    .filter(({ type }) => type === "plan.resource.completed")
    .flatMap((event) => {
      const { fqn, action, bindings } = change.parse(event);
      return [
        { name: fqn, action },
        ...bindings.map(({ sid, action: bindingAction }) => ({
          name: `${fqn}/${sid}`,
          action: bindingAction,
        })),
      ];
    })
    .filter(({ action }) => action !== "noop");
  return {
    changes,
    needsPerson: changes.filter(
      ({ name, action }) =>
        !isApp(name) || (action !== "create" && action !== "update")
    ),
  };
};
