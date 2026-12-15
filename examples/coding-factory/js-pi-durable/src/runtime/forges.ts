import { parseFactoryBranchName } from "../machines/command-id.ts";
import type { CodeForge } from "../seams/code-forge.ts";
import { GitHubForge } from "./github-forge.ts";
import { extensionContext, factoryConfig, stageOf } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export const codeForgeNamed = (
  env: FactoryWorkerEnv,
  name: string
): CodeForge | undefined => {
  if (name === "github") {
    return new GitHubForge(env);
  }
  for (const { forge } of Object.values(factoryConfig.loops)) {
    if (forge.kind !== "custom" || forge.name !== name) {
      continue;
    }
    const adapter = forge.connect(extensionContext(env));
    return {
      name,
      async receiveWebhook(request) {
        const delivery = await adapter.decode(request);
        if (delivery instanceof Response) {
          return delivery;
        }
        const branch = parseFactoryBranchName(delivery.branch);
        if (
          branch?.stage === stageOf(env) &&
          forge.repos.includes(delivery.repo)
        ) {
          await env.TICKET.getByName(branch.branchKey).receiveForge(
            delivery,
            name
          );
        }
        return new Response();
      },
      readPullRequest: (input) => adapter.readPullRequest(input),
      openDraftPullRequest: (input) => adapter.openDraftPullRequest(input),
      closePullRequest: (input) => adapter.closePullRequest(input),
      deleteBranch: (input) => adapter.deleteBranch(input),
    };
  }
  return undefined;
};
