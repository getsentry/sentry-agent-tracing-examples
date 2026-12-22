import { defineConfig } from "vitest/config";

import { workerDefines } from "./infra/definition.ts";

const live = process.env.FACTORY_LIVE_TESTS === "1";

export default defineConfig({
  define: workerDefines(),
  test: {
    include: live
      ? ["src/**/*.live.test.ts"]
      : ["src/**/*.test.ts", "infra/**/*.test.ts"],
    exclude: live ? [] : ["src/**/*.live.test.ts"],
    testTimeout: 60_000,
  },
});
