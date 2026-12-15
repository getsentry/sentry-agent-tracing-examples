import { AgentObject } from "./agent-object.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export class FixerAgent extends AgentObject<"fixer"> {
  constructor(ctx: DurableObjectState, env: FactoryWorkerEnv) {
    super(ctx, env, "fixer");
  }
}
