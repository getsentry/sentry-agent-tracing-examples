import { z } from "zod";

import { defineTool } from "../src/factory.ts";

// Expose only flags explicitly selected by the operator. The model cannot choose a URL or environment.
export function featureFlag(flags: Readonly<Record<string, boolean>>) {
  return defineTool({
    name: "read_feature_flag",
    description:
      "Read a feature flag from the configured snapshot. An unknown flag has no recorded value.",
    roles: ["fixer", "reviewer"],
    args: z.strictObject({ name: z.string().min(1) }),
    async execute({ name }) {
      if (!Object.hasOwn(flags, name)) {
        return "unknown";
      }
      return flags[name] ? "enabled" : "disabled";
    },
  });
}
