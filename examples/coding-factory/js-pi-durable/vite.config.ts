import path from "node:path";

import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { sentryCloudflareVitePlugin } from "@sentry/cloudflare/vite";
import { defineConfig, loadEnv } from "vite";

import factory, { hosting } from "./factory.config.ts";
import { workerDefines } from "./infra/definition.ts";

const repository = path.resolve(import.meta.dirname, "../../..");
// Read the shell first, then .env, as the deploy settings do.
const { SENTRY_UPLOAD_TOKEN: authToken } = loadEnv(
  "production",
  import.meta.dirname,
  "SENTRY_UPLOAD_TOKEN"
);

// Alchemy sets this for its own builds. Local and checker builds must not upload.
const deploying = process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED === "1";

export default defineConfig({
  define: workerDefines(),
  plugins: [
    sentryCloudflareVitePlugin(),
    sentryVitePlugin({
      org: factory.sentryOrg,
      project: hosting.telemetryProject,
      authToken,
      disable: !deploying,
      // The plugin only logs a failed upload by default. Stop the deploy instead.
      errorHandler: (error) => {
        throw error;
      },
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
