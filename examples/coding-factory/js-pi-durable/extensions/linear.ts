import { z } from "zod";

import { hasText } from "../src/core/text.ts";
import {
  asDeliveryId,
  asTicketKey,
  defineSource,
  readLimited,
  SourceCallError,
  validWebhookSignature,
} from "../src/factory.ts";
import type { ExtensionContext, SourceIssue } from "../src/factory.ts";

const delivery = z.object({
  type: z.literal("Issue"),
  action: z.enum(["create", "update"]),
  webhookTimestamp: z.number(),
  data: z.object({ id: z.string() }),
  updatedFrom: z.record(z.string(), z.unknown()).optional(),
});

const issue = z.object({
  identifier: z.string(),
  title: z.string(),
  url: z.url({ protocol: /^https$/u }),
  description: z.string().nullable(),
  team: z.object({ key: z.string() }),
  state: z.object({ type: z.string() }),
  assignee: z.object({ id: z.string() }).nullable(),
});

// Linear accepts either the issue UUID from the delivery or an identifier such as ENG-12.
const read = async (context: ExtensionContext, id: string) => {
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: {
      Authorization: context.secret("LINEAR_API_KEY"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: `query FactoryIssue($id: String!) {
        issue(id: $id) { identifier title description url team { key } state { type } assignee { id } }
      }`,
      variables: { id },
    }),
  });
  if (response.status === 401 || response.status === 403) {
    throw new SourceCallError(
      "needs_you",
      "Check the Linear API key and team access."
    );
  }
  if (!response.ok) {
    throw new SourceCallError("retryable", "Linear issue read failed.");
  }
  const result = z
    .object({ data: z.object({ issue }), errors: z.tuple([]).optional() })
    .safeParse(await response.json());
  if (!result.success) {
    throw new SourceCallError("retryable", "Could not read the Linear issue.");
  }
  const item = result.data.data.issue;
  const issueStatus = () => {
    if (item.state.type === "completed") {
      return "resolved";
    }
    if (item.state.type === "canceled") {
      return "ignored";
    }
    return "unresolved";
  };
  const snapshot: SourceIssue = {
    ticketKey: asTicketKey(`linear:${item.identifier}`),
    projectSlug: item.team.key,
    title: item.title,
    issueUrl: item.url,
    status: issueStatus(),
  };
  return { snapshot, item };
};

/** Read-only. Assign an issue to the selected Linear user to request a fix. */
export const linear = (team: string, assigneeId: string) =>
  defineSource({
    name: "linear",
    projects: [team],
    connect(context) {
      const current = async (key: string) => {
        const result = await read(context, key.slice("linear:".length));
        if (
          result.snapshot.projectSlug !== team ||
          result.snapshot.ticketKey !== key
        ) {
          throw new SourceCallError(
            "needs_you",
            "The issue moved out of the configured Linear team."
          );
        }
        return result;
      };
      return {
        async decode(request) {
          const bytes = await readLimited(request, 1024 * 1024);
          if (!bytes) {
            return new Response(null, { status: 413 });
          }
          const signature = request.headers.get("Linear-Signature") ?? "";
          if (
            !(await validWebhookSignature(
              bytes,
              signature,
              context.secret("LINEAR_SIGNING_SECRET")
            ))
          ) {
            return new Response(null, { status: 401 });
          }
          const parsed = delivery.safeParse(
            JSON.parse(new TextDecoder().decode(bytes))
          );
          if (!parsed.success) {
            return new Response();
          }
          const event = parsed.data;
          const id = request.headers.get("Linear-Delivery");
          if (
            !hasText(id) ||
            Math.abs(Date.now() - event.webhookTimestamp) > 60_000
          ) {
            return new Response(null, { status: 400 });
          }
          const changed = event.updatedFrom ?? {};
          if (
            event.action === "update" &&
            !("assigneeId" in changed || "stateId" in changed)
          ) {
            return new Response();
          }
          const { snapshot, item } = await read(context, event.data.id);
          if (snapshot.projectSlug !== team) {
            return new Response();
          }
          const common = {
            ticketKey: snapshot.ticketKey,
            projectSlug: team,
            deliveryId: asDeliveryId(id),
          };
          if (snapshot.status === "resolved") {
            return { ...common, kind: "issue_resolved" };
          }
          if (snapshot.status === "ignored") {
            return { ...common, kind: "issue_ignored" };
          }
          if (
            item.assignee?.id !== assigneeId ||
            (event.action === "update" && !("assigneeId" in changed))
          ) {
            return new Response();
          }
          return {
            ...common,
            kind: "handed_off",
            handedOffBy: "Linear assignment",
            routedOutsideConfig: false,
            title: snapshot.title,
            issueUrl: snapshot.issueUrl,
          };
        },
        async readIssue(key) {
          const { snapshot } = await current(key);
          return snapshot;
        },
        async gatherEvidence(key) {
          const { snapshot, item } = await current(key);
          return {
            ticketKey: key,
            issueTitle: snapshot.title,
            issueUrl: snapshot.issueUrl,
            latestEvent: { description: item.description },
            trace: null,
            logs: null,
            trend: null,
            suspectRelease: null,
            replay: null,
            missingSignals: ["trace", "logs", "trend", "release", "replay"],
          };
        },
        // Assignment is the hand-off. This example leaves status, ownership and comments to people.
        claimIssue: () => Promise.resolve(),
        postNote: () => Promise.resolve(),
      };
    },
  });
