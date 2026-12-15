// Plays one scenario through Mealbot's real entry point: a person posts in
// Slack, a signed event reaches /eve/v1/slack, and the bot answers in the
// thread. Three ways to play the person:
//   - emulated (SLACK_API_BASE_URL set): the checker's @emulators/slack, seeded
//     from the `slack:` block of emulate.yaml, posts and delivers the event.
//   - user token (SLACK_USER_TOKEN): a real person's token posts, and real
//     Slack delivers the event to a public URL (a tunnel to EVE_PORT).
//   - bot relay (neither): the bot posts each person's message itself, labelled,
//     and this script delivers the matching Slack event to eve, signed with a
//     secret it picks. Real Slack's event delivery is not exercised.
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const cellDir = path.resolve(import.meta.dirname, "..");
const slackBase = process.env.SLACK_API_BASE_URL;
const emulated = slackBase !== undefined;

// Against the emulator, always the values seeded from emulate.yaml's `slack:`
// block, so exported live credentials can't leak into an emulated run.
const botToken = emulated ? "xoxb-emulate-mealbot" : (process.env.SLACK_BOT_TOKEN ?? "");
const userToken = emulated ? "xoxp-emulate-jane" : (process.env.SLACK_USER_TOKEN ?? "");
const relay = !emulated && !userToken;
// In the bot relay nobody but this script signs events, so it picks the secret.
const signingSecret = emulated
  ? "emulate-signing-secret"
  : relay
    ? crypto.randomBytes(32).toString("hex")
    : (process.env.SLACK_SIGNING_SECRET ?? "");
// Bot relay only: the person the bot posts on behalf of, and DMs.
const actingUserId = process.env.SLACK_ACTING_USER_ID ?? "";
const RELAY_LABEL = "🧪 scenario, as";
const publicChannelName = emulated ? "lunch" : (process.env.SLACK_CHANNEL_NAME ?? "lunch");

const SLACK_EVENT_SUBSCRIPTION_PATH = "/_checker/slack/event-subscription";

interface SlackMessage {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  blocks?: Array<{ type: string }>;
}

/** Slack's request signature: v0=HMAC-SHA256(secret, "v0:<timestamp>:<body>"). */
function slackSignature(timestamp: string, body: string): string {
  return `v0=${crypto.createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

async function slack<T = Record<string, unknown>>(
  method: string,
  token: string,
  body: Record<string, unknown>,
): Promise<T & { ok: boolean; error?: string }> {
  // Form-encoded, because Slack rejects JSON bodies on some methods, such as conversations.replies.
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) form.set(key, String(value));
  const res = await fetch(new URL(`/api/${method}`, slackBase ?? "https://slack.com"), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const json = (await res.json()) as T & { ok: boolean; error?: string };
  if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error ?? res.status}`);
  return json;
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Mealbot {
  private child: ChildProcess | undefined;
  private output = "";
  url = "";

  /**
   * @param stateDir working directory of the server. The built server keeps
   *   eve's durable store in `<cwd>/.eve/.workflow-data` and has no option to
   *   move it (WORKFLOW_LOCAL_DATA_DIR is ignored; EVE_DEV_STATE_DIR applies
   *   only to `eve dev`), so each scenario runs it from its own temporary
   *   directory instead of the cell's.
   * @param fixtures DD_CLI_FIXTURES mode for dd-cli; see agent/lib/dd-fixtures.ts.
   */
  private readonly stateDir: string;
  private readonly fixtures: string;

  constructor(stateDir: string, fixtures: string) {
    this.stateDir = stateDir;
    this.fixtures = fixtures;
  }

  async start(): Promise<void> {
    const port = process.env.EVE_PORT ? Number(process.env.EVE_PORT) : await findFreePort();
    this.output = "";
    // eve's server skips its graceful shutdown, and with it the Sentry flush,
    // when CI or TEST is set, so the last turn before a stop would be lost on
    // a CI runner. Run it the way it runs in production.
    const { CI: _ci, TEST: _test, ...hostEnv } = process.env;
    // What `eve start` runs, minus its fixed working directory.
    this.child = spawn(process.execPath, [path.join(cellDir, ".output", "server", "index.mjs")], {
      cwd: this.stateDir,
      detached: true,
      env: {
        ...hostEnv,
        HOST: "127.0.0.1",
        NITRO_HOST: "127.0.0.1",
        PORT: String(port),
        NITRO_PORT: String(port),
        SLACK_BOT_TOKEN: botToken,
        SLACK_SIGNING_SECRET: signingSecret,
        // No DoorDash account in a scenario: dd-cli answers from agent/lib/dd-fixtures.ts.
        DD_CLI_FIXTURES: this.fixtures,
        DD_CLI_SANDBOX: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child.stdout?.on("data", (d: Buffer) => (this.output += d.toString("utf8")));
    this.child.stderr?.on("data", (d: Buffer) => (this.output += d.toString("utf8")));

    const baseUrl = `http://127.0.0.1:${port}`;
    this.url = baseUrl;
    const deadline = Date.now() + 60_000;
    // A TCP connect, not an HTTP request, so readiness polling adds no traces.
    while (!(await canConnect(port))) {
      if (this.child.exitCode !== null) {
        throw new Error(`eve start exited with ${this.child.exitCode}:\n${this.output}`);
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for eve at ${baseUrl}\n${this.output}`);
      await sleep(250);
    }

    if (emulated) {
      const res = await fetch(new URL(SLACK_EVENT_SUBSCRIPTION_PATH, slackBase), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${baseUrl}/eve/v1/slack` }),
      });
      if (!res.ok) throw new Error(`Slack event subscription failed: HTTP ${res.status}`);
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null || child.pid === undefined) return;
    const pid = child.pid;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        resolve();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    });
  }

  get log(): string {
    return this.output;
  }
}

interface Workspace {
  botUserId: string;
  botId: string;
  teamId: string;
  appId: string;
  publicChannel: string;
}

/** ts of the person's messages the bot posted in the relay, which are not Mealbot's replies. */
const relayedTs = new Set<string>();

async function findPublicChannel(): Promise<string> {
  // Against the emulator, always the seeded #lunch.
  if (!emulated && process.env.SLACK_CHANNEL_ID) return process.env.SLACK_CHANNEL_ID;
  let cursor = "";
  do {
    const page = await slack<{
      channels: Array<{ id: string; name: string }>;
      response_metadata?: { next_cursor?: string };
    }>("conversations.list", relay ? botToken : userToken, {
      types: "public_channel",
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    const channel = page.channels.find((c) => c.name === publicChannelName);
    if (channel) return channel.id;
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);
  throw new Error(`No #${publicChannelName} channel in the workspace; set SLACK_CHANNEL_ID`);
}

async function workspace(): Promise<Workspace> {
  const auth = await slack<{ user_id: string; bot_id: string; team_id: string; app_id?: string }>(
    "auth.test",
    botToken,
    {},
  );
  const publicChannel = await findPublicChannel();
  // The bot has to be in the channel. In a real workspace, `/invite @mealbot` once.
  if (emulated) await slack("conversations.join", botToken, { channel: publicChannel });
  return {
    botUserId: auth.user_id,
    botId: auth.bot_id,
    teamId: auth.team_id,
    appId: auth.app_id ?? "A0SCENARIO",
    publicChannel,
  };
}

/**
 * Mealbot's answer that ends a turn. The cards its tools post mid-turn carry
 * Pick buttons (an `actions` block); eve's reply is the message after them.
 */
function isTurnReply(message: SlackMessage, ws: Workspace): boolean {
  const fromMealbot = message.user === ws.botUserId || message.bot_id === ws.botId;
  return (
    fromMealbot &&
    !relayedTs.has(message.ts) &&
    !(message.blocks ?? []).some((block) => block.type === "actions")
  );
}

/**
 * Bot relay: what Slack would POST to the app for the person's message. A
 * channel mention is an `app_mention`, which carries no `channel_type`, so eve
 * looks the channel up with conversations.info; a DM is a `message` with
 * `channel_type: "im"`.
 */
async function deliverEvent(
  bot: Mealbot,
  ws: Workspace,
  message: { channel: string; text: string; ts: string; threadTs?: string },
): Promise<void> {
  const isDm = message.channel.startsWith("D");
  const event = {
    type: isDm ? "message" : "app_mention",
    user: actingUserId,
    text: message.text,
    ts: message.ts,
    ...(message.threadTs ? { thread_ts: message.threadTs } : {}),
    channel: message.channel,
    ...(isDm ? { channel_type: "im" } : {}),
    event_ts: message.ts,
    team: ws.teamId,
  };
  const body = JSON.stringify({
    token: "scenario-relay",
    team_id: ws.teamId,
    api_app_id: ws.appId,
    event,
    type: "event_callback",
    event_id: `Ev${crypto.randomBytes(8).toString("hex").toUpperCase()}`,
    event_time: Math.floor(Date.now() / 1000),
    authorizations: [
      { enterprise_id: null, team_id: ws.teamId, user_id: ws.botUserId, is_bot: true, is_enterprise_install: false },
    ],
    is_ext_shared_channel: false,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const res = await fetch(`${bot.url}/eve/v1/slack`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": slackSignature(timestamp, body),
    },
    body,
  });
  if (!res.ok) throw new Error(`eve refused the relayed event: HTTP ${res.status} ${await res.text()}`);
}

const evidenceFile = process.env.CHECKER_EVIDENCE_FILE;
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

function recordTurn(publicChannel: boolean, prompt: string, reply: string, thread: string): void {
  if (!evidenceFile) return;
  const record = publicChannel
    ? { kind: "turn", prompt: sha256(prompt), block: "content", reply: sha256(reply), group: thread }
    : { kind: "private" };
  fs.appendFileSync(evidenceFile, `${JSON.stringify(record)}\n`);
}

/** Posts as the person, then waits for Mealbot's reply in the same thread. */
async function say(
  bot: Mealbot,
  ws: Workspace,
  channel: string,
  text: string,
  threadTs?: string,
): Promise<{ ts: string; threadTs: string; reply: string }> {
  // Slack shows the reply before Eve finishes the turn. An immediate follow-up
  // can resume that workflow and put both messages in the same trace.
  if (threadTs && emulated) {
    await expectCaptured("completed first Eve turn", ({ spans }) =>
      spans.find((s) => s.op === "http.server" && s.data["url.path"] === "/.well-known/workflow/v1/flow"),
    );
  }
  const posted = await slack<{ ts: string }>("chat.postMessage", relay ? botToken : userToken, {
    channel,
    text: relay ? `${RELAY_LABEL} <@${actingUserId}>: ${text}` : text,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  });
  if (relay) {
    relayedTs.add(posted.ts);
    await deliverEvent(bot, ws, { channel, text, ts: posted.ts, threadTs });
  }
  const root = threadTs ?? posted.ts;
  // A live turn with several tool steps takes a minute or more.
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const replies = await slack<{ messages: SlackMessage[] }>("conversations.replies", relay ? botToken : userToken, {
      channel,
      ts: root,
    });
    const answer = replies.messages.find((m) => Number(m.ts) > Number(posted.ts) && isTurnReply(m, ws));
    if (answer) {
      const reply = answer.text ?? "";
      recordTurn(channel === ws.publicChannel, text, reply, `${channel}:${root}`);
      return { ts: posted.ts, threadTs: root, reply };
    }
    await sleep(500);
  }
  throw new Error(`No bot reply to "${text}" within 240s\n${bot.log}`);
}

interface CapturedSpan {
  op: string;
  description?: string;
  data: Record<string, unknown>;
}

interface CapturedLog {
  body?: string;
  attributes?: Record<string, unknown>;
}

const captureFile = process.env.CHECKER_CAPTURE_FILE;

function readCapture(): { spans: CapturedSpan[]; logs: CapturedLog[] } {
  const spans: CapturedSpan[] = [];
  const logs: CapturedLog[] = [];
  const text = captureFile && fs.existsSync(captureFile) ? fs.readFileSync(captureFile, "utf8") : "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const item = JSON.parse(line) as { spans?: CapturedSpan[]; logs?: CapturedLog[] };
    spans.push(...(item.spans ?? []));
    logs.push(...(item.logs ?? []));
  }
  return { spans, logs };
}

/**
 * Waits until what the app sent to Sentry (the checker's capture, written as
 * items arrive) holds `find`'s answer. Outside the checker there is no
 * capture, so the assertion is skipped.
 */
async function expectCaptured<T>(
  what: string,
  find: (capture: ReturnType<typeof readCapture>) => T | undefined,
): Promise<T | undefined> {
  if (!captureFile) {
    console.warn(`skipped (no CHECKER_CAPTURE_FILE): ${what}`);
    return undefined;
  }
  const deadline = Date.now() + 20_000;
  for (;;) {
    const found = find(readCapture());
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Not in the capture after 20s: ${what}`);
    await sleep(500);
  }
}

const hasValue = (value: unknown) => typeof value === "string" && !["", "{}", "[]", "null"].includes(value.trim());

function toolResult(capture: ReturnType<typeof readCapture>, tool: string): Record<string, unknown> | undefined {
  const span = capture.spans.find((s) => s.description === `execute_tool ${tool}` && hasValue(s.data["gen_ai.tool.call.result"]));
  return span ? (JSON.parse(String(span.data["gen_ai.tool.call.result"])) as Record<string, unknown>) : undefined;
}

/** True when a gen_ai messages attribute holds at least one non-empty text part. */
function hasMessageText(raw: unknown): boolean {
  const walk = (v: unknown, key?: string): boolean => {
    if (typeof v === "string") return (key === "content" || key === "text") && v.trim() !== "";
    if (Array.isArray(v)) return v.some((x) => walk(x, key));
    if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => walk(x, k));
    return false;
  };
  if (typeof raw !== "string") return walk(raw);
  try {
    return walk(JSON.parse(raw));
  } catch {
    return raw.trim() !== "";
  }
}

/** The link targets in a Slack message: <url|label>, <url>, or a bare URL. */
function slackLinks(text: string): string[] {
  return [...text.matchAll(/<(https?:[^|>]+)(?:\|[^>]*)?>|(https?:\/\/[^\s<>|)]+)/g)].map((m) => m[1] ?? m[2]);
}

const logNamed = (capture: ReturnType<typeof readCapture>, body: string) => capture.logs.find((l) => l.body === body);

/** The nested nutrition call and the restaurant card's log happened, in either audience. */
async function expectNutritionAndCardLog(withContent: boolean): Promise<void> {
  await expectCaptured("invoke_agent nutrition-estimator span", ({ spans }) => {
    const span = spans.find((s) => s.description === "invoke_agent nutrition-estimator");
    if (!span) return undefined;
    const content = hasMessageText(span.data["gen_ai.input.messages"]) && hasMessageText(span.data["gen_ai.output.messages"]);
    if (withContent && !content) throw new Error("invoke_agent nutrition-estimator carries no prompt or reply in a public channel");
    return span;
  });
  await expectCaptured("meal.restaurant.presented log", (capture) => {
    const log = logNamed(capture, "meal.restaurant.presented");
    if (log && withContent && !hasValue(log.attributes?.["meal.craving"])) {
      throw new Error("meal.restaurant.presented has no meal.craving in a public channel");
    }
    return log;
  });
}

/**
 * The order turn really reached checkout: the link Mealbot posted is the one
 * get_checkout_link returned, and the total it quoted and logged is the one
 * preview_order priced.
 */
async function expectCheckout(reply: string): Promise<void> {
  const priced = await expectCaptured("a preview_order result", (c) => toolResult(c, "preview_order"));
  const checkout = await expectCaptured("a get_checkout_link result", (c) => toolResult(c, "get_checkout_link"));
  const log = await expectCaptured("meal.checkout.offered log", (c) => logNamed(c, "meal.checkout.offered"));
  if (!priced || !checkout || !log) return;
  if (checkout.ready !== true || typeof checkout.checkoutUrl !== "string") {
    throw new Error(`get_checkout_link did not return a link: ${JSON.stringify(checkout)}`);
  }
  if (!slackLinks(reply).includes(checkout.checkoutUrl)) {
    throw new Error(`Mealbot's reply does not carry the checkout link ${checkout.checkoutUrl}: ${reply}`);
  }
  const total = Number(priced.total).toFixed(2);
  if (!new RegExp(`(?<![\\d.])${total.replace(".", "\\.")}(?!\\d)`).test(reply)) throw new Error(`Mealbot's reply does not quote the priced total ${total}: ${reply}`);
  if (Number(log.attributes?.["meal.total"]).toFixed(2) !== total) {
    throw new Error(`meal.checkout.offered logs ${String(log.attributes?.["meal.total"])}, priced ${total}`);
  }
}

async function openDm(botUserId: string): Promise<string> {
  const opened = relay
    ? await slack<{ channel: { id: string } }>("conversations.open", botToken, { users: actingUserId })
    : await slack<{ channel: { id: string } }>("conversations.open", userToken, { users: botUserId });
  return opened.channel.id;
}

async function runScenario(name: string, bot: Mealbot): Promise<void> {
  const ws = await workspace();
  const mention = `<@${ws.botUserId}>`;
  switch (name) {
    case "thread": {
      // Thread A is the main flow: restaurants, then an order up to the checkout link.
      const a1 = await say(bot, ws, ws.publicChannel, `${mention} find me ramen for dinner`);
      // Thread A's second message lands on a freshly started process, as it
      // would after a deploy or on another serverless instance.
      await bot.stop();
      await bot.start();
      const a2 = await say(
        bot,
        ws,
        ws.publicChannel,
        `${mention} order one Regular Shoyu Ramen from Ramen Koda, no extras, and send me the checkout link`,
        a1.threadTs,
      );
      await expectCheckout(a2.reply);
      await say(bot, ws, ws.publicChannel, `${mention} find me tacos for lunch`);
      return;
    }
    case "tool-failure": {
      // The DoorDash account has no saved delivery address, so find_restaurants
      // fails on its first call, as dd-cli does for a new account.
      await say(bot, ws, ws.publicChannel, `${mention} find me ramen for dinner`);
      return;
    }
    case "dm": {
      // Two turns: the search posts the restaurant card, then the pick builds
      // the options, which is when the nutrition call runs.
      const dm = await openDm(ws.botUserId);
      const first = await say(bot, ws, dm, "find me ramen near the office, no peanuts please, my email is jane.doe@example.com");
      await say(bot, ws, dm, "let's go with Ramen Koda", first.threadTs);
      await expectNutritionAndCardLog(false);
      return;
    }
    case "public-channel": {
      const first = await say(bot, ws, ws.publicChannel, `${mention} find me ramen near the office, no peanuts please`);
      await say(bot, ws, ws.publicChannel, `${mention} let's go with Ramen Koda`, first.threadTs);
      await expectNutritionAndCardLog(true);
      return;
    }
    default:
      throw new Error(`Unknown scenario: "${name}"`);
  }
}

async function main(): Promise<void> {
  const name = process.argv[2];
  if (!name) {
    console.error("Usage: node scripts/scenario.mts <scenario>");
    process.exit(1);
  }
  if (!fs.existsSync(path.join(cellDir, ".output", "server", "index.mjs"))) {
    throw new Error(`Missing .output in ${cellDir}. Run "pnpm --dir ${cellDir} build" first.`);
  }
  if (relay && (!botToken || !actingUserId)) {
    throw new Error("The bot relay needs SLACK_BOT_TOKEN and SLACK_ACTING_USER_ID.");
  }
  if (!relay && (!botToken || !signingSecret || !userToken)) {
    throw new Error("Live runs with a user token need SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET and SLACK_USER_TOKEN.");
  }

  // One durable store per scenario, shared by both server starts in `thread`,
  // and never the developer's own .eve store.
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealbot-scenario-"));
  const bot = new Mealbot(stateDir, name === "tool-failure" ? "no-address" : "1");
  const onSignal = () =>
    void bot
      .stop()
      .finally(() => fs.rmSync(stateDir, { recursive: true, force: true }))
      .finally(() => process.exit(1));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await bot.start();
    await runScenario(name, bot);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await bot.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
