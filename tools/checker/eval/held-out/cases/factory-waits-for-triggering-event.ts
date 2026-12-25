import { createHmac, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ---- The factory's Durable Objects on in-memory storage and a clock this file moves. ----
const root = path.resolve(process.argv[2] ?? ".");
const app = path.join(root, "examples/coding-factory/js-pi-durable");
const setupProblem = (message: string): never => {
  console.error(`CANNOT RUN: ${message}`);
  process.exit(2);
};
const failed = (message: string): never => {
  console.log(`FAIL: ${message}`);
  process.exit(1);
};
if (!existsSync(path.join(app, "node_modules/effect"))) {
  setupProblem(`install the packages in ${app} first`);
}
process.chdir(app);
process.on("unhandledRejection", (error) => setupProblem(String((error as Error)?.stack ?? error)));
process.on("uncaughtException", (error) => setupProblem(String(error?.stack ?? error)));

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      const source =
        "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    if (specifier === "#factory") {
      return { url: pathToFileURL(path.join(app, "reference.ts")).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const load = (file: string): Promise<any> => import(pathToFileURL(path.join(app, file)).href);
const fixture = (name: string): any =>
  JSON.parse(readFileSync(path.join(app, "src/adapters/fixtures", name), "utf-8"));

const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
const setClock = (iso: string) => {
  skew = Date.parse(iso) - realNow();
};

class Storage {
  data = new Map<string, unknown>();
  alarmAt: number | null = null;
  async get(key: string) {
    return structuredClone(this.data.get(key));
  }
  async put(key: string | Record<string, unknown>, value?: unknown) {
    const entries = typeof key === "string" ? [[key, value] as const] : Object.entries(key);
    for (const [name, item] of entries) this.data.set(name, structuredClone(item));
  }
  async delete(keys: string | string[]) {
    for (const key of [keys].flat()) this.data.delete(key);
  }
  async deleteAll() {
    this.data.clear();
  }
  async list({ prefix = "", start = "", end, reverse = false, limit = Infinity }: any = {}) {
    let keys = [...this.data.keys()]
      .filter((key) => key.startsWith(prefix) && key >= start && (end === undefined || key < end))
      .sort();
    if (reverse) keys = keys.reverse();
    return new Map(keys.slice(0, limit).map((key) => [key, structuredClone(this.data.get(key))]));
  }
  async getAlarm() {
    return this.alarmAt;
  }
  async setAlarm(at: number | Date) {
    this.alarmAt = Number(at);
  }
  async deleteAlarm() {
    this.alarmAt = null;
  }
  transaction<T>(run: (txn: Storage) => Promise<T>) {
    return run(this);
  }
}

interface Live {
  readonly object: any;
  readonly storage: Storage;
}
const objects: Live[] = [];
const waits: Promise<unknown>[] = [];
const env: Record<string, any> = {};
/** One object per name, called the way a Worker calls a Durable Object stub. */
const namespace = (make: (ctx: any) => any) => {
  const byName = new Map<string, Live>();
  return {
    getByName(name: string) {
      let live = byName.get(name);
      if (!live) {
        const storage = new Storage();
        const ctx = {
          id: { name },
          storage,
          waitUntil: (work: Promise<unknown>) => void waits.push(work),
          blockConcurrencyWhile: (run: () => Promise<unknown>) => run(),
        };
        live = { object: make(ctx), storage };
        byName.set(name, live);
        objects.push(live);
      }
      return live.object;
    },
    names: () => [...byName.keys()],
    storage: (name: string) => byName.get(name)?.storage,
  };
};
/** Fires every alarm due up to `until`, moving the clock to each one in turn. */
const runAlarms = async (until: number) => {
  for (let step = 0; step < 300; step += 1) {
    const next = objects
      .filter((live) => live.storage.alarmAt !== null)
      .sort((a, b) => a.storage.alarmAt! - b.storage.alarmAt!)[0];
    if (!next || next.storage.alarmAt! > until) {
      if (Date.now() < until) skew += until - Date.now();
      return;
    }
    if (next.storage.alarmAt! > Date.now()) skew += next.storage.alarmAt! - Date.now();
    next.storage.alarmAt = null;
    await next.object.alarm();
    await Promise.all(waits.splice(0));
  }
  setupProblem("the alarms never settled");
};
const minutes = (count: number) => count * 60_000;

const PROJECT = "coding-factory-fixture-prod";
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
Object.assign(env, {
  FACTORY_STAGE: "prod",
  FACTORY_TEAM_SLUG: "factory",
  FACTORY_ORIGIN: "https://factory.test",
  FACTORY_PROJECTS: JSON.stringify({ "4512575495143424": PROJECT }),
  SENTRY_API_BASE_URL: "https://sentry.test/api/0",
  SENTRY_INTERNAL_TOKEN: "offline",
  SENTRY_WEBHOOK_SECRET: "offline",
  GITHUB_API_BASE_URL: "https://github.test",
  GITHUB_APP_ID: "1",
  GITHUB_WEBHOOK_SECRET: "offline",
  GITHUB_APP_PRIVATE_KEY: key.export({ format: "pem", type: "pkcs1" }).toString(),
});
(globalThis as any).__FACTORY_PROGRAM__ = (await load("infra/definition.ts")).readFactory().program;

/** Signs a recorded Sentry delivery and posts it to the factory's webhook route handler. */
const deliverToSentryRoute = async (delivery: any, requestId = delivery.headers["request-id"]) => {
  const { SentryTicketSource } = await load("src/runtime/sentry-source.ts");
  const body = JSON.stringify(delivery.body);
  const response = await new SentryTicketSource(env).receiveWebhook(
    new Request("https://factory.test/api/webhooks/sentry", {
      method: "POST",
      body,
      headers: {
        "sentry-hook-signature": createHmac("sha256", "offline").update(body).digest("hex"),
        "sentry-hook-resource": delivery.headers["sentry-hook-resource"],
        "request-id": requestId,
      },
    })
  );
  if (response.status !== 204) failed(`the signed webhook was answered with HTTP ${response.status}`);
};
const unexpected: string[] = [];
const serve = (route: (url: URL, method: string, body: any) => unknown) => {
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const request = new Request(input, init);
    const text = await request.text();
    const url = new URL(request.url);
    const answer = route(url, request.method, text ? JSON.parse(text) : undefined);
    if (answer instanceof Response) return answer;
    if (answer === undefined) {
      unexpected.push(`${request.method} ${url.pathname}`);
      return new Response("unexpected request", { status: 400 });
    }
    return Response.json(answer);
  }) as typeof fetch;
};
// ---- The case. ----
// PR 85 (972ce0b). An issue the factory had already handled came back. Sentry delivered that
// regression while its "latest event" still pointed at the previous day's event. The factory read
// yesterday's logs, started triage on yesterday's trace, and showed that trace on the ticket.
// Expected: nothing is read or started for the new attempt until Sentry returns the event that
// caused the regression. Then triage starts once, with the new trace, and the ticket links to it.
const oldTrace = "a".repeat(32);
const newTrace = "b".repeat(32);
const firstSeen = "2026-12-10T05:05:42.661243Z";
const seenAgain = "2026-12-11T05:04:48.158379Z";
const alert = fixture("event-alert.json");
const resolved = fixture("issue-resolved.json");
const regressed = fixture("issue-regressed.json");
const recorded = regressed.body.data.issue;
// The recorded deliveries come from two issues; make them one, seen again a day later.
alert.body.data.event.issue_id = recorded.id;
alert.body.data.event.datetime = firstSeen;
recorded.lastSeen = seenAgain;
let status = "unresolved";
let onDayTwo = false;
let staleReads = 0;
const latest = (trace: string, dateCreated: string) => ({
  eventID: trace,
  title: recorded.title,
  dateCreated,
  platform: "javascript",
  entries: [],
  tags: [],
  contexts: { trace: { trace_id: trace } },
});
const issue = () => ({
  id: recorded.id,
  shortId: recorded.shortId,
  title: recorded.title,
  status,
  permalink: recorded.permalink,
  project: { slug: PROJECT },
});
const logTraces: string[] = [];
const prompts: string[] = [];
serve((url) => {
  if (url.pathname.endsWith("/events/latest/")) {
    if (!onDayTwo) return latest(oldTrace, firstSeen);
    staleReads += 1;
    return staleReads <= 2 ? latest(oldTrace, firstSeen) : latest(newTrace, seenAgain);
  }
  if (url.pathname.endsWith("/events/")) {
    logTraces.push(url.searchParams.get("query") ?? "");
    return { data: [{ message: "log line" }] };
  }
  if (url.pathname.includes("/shortids/")) return { group: issue() };
  if (url.pathname.includes("/teams/")) return { id: "2", slug: "factory" };
  if (url.pathname.endsWith("/comments/")) return [];
  if (url.pathname.includes("/issues/")) return issue();
  return undefined;
});
const { TicketObject } = await load("src/runtime/ticket-object.ts");
const { CapacityObject } = await load("src/runtime/capacity-object.ts");
const { IssueInboxObject } = await load("src/runtime/issue-inbox-object.ts");
env.TICKET = namespace((ctx) => new TicketObject(ctx, env));
env.CAPACITY = namespace((ctx) => new CapacityObject(ctx, env));
env.INBOX = namespace((ctx) => new IssueInboxObject(ctx, env));
env.SANDBOX = env.FIXER = env.REVIEWER = namespace(() => ({ stop: async () => undefined }));
env.TRIAGER = namespace(() => ({
  start: async ({ prompt }: any) => {
    prompts.push(prompt);
    return {
      status: "done",
      costMicros: 1000,
      result: { verdict: "report", summary: "Reported.", findings: "Reported." },
    };
  },
}));
const ticket = () => env.TICKET.getByName(recorded.shortId).view();

// Day one: the alert opens the ticket, the factory handles it, and a person resolves the issue.
setClock("2026-12-10T05:05:50Z");
await deliverToSentryRoute(alert);
await runAlarms(Date.now() + minutes(10));
if (prompts.length !== 1 || !prompts[0]!.includes(oldTrace)) {
  setupProblem(`the first attempt made ${prompts.length} triage runs; ticket is ${(await ticket()).state}`);
}
status = "resolved";
await deliverToSentryRoute(resolved);
await runAlarms(Date.now() + minutes(10));
if ((await ticket()).state !== "resolved") setupProblem(`the ticket is ${(await ticket()).state}, not resolved`);

// Day two: the regression is delivered before its event can be read.
prompts.length = 0;
logTraces.length = 0;
status = "unresolved";
onDayTwo = true;
setClock("2026-12-11T05:04:50Z");
await deliverToSentryRoute(regressed);
await runAlarms(Date.now() + minutes(10));

const view = await ticket();
if (prompts.some((prompt) => prompt.includes(oldTrace)) || logTraces.some((query) => query.includes(oldTrace))) {
  failed("triage of the regression used the previous day's event and trace, not the event that caused it");
}
if (unexpected.length) setupProblem(`requests this case does not answer: ${unexpected.join(", ")}`);
if (prompts.length !== 1 || !prompts[0]!.includes(newTrace)) {
  failed(`expected one triage run on the new trace, saw ${prompts.length} (ticket is ${view.state}, ${view.stuckReason ?? "no stop reason"})`);
}
if (view.meta.issueTraceId !== newTrace) failed(`the ticket links to trace ${view.meta.issueTraceId}`);
console.log("PASS: the factory waited for the event that caused the regression, then triaged it once");
process.exit(0);
