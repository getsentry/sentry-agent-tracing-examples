import { AgentObject } from "./agent-object.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export class ReviewerAgent extends AgentObject<"reviewer"> {
  constructor(ctx: DurableObjectState, env: FactoryWorkerEnv) {
    super(ctx, env, "reviewer");
  }
}
