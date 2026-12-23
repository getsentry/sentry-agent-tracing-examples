import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const cellDir = path.resolve(import.meta.dirname, "..");
const slackBase = process.env.SLACK_API_BASE_URL;
if (!slackBase) throw new Error("Run this scenario through the checker with its Slack emulator.");
const botToken = "xoxb-emulate-mealbot";
const userToken = "xoxp-emulate-jane";
const signingSecret = "emulate-signing-secret";

const SLACK_EVENT_SUBSCRIPTION_PATH = "/_checker/slack/event-subscription";

interface SlackMessage {
  ts: string;
  user?: string;
  bot_id?: string;
  text?: string;
}

async function slack<T = Record<string, unknown>>(
  method: string,
  token: string,
  body: Record<string, unknown>,
): Promise<T & { ok: boolean; error?: string }> {
  // Form-encoded, because Slack rejects JSON bodies on some methods, such as conversations.replies.
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) form.set(key, String(value));
  const res = await fetch(new URL(`/api/${method}`, slackBase), {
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

  private readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = stateDir;
  }

  async start(): Promise<void> {
    const port = await findFreePort();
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
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child.stdout?.on("data", (d: Buffer) => (this.output += d.toString("utf8")));
    this.child.stderr?.on("data", (d: Buffer) => (this.output += d.toString("utf8")));

    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 60_000;
    // A TCP connect, not an HTTP request, so readiness polling adds no traces.
    while (!(await canConnect(port))) {
      if (this.child.exitCode !== null) {
        throw new Error(`eve start exited with ${this.child.exitCode}:\n${this.output}`);
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for eve at ${baseUrl}\n${this.output}`);
      await sleep(250);
    }

    const res = await fetch(new URL(SLACK_EVENT_SUBSCRIPTION_PATH, slackBase), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `${baseUrl}/eve/v1/slack` }),
    });
    if (!res.ok) throw new Error(`Slack event subscription failed: HTTP ${res.status}`);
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

async function workspace() {
  const auth = await slack<{ user_id: string; bot_id: string }>("auth.test", botToken, {});
  const { channels } = await slack<{ channels: Array<{ id: string; name: string }> }>(
    "conversations.list", userToken, { types: "public_channel" },
  );
  const channel = channels.find((c) => c.name === "lunch");
  if (!channel) throw new Error("Missing #lunch in the Slack emulator");
  await slack("conversations.join", botToken, { channel: channel.id });
  return { botUserId: auth.user_id, botId: auth.bot_id, publicChannel: channel.id };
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
  ws: Awaited<ReturnType<typeof workspace>>,
  channel: string,
  text: string,
  threadTs?: string,
): Promise<{ threadTs: string; reply: string }> {
  // Slack shows the reply before Eve finishes the turn. An immediate follow-up
  // can resume that workflow and put both messages in the same trace.
  if (threadTs) {
    await expectCaptured("completed first Eve turn", ({ spans }) =>
      spans.find((s) => s.op === "http.server" && s.data["url.path"] === "/.well-known/workflow/v1/flow"),
    );
  }
  const posted = await slack<{ ts: string }>("chat.postMessage", userToken, {
    channel,
    text,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  });
  const root = threadTs ?? posted.ts;
  // A live turn with several tool steps takes a minute or more.
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const replies = await slack<{ messages: SlackMessage[] }>("conversations.replies", userToken, {
      channel,
      ts: root,
    });
    const answer = replies.messages.find(
      (m) => Number(m.ts) > Number(posted.ts) && (m.user === ws.botUserId || m.bot_id === ws.botId),
    );
    if (answer) {
      const reply = answer.text ?? "";
      console.log(`> ${text}\n${reply}`);
      recordTurn(channel === ws.publicChannel, text, reply, `${channel}:${root}`);
      return { threadTs: root, reply };
    }
    await sleep(500);
  }
  throw new Error(`No bot reply within 240s\n${bot.log}`);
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

async function expectCaptured<T>(
  what: string,
  find: (capture: ReturnType<typeof readCapture>) => T | undefined,
): Promise<T> {
  if (!captureFile) {
    throw new Error("Missing CHECKER_CAPTURE_FILE");
  }
  const deadline = Date.now() + 20_000;
  for (;;) {
    const found = find(readCapture());
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Not in the capture after 20s: ${what}`);
    await sleep(500);
  }
}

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

function restaurantLog(store: string) {
  return expectCaptured(`the lookup for ${store}`, ({ logs }) =>
    logs.find((l) => l.body === "meal.restaurant.found" && l.attributes?.["meal.store"] === store),
  );
}

async function checkEstimate(reply: string, isPublic: boolean) {
  const agent = await expectCaptured("the second model call", ({ spans }) =>
    spans.find((s) => s.description === "invoke_agent nutrition-estimator"),
  );
  for (const key of ["gen_ai.input.messages", "gen_ai.output.messages"]) {
    if (hasMessageText(agent.data[key]) !== isPublic) throw new Error(`Unexpected content in ${key}`);
  }
  const log = await restaurantLog("Ramen Koda");
  const preferences = log.attributes?.["meal.preferences"];
  if (isPublic ? typeof preferences !== "string" || !preferences.trim() : preferences !== undefined) {
    throw new Error("Food preferences should appear only in public channel logs");
  }
  if (!/\d+/.test(reply)) throw new Error("The Slack reply omitted the calorie estimate");
  if (isPublic) {
    const tool = await expectCaptured("the calorie estimate", ({ spans }) =>
      spans.find((s) => s.description === "execute_tool estimate_nutrition"),
    );
    const { calories } = JSON.parse(String(tool.data["gen_ai.tool.call.result"]));
    const numbers = reply.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+/g);
    if (typeof calories !== "number" || !numbers?.includes(String(calories))) {
      throw new Error("The Slack reply changed the calorie estimate");
    }
  }
}

async function runScenario(name: string, bot: Mealbot): Promise<void> {
  const ws = await workspace();
  const mention = `<@${ws.botUserId}> `;
  if (name === "tool-failure") {
    await say(bot, ws, ws.publicChannel, `${mention}find me sushi for lunch`);
    return;
  }
  if (!["thread", "public-channel", "dm"].includes(name)) throw new Error("Unknown scenario");
  const dm = name === "dm";
  const channel = dm
    ? (await slack<{ channel: { id: string } }>("conversations.open", userToken, { users: ws.botUserId })).channel.id
    : ws.publicChannel;
  const prefix = dm ? "" : mention;
  const request = "find me ramen for lunch, no peanuts please";
  const first = await say(bot, ws, channel, prefix + request + (dm ? ", my email is jane.doe@example.com" : ""));
  if (!/ramen koda/i.test(first.reply)) throw new Error("Expected the ramen restaurant");
  if (name === "thread") {
    await bot.stop();
    await bot.start();
  }
  const next = await say(bot, ws, channel, prefix + "how many calories are in that dish?", first.threadTs);
  await checkEstimate(next.reply, !dm);
  if (name === "thread") {
    const other = await say(bot, ws, channel, mention + "find me tacos for lunch");
    if (!/taqueria norte/i.test(other.reply)) throw new Error("Expected the taco restaurant");
    await restaurantLog("Taqueria Norte");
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
  // One durable store per scenario, shared by both server starts in `thread`,
  // and never the developer's own .eve store.
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "mealbot-scenario-"));
  const bot = new Mealbot(stateDir);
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
