import path from "node:path";

import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { sentryCloudflareVitePlugin } from "@sentry/cloudflare/vite";
import { defineConfig, loadEnv } from "vite";

import factory, { hosting } from "./factory.config.ts";
import { workerDefines } from "./infra/definition.ts";
import { hasText } from "./src/core/text.ts";

const repository = path.resolve(import.meta.dirname, "../../..");
// Read the shell first, then .env, as the deploy settings do.
const { SENTRY_UPLOAD_TOKEN: uploadToken } = loadEnv(
  "production",
  import.meta.dirname,
  "SENTRY_UPLOAD_TOKEN"
);

export default defineConfig({
  define: workerDefines(),
  plugins: [
    sentryCloudflareVitePlugin(),
    // Deploys set the release and upload source maps. Other builds have no token and skip both.
    sentryVitePlugin({
      org: factory.sentryOrg,
      project: hosting.telemetryProject,
      authToken: uploadToken,
      disable: !hasText(uploadToken),
      sourcemaps: {
        // Name files as the repository does, so Sentry can link each frame to GitHub.
        rewriteSources: (source, _map, context) =>
          path.relative(
            repository,
            path.resolve(context?.mapDir ?? import.meta.dirname, source)
          ),
      },
    }),
  ],
});
