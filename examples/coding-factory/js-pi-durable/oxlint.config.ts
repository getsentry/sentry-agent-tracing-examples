import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

export default defineConfig({
  extends: [core],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "runs/**",
    "scenarios/fixture/**",
  ],
  jsPlugins: [
    {
      name: "quality",
      specifier: import.meta.resolve("@nkzw/oxlint-config/quality/index.js"),
    },
  ],
  options: { typeAware: true },
  overrides: [
    {
      files: ["**/*.test.ts"],
      rules: { "promise/prefer-await-to-then": "off" },
    },
  ],
  rules: {
    "jsdoc/require-param-description": "off",
    "jsdoc/require-returns-description": "off",
    "oxc/no-accumulating-spread": "error",
    "promise/prefer-await-to-then": "error",
    "quality/no-array-filter-map": "error",
    "quality/no-chained-type-assertions": "error",
    "quality/no-reduce-accumulator-copy": "error",
    "quality/no-reflect-apply": "error",
    "quality/no-reflect-get": "error",
    "quality/no-unknown-returns": "error",
    "quality/no-unknown-type-aliases": "error",
    "quality/no-widen-then-assert": "error",
    "typescript/promise-function-async": "off",
    "unicorn/no-useless-undefined": ["error", { checkArguments: true }],
    "unicorn/throw-new-error": "off",
  },
});
