import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    "runs/**",
    "tools/oxlint/anti-slop/**",
    "scenarios/fixture/**",
    "src/adapters/fixtures/**",
    "PRD.md",
    "*.yaml",
  ],
});
