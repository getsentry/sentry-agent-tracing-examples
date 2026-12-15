import { AgentObject } from "./agent-object.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export class TriagerAgent extends AgentObject<"triager"> {
  constructor(ctx: DurableObjectState, env: FactoryWorkerEnv) {
    super(ctx, env, "triager");
  }
}
