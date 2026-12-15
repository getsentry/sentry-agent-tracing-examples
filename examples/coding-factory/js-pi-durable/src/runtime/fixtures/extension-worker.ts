// An operator's second loop, bundled only for the Worker test. No deployed credentials or network.
import { linear } from "../../../extensions/linear.ts";
import { securityScan } from "../../../extensions/security-scan.ts";
import {
  asDeliveryId,
  asUsdMicros,
  defineAgentRuntime,
  defineFactory,
  defineForge,
  defineRunner,
  on,
} from "../../factory.ts";
import worker from "../../worker.ts";
import { factoryConfig } from "../stage.ts";
import type { FactoryWorkerEnv } from "../worker-env.ts";

export { CapacityObject, TicketObject } from "../../worker.ts";

const repo = "example/catalog";
const key = "linear:ENG-12";
const clean = "c".repeat(40);
const commits = new Map<string, string>();
const charged = {
  status: "done",
  costMicros: asUsdMicros(5000),
} as const;
const lifecycle = {
  async stop() {},
  async collect() {
    return { finished: true, costMicros: charged.costMicros };
  },
};

const runtime = defineAgentRuntime(() => ({
  triager: {
    ...lifecycle,
    async start() {
      return {
        ...charged,
        result: {
          verdict: "fix",
          targetRepo: repo,
          summary: "Bounds",
          rootCauseHypothesis: "Off by one",
        },
      };
    },
  },
  fixer: {
    ...lifecycle,
    async start({ commandId, prompt }) {
      // Like pi, return the original result if this operation was already submitted.
      const commitSha =
        commits.get(commandId) ??
        (prompt.includes("use the keychain") ? clean : "b".repeat(40));
      commits.set(commandId, commitSha);
      return {
        ...charged,
        result: {
          outcome: "change_submitted",
          summary: "Fixed",
          testCommand: "test",
          commitSha,
        },
      };
    },
  },
  reviewer: {
    ...lifecycle,
    async start() {
      return {
        ...charged,
        result: {
          decision: "passed",
          summary: "OK",
          prTitle: "Bound the page",
          prSummary: "Bounds",
        },
      };
    },
  },
}));

const runner = defineRunner(() => ({
  async prepare() {
    return "a".repeat(40);
  },
  async patch(sha) {
    return sha === clean ? "+useKeychain()" : "+-----BEGIN PRIVATE KEY-----";
  },
  async push(sha) {
    return (
      await fetch("https://repo.test/push", { method: "POST", body: sha })
    ).ok;
  },
  async prepareReview() {},
  async stop() {},
}));

const forge = defineForge({
  name: "test-forge",
  repos: [repo],
  pullUrl: () => "https://repo.test/pull/7",
  connect: () => ({
    async decode(request) {
      return {
        kind: "pr_merged",
        branch: await request.text(),
        prNumber: 7,
        repo,
        deliveryId: asDeliveryId("merge"),
      };
    },
    async readPullRequest() {
      return { status: "none" };
    },
    async openDraftPullRequest({ branch }) {
      await fetch("https://repo.test/draft", { method: "POST", body: branch });
      return { prNumber: 7, prUrl: "https://repo.test/pull/7" };
    },
    async closePullRequest() {},
    async deleteBranch() {},
  }),
});

const notify = on("pr_open", "announce", async ({ id, prNumber, signal }) => {
  const result = await fetch("https://repo.test/notify", {
    method: "POST",
    body: JSON.stringify({ id, prNumber }),
    signal,
  });
  if (!result.ok) {
    throw new Error("Notification unavailable");
  }
});

Object.assign(
  factoryConfig,
  defineFactory({
    ...factoryConfig,
    extensionSecrets: ["LINEAR_SIGNING_SECRET", "LINEAR_API_KEY"],
    loops: {
      ...factoryConfig.loops,
      catalog: {
        source: linear("ENG", "operator"),
        forge,
        runner,
        runtime,
        afterFix: [securityScan],
        reactions: [notify],
      },
    },
  })
);

export default {
  async fetch(request, env, ctx) {
    const ticket = env.TICKET.getByName(key);
    const path = new URL(request.url).pathname;
    if (path === "/operations") {
      return Response.json([...commits.keys()]);
    }
    if (path === "/view") {
      return Response.json(await ticket.view());
    }
    if (path === "/resume") {
      return Response.json(
        await ticket.control({
          ticket: key,
          revision: (await ticket.view()).revision,
          action: "resume",
          hint: "use the keychain",
        })
      );
    }
    return worker.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<FactoryWorkerEnv>;
