#!/usr/bin/env bash
# Runs a cell's live check with every credential fetched for it:
#   pnpm --dir tools/checker live <cell> [--scenario <name>] [--max-cost <usd>]
# An OPENROUTER_API_KEY, SENTRY_DSN or SENTRY_AUTH_TOKEN that is already set wins.
set -euo pipefail

# The 1Password Environment "Agent Tracing Examples" in the Sentry account. An ID is not a secret.
OP_ACCOUNT_URL=sentry.1password.com
OP_ENVIRONMENT_ID=aorges2f7xdq5iap7juiaaad4q
SENTRY_ORG=sentry-developer-experience

checker_dir=$(cd "$(dirname "$0")/.." && pwd)
repo_dir=$(cd "$checker_dir/../.." && pwd)

cell=${1:?usage: pnpm --dir tools/checker live <cell> [check options]}
cell=${cell%/}
[[ -f $repo_dir/$cell/example.yaml ]] || cell=examples/$cell
manifest=$repo_dir/$cell/example.yaml
[[ -f $manifest ]] || { echo "No example.yaml for cell \"$1\"" >&2; exit 1; }
shift

if [[ -z ${SENTRY_DSN:-} ]]; then
  project=$(sed -n 's/^sentry-project: *//p' "$manifest" | tr -d "\"'")
  [[ -n $project ]] || { echo "$manifest has no sentry-project" >&2; exit 1; }
  SENTRY_DSN=$(sentry dsn list "$SENTRY_ORG/$project" --json | jq -er '.data[0].dsn') ||
    { echo "No DSN for $SENTRY_ORG/$project. Is the sentry CLI logged in (sentry auth status)?" >&2; exit 1; }
  export SENTRY_DSN
fi
if [[ -z ${SENTRY_AUTH_TOKEN:-} ]]; then
  SENTRY_AUTH_TOKEN=$(sentry auth token | tail -1)
  export SENTRY_AUTH_TOKEN
fi

run=(node "$checker_dir/src/cli.ts" check "$cell" --mode live "$@")
if [[ -n ${OPENROUTER_API_KEY:-} ]]; then
  exec "${run[@]}"
fi
# Agent shells set a service account that can't see this Environment, so sign in through the 1Password app.
unset OP_SERVICE_ACCOUNT_TOKEN OP_TOKEN
exec op run --account "$OP_ACCOUNT_URL" --environment "$OP_ENVIRONMENT_ID" -- "${run[@]}"
