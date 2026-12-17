import {
  evidenceBundle,
  monitorOf,
  slimEvent,
} from "../src/adapters/sentry-evidence.ts";
import { triagerPrompt } from "../src/agents/roles.ts";
import { asTicketKey, asCommandId } from "../src/core/factory-types.ts";
import type { FactoryWorkerEnv } from "../src/runtime/worker-env.ts";

export { TriagerAgent } from "../src/worker.ts";

// Separate local namespace per configuration, separate pi conversation per task.
export default {
  async fetch(request: Request, env: Pick<FactoryWorkerEnv, "TRIAGER">) {
    const { id, title, prompt, repo, evidence } = await request.json<{
      id: string;
      title: string;
      prompt: string;
      repo: string;
      evidence: Record<string, unknown>;
    }>();
    const key = asTicketKey(`REPLAY-${id}`);
    const bundle = evidenceBundle({
      ticketKey: key,
      title,
      issueUrl: `https://example.invalid/${id}`,
      event: Array.isArray(evidence.entries) ? slimEvent(evidence) : null,
      monitor: monitorOf(evidence),
      traceId: undefined,
      logs: null,
    });
    const state = await env.TRIAGER.getByName(key).start({
      commandId: asCommandId(`${key}:a1:triager:1`),
      prompt: triagerPrompt({ evidence: bundle, repos: [repo], hint: prompt }),
    });
    return Response.json(state);
  },
};
