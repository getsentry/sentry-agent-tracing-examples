import { featureFlag } from "../extensions/feature-flag.ts";
// Built only by the scenario command. These inspection routes are never deployed.
import { securityScan } from "../extensions/security-scan.ts";
import { factoryConfig } from "../src/runtime/stage.ts";
import type { FactoryWorkerEnv } from "../src/runtime/worker-env.ts";
import worker from "../src/worker.ts";

declare const WITH_EXTENSIONS: boolean;
if (WITH_EXTENSIONS) {
  Object.assign(factoryConfig, { tools: [featureFlag({ pagination: true })] });
  Object.assign(factoryConfig.loops.apps!, { afterFix: [securityScan] });
}

export * from "../src/worker.ts";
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
    return worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<FactoryWorkerEnv & { SCENARIO: string }>;

import {
  SandboxObject as Sandbox,
  sandboxExec,
} from "../src/runtime/sandbox-object.ts";

// Only the container transport changes. The deployed checkout, push, review and
// pi tools all run against git and the pi-env daemon in the same sandbox image.
export class DockerSandbox extends Sandbox {
  get docker() {
    return (this.env as FactoryWorkerEnv & { DOCKER: Fetcher }).DOCKER;
  }

  protected override async [sandboxExec](args: string[]) {
    const response = await this.docker.fetch("https://docker/exec", {
      method: "POST",
      body: JSON.stringify(args),
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    return response.json<{ exitCode: number; output: string }>();
  }

  override async fetch(request: Request) {
    return this.docker.fetch(request);
  }

  override async stop() {
    await this.docker.fetch("https://docker/stop", { method: "POST" });
  }
}
