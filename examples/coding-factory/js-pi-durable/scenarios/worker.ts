import { featureFlag } from "../extensions/feature-flag.ts";
// Built only by the scenario command. These inspection routes are never deployed.
import { securityScan } from "../extensions/security-scan.ts";
import { roleInstructions } from "../src/agents/roles.ts";
import {
  SandboxObject as Sandbox,
  sandboxExec,
} from "../src/runtime/sandbox-object.ts";
import { factoryConfig } from "../src/runtime/stage.ts";
import type { FactoryWorkerEnv } from "../src/runtime/worker-env.ts";
import worker from "../src/worker.ts";

roleInstructions.reviewer +=
  "\nRun `sh check-regression.sh` in the review clone. It runs the proposed tests on the fix and on the original book list in a temporary copy. Check that the original fails for the reported reason.";

declare const WITH_EXTENSIONS: boolean;
if (WITH_EXTENSIONS) {
  Object.assign(factoryConfig, { tools: [featureFlag({ pagination: true })] });
  const { apps } = factoryConfig.loops;
  if (!apps) {
    throw new Error("The scenario requires the apps loop");
  }
  Object.assign(apps, { afterFix: [securityScan] });
}

export {
  TicketObject,
  CapacityObject,
  IssueInboxObject,
  SetupObject,
  TriagerAgent,
  FixerAgent,
  ReviewerAgent,
  SandboxEgress,
} from "../src/worker.ts";
export default {
  async fetch(request, env, ctx) {
    if (env.SCENARIO === "stuck") {
      Object.assign(factoryConfig.rules, { ticketBudget: "$0.001" });
    }
    const path = new URL(request.url).pathname;
    if (path === "/capacity") {
      return Response.json(await env.CAPACITY.getByName("capacity").view());
    }
    if (path.startsWith("/replay/")) {
      return Response.json(
        await env.TICKET.getByName(path.slice(8)).matchesReplay()
      );
    }
    if (path.startsWith("/activity/")) {
      const before = Number(new URL(request.url).searchParams.get("before"));
      return Response.json(
        await env.TICKET.getByName(path.slice(10)).activityBefore(before)
      );
    }
    if (path.startsWith("/ticket/")) {
      return Response.json(await env.TICKET.getByName(path.slice(8)).view());
    }
    return await worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<FactoryWorkerEnv & { SCENARIO: string }>;

// Only the container transport changes. The deployed checkout, push, review and
// pi tools all run against git and the pi-env daemon in the same sandbox image.
export class DockerSandbox extends Sandbox<
  FactoryWorkerEnv & { DOCKER: Fetcher }
> {
  get docker() {
    return this.env.DOCKER;
  }

  protected override async [sandboxExec](args: string[]) {
    const response = await this.docker.fetch("https://docker/exec", {
      method: "POST",
      body: JSON.stringify(args),
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    return await response.json<{ exitCode: number; output: string }>();
  }

  override async fetch(request: Request) {
    return await this.docker.fetch(request);
  }

  override async stop() {
    await this.docker.fetch("https://docker/stop", { method: "POST" });
  }
}
