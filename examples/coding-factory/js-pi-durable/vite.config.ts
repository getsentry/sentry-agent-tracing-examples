import { sentryCloudflareVitePlugin } from "@sentry/cloudflare/vite";
import { defineConfig } from "vite";

import { workerDefines } from "./infra/definition.ts";

export default defineConfig({
  define: workerDefines(),
  plugins: [sentryCloudflareVitePlugin()],
});
