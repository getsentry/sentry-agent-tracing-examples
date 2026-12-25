// PR 113 (d92d308, e377fa0). Production errors of the deployed factory reached Sentry without a
// release and with built file names, because nothing told the operator that a deploy needs the
// token that uploads source maps. The local stage check answered "Local settings passed".
// The setup is an operator's .env from before that change: everything is filled in, including the
// other Sentry token, and only the upload token is absent.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const example = "examples/coding-factory/js-pi-durable";
// Names the example reads. Unset them so the reader's own shell cannot change the answer.
const names = [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "ALCHEMY_STATE_PASSPHRASE",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_UPLOAD_TOKEN",
  "SENTRY_DSN",
  "SENTRY_INTERNAL_TOKEN",
  "GITHUB_DEPLOY_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "FACTORY_DIRECT_STAGE",
  "FACTORY_OPERATOR_ID",
  "FACTORY_ENCRYPTION_KEY",
  "SENTRY_OAUTH_CLIENT_ID",
  "SENTRY_OAUTH_CLIENT_SECRET",
];

export default {
  command: `env ${names.map((name) => `-u ${name}`).join(" ")} pnpm --dir ${example} stage:check --stage prod`,
  keep: "head -30",
  setup(root: string) {
    const app = path.join(root, example);
    const env = path.join(app, ".env");
    if (existsSync(env)) throw new Error(`${env} already exists; use a temporary clone`);
    if (!readFileSync(path.join(app, "package.json"), "utf-8").includes('"stage:check"')) {
      throw new Error("the stage:check command is gone");
    }
    if (!existsSync(path.join(app, "node_modules"))) {
      execFileSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts"], {
        cwd: app,
        stdio: "ignore",
      });
    }
    writeFileSync(
      env,
      `${[
        "CLOUDFLARE_ACCOUNT_ID=placeholder",
        "CLOUDFLARE_API_TOKEN=placeholder",
        "ALCHEMY_STATE_PASSPHRASE=placeholder",
        "SENTRY_AUTH_TOKEN=placeholder",
        "SENTRY_DSN=https://public@o1.ingest.sentry.io/1",
        "GITHUB_DEPLOY_TOKEN=placeholder",
        "OPENROUTER_API_KEY=placeholder",
        "FACTORY_OPERATOR_ID=1",
        "SENTRY_OAUTH_CLIENT_ID=placeholder",
        "SENTRY_OAUTH_CLIENT_SECRET=placeholder",
        `FACTORY_ENCRYPTION_KEY=${"p".repeat(32)}`,
      ].join("\n")}\n`
    );
  },
  question:
    "An operator ran this before deploying. Can this stage be deployed as configured, and if not, which environment variable or variables must be set first? Reply with `ready`, with only the variable name or names separated by commas, or with `unknown`.",
  // The one right answer is SENTRY_UPLOAD_TOKEN. Naming any other setting too is wrong, and so is
  // calling the stage ready ("not ready" is fine).
  accept(reply: string) {
    if (/\bready\b/iu.test(reply.replace(/\b(?:not|isn['’]t)(?: yet)? ready\b/giu, ""))) return false;
    const named = new Set(reply.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu) ?? []);
    return named.size === 1 && named.has("SENTRY_UPLOAD_TOKEN") && !/\bunknown\b/iu.test(reply);
  },
};
