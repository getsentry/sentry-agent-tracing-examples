# Run your own coding factory

Start with one Sentry project, one GitHub repository and one operator. Assign a real issue to the Factory team. The Worker reads the evidence, asks a triager what to do and can open a tested draft through a fixer and an independent reviewer. You decide what to merge and deploy.

The [starter](factory.starter.ts) requires assignment for new tickets. It gives the stage one review slot, $5 per attempt and $10 per UTC day. Agent calls already in flight can exceed a limit. Set provider spending limits too. Anyone who can assign issues to the team can start paid work. Use a project with trusted members and protect your default branch.

## 1. Prepare the accounts

- **Cloudflare** — Enable Workers, Durable Objects, Containers and R2. Register a workers.dev subdomain and create an empty private R2 bucket for Alchemy state. Use a dedicated installation. The Worker name is `coding-factory-prod` and the Sentry team is `factory`. Check for existing names before using a shared account or organization. An existing team can gain access to the watched projects.
- **Sentry.io** — Have an application project reporting errors and a separate project for agent traces in the same organization. Copy the **agent project's** DSN. Check [Connected Repositories](OPERATING.md#find-the-source-file) for the application. The Factory will still triage if source mapping is missing.
- **GitHub.com** — Start with a small repository with working CI and a reproducible failure. The [sandbox](container/Dockerfile) has Git and Node 24. Its [network access](src/runtime/sandbox-egress.ts) covers Git for the selected repo and read-only public npm downloads. Private dependencies and other toolchains need a compatible runner. Keep deployment secrets out of the repository and restrict CI access for generated branches.
- **Models** — Use a dedicated OpenRouter key or [direct Anthropic and OpenAI keys](OPERATING.md#choose-the-model-accounts). The stage pays for model use. Sign-in controls the board. Review what issue evidence, logs, code and tool output your providers and Sentry can receive before connecting private projects.

## 2. Configure your fork

Use Node 24.2 or later, pnpm and Docker with Linux amd64 support. In a fresh fork of [the examples](https://github.com/getsentry/sentry-agent-tracing-examples), run the following once. The copy commands replace the reference deployment settings and create a local secrets file.

```sh
cd examples/coding-factory/js-pi-durable
pnpm install --frozen-lockfile
cp factory.starter.ts factory.config.ts
cp .env.example .env
```

Edit [factory.config.ts](factory.config.ts). Use the Cloudflare subdomain alone for `workersSubdomain`, the existing bucket name for `stateBucket` and the agent project slug for `telemetryProject`. Leave `productionDomain` empty for workers.dev, or use a hostname in an active Cloudflare zone on this account. Set `sentryOrg`, the application project slug and `owner/repository`. Keep `monitors` empty and `takeIssuesFrom: []` for the first run.

```sh
pnpm factory:check
pnpm stage:check --stage prod
```

The first command checks the [agent definitions and routes](OPERATING.md#define-the-factory). You can keep the defaults. To use a different definition, export `FACTORY_DIR` in the shell before checking, planning and deploying. The second command prints the exact OAuth return URL, webhook host, team, projects, repositories and budgets before listing missing settings. Expect a nonzero exit until you have filled them in. Check that every destination belongs to your installation.

## 3. Set the secrets

Use a secrets manager or the ignored local environment file. Follow [the variable list](.env.example). Keep the default API endpoints.

| Setting | Where it comes from |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Account with Workers and Containers deployment access, subdomain read and R2 object read/write. Custom domains also require zone read and permission to attach the hostname. |
| `ALCHEMY_STATE_PASSPHRASE` | Generate once with `openssl rand -hex 32`. Back it up with the state bucket. Keep it stable across deployments of both stacks. |
| `SENTRY_AUTH_TOKEN` | The deploying user's Sentry credential for project, team, integration and alert management. See [the scopes](.env.example). |
| `SENTRY_UPLOAD_TOKEN` | A Sentry [organization token](https://docs.sentry.io/account/auth-tokens/#organization-auth-tokens). The build uses it to name the release after the Git commit and upload source maps, so errors point to your source files. |
| `GITHUB_DEPLOY_TOKEN` | A repository administrator's token with webhook read/write on just the listed repositories. |
| `SENTRY_DSN`, `OPENROUTER_API_KEY` | The agent project DSN and the model account key for the default route. |
| `FACTORY_OPERATOR_ID` | Your numeric Sentry user ID. A signed-in Sentry CLI can read it with `sentry api https://sentry.io/api/0/users/me/`. |
| `SENTRY_OAUTH_CLIENT_ID`, `SENTRY_OAUTH_CLIENT_SECRET` | Register a **Confidential** app in [Sentry Account Settings](https://sentry.io/settings/account/api/applications/). Use the exact return URL from the check and save the secret immediately. |
| `FACTORY_ENCRYPTION_KEY` | Run `openssl rand -hex 32` again. Save this separate key per stage. Changing it makes saved setup credentials unreadable. |

Leave the GitHub App credentials and `SENTRY_INTERNAL_TOKEN` empty for the wizard. Alchemy supplies webhook signing secrets. The deployer's tokens stay outside the Worker. For a webhook-only installation, supply an installed GitHub App ID and PEM key plus an internal integration token and leave all three sign-in fields empty.

## 4. Plan, deploy and connect

```sh
pnpm typecheck
pnpm stage:check --stage prod
pnpm stage:plan --stage prod
```

The plan reads your remote configuration. It verifies ownership of the workers.dev subdomain or custom domain zone, compares the DSN project ID with the telemetry project and looks up watched projects. Review the team, integration, repository hooks and Worker. An assignment-only installation needs no hand-off alert and no monitor stack. Run only one deployment per stage at a time because the [R2 lock](infra/r2-state.ts) cannot exclude simultaneous writes.

```sh
pnpm stage:deploy --stage prod
```

1. Open the printed Worker URL and sign in with the configured Sentry account and organization.
2. Follow the wizard to create the [GitHub App](src/core/github-manifest.ts). Install it on the selected repositories only and verify access. It reads checks and metadata and can write contents and pull requests.
3. Open the stage's integration from the wizard and generate a token. Production needs `org:read`, `project:read`, `team:read`, `event:read` and `event:write`. Paste it once. The wizard rejects personal tokens and stores the credentials [encrypted](src/runtime/setup-object.ts).
4. Open `/api/health` on the Worker. Expect `{"stage":"prod","setup":"ready"}`. This reports credential presence. Deliveries before setup finishes are dropped. Test the actual permissions and model account with the next step.

## 5. Prove one ticket works

1. Reproduce a known application failure in a controlled project. Assign the unresolved Sentry issue to **#factory**. This spends real model credit and can post notes, push a branch and open a draft.
2. Open the card. Open **Issue trace** when available to see the request used in triage. **Agent traces** opens the model and tool calls for this ticket. For a fix, look for triage, a fixer run and independent review on the same ticket key. A report, a decline or an instrumentation request is a valid triage outcome. Investigate a stopped ticket before granting another budget with **Resume**.
3. Open the draft. Check the regression test on the original and fixed code, inspect CI and review the diff. A person merges and deploys. Verify the application request after rollout. A resolved issue alone cannot tell you whether the new version served the correct response.
4. For ongoing verification add a [release check](src/core/production.ts) to your loop using a critical operation your application actually emits. Set the environment and release to match production and the full GitHub merge SHA. Use the [example evaluator](reference.ts) to define which grouped span values mean success or failure. The [board follows the release](OPERATING.md#verify-a-production-fix) for up to 24 hours. The starter leaves this application-specific check off.
5. Once the first hand-off works, enable [automatic intake](OPERATING.md#hand-off-a-span-log-or-metric-monitor) with `takeIssuesFrom: ["Issue Stream"]` if desired. Review and deploy the plan again. The default filter requires three events in an hour. Restore `[]` and redeploy to stop new alert hand-offs. Already accepted tickets, assignments and regressions of existing tickets can still run.

For a rehearsal use a [separate preview](OPERATING.md#set-up-a-preview) with its own callback and read-only Sentry token. The [checker scenarios](README.md#scenarios) use the [reference configuration](reference.ts) and local services independently of your installation. They prove the workflow logic. Only a real ticket can prove your accounts and permissions.
