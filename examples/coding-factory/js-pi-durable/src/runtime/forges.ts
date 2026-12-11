// The code forges this Worker runs. Adding one (GitLab) means adding it here.
import type { CodeForge } from "../seams/code-forge.ts";
import { GitHubForge } from "./github-forge.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export function codeForgeNamed(env: FactoryWorkerEnv, name: string): CodeForge | undefined {
  return name === "github" ? new GitHubForge(env) : undefined;
}

/** The forge every ticket's code is on. */
export function codeForgeOf(env: FactoryWorkerEnv): CodeForge {
  return new GitHubForge(env);
}
