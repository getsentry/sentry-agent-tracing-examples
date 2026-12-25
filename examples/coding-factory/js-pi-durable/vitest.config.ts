import { defineConfig } from "vitest/config";

import { workerDefines } from "./infra/definition.ts";

export default defineConfig({
  define: workerDefines(),
  test: {
    include: ["src/**/*.test.ts", "infra/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
