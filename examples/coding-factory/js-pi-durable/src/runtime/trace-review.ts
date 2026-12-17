import { asTicketKey } from "../core/factory-types.ts";
import type { EvidenceBundle } from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { CommandContext } from "./commands.ts";
import { redirect } from "./sign-in.ts";
import {
  factoryConfig,
  sentryApiOf,
  stageOf,
  watchedProjectsOf,
} from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

// sentry-manual: operator-evidence
export const reviewProject = (env: FactoryWorkerEnv) => {
  const loop = factoryConfig.loops.factory;
  if (
    stageOf(env) !== "prod" ||
    loop?.reviewStoppedTickets !== true ||
    loop.source.kind !== "sentry"
  ) {
    return null;
  }
  const [project] = loop.source.projects;
  return hasText(project) && watchedProjectsOf(env).slugs.has(project)
    ? project
    : null;
};

export const requestReview = async (
  env: FactoryWorkerEnv,
  form: URLSearchParams
) => {
  const project = reviewProject(env);
  const ticket = form.get("ticket");
  const observation = form.get("observation")?.trim();
  if (
    !hasText(project) ||
    !hasText(ticket) ||
    ticket.length > 256 ||
    !hasText(observation) ||
    observation.length > 1000
  ) {
    return new Response(null, { status: 400 });
  }
  const runId = form.get("run");
  const { meta, attempt } = await env.TICKET.getByName(ticket).view();
  const run = meta.activity?.find(
    (entry) => entry.attempt === attempt && entry.run?.id === runId
  )?.run;
  const back = (notice: string) =>
    redirect(`/?${new URLSearchParams({ ticket, notice }).toString()}`);
  if (meta.loop !== "apps" || !run) {
    return back("changed");
  }
  const trace = await sentryApiOf(env).agentTrace(project, ticket, run);
  if (!trace) {
    return back("noTrace");
  }
  const key = asTicketKey(`trace:${trace.traceId}`);
  await env.TICKET.getByName(key).reviewTrace(project, {
    ticketKey: key,
    issueTitle: `Review the ${run.role} on ${ticket}`,
    issueUrl: trace.url,
    factoryReview: { observation },
    trace: { ...trace, ticket, run },
    latestEvent: null,
    logs: null,
    trend: null,
    suspectRelease: null,
    replay: null,
    missingSignals: [],
  });
  return redirect(`/?${new URLSearchParams({ ticket: key }).toString()}`);
};
// sentry-manual-end

// The review owns its notes and frozen evidence. It has no external issue to claim or resolve.
export const traceSource = (
  projectSlug: string,
  evidence: EvidenceBundle,
  saveNote: (body: string) => Promise<void>
): CommandContext["source"] => ({
  name: "trace",
  readIssue: () =>
    Promise.resolve({
      ticketKey: evidence.ticketKey,
      status: "unresolved",
      title: evidence.issueTitle,
      issueUrl: evidence.issueUrl,
      projectSlug,
    }),
  gatherEvidence: () => Promise.resolve(evidence),
  postNote: ({ body }) => saveNote(body),
  claimIssue: () => Promise.resolve(),
});
