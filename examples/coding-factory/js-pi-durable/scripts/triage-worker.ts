import book from "../src/adapters/fixtures/book-exception.json" with { type: "json" };
import monitor from "../src/adapters/fixtures/monitor.json" with { type: "json" };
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
      evidence: string;
    }>();
    const key = asTicketKey(`REPLAY-${id}`);
    const bundle = evidenceBundle({
      ticketKey: key,
      title,
      issueUrl: `https://example.invalid/${id}`,
      event: evidence === "book-exception" ? slimEvent(book) : null,
      monitor: evidence === "monitor" ? monitorOf(monitor) : undefined,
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
