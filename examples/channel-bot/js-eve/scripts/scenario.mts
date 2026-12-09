// Plays one scenario through Mealbot's real entry point: a person posts in
// Slack, Slack delivers the signed event to /eve/v1/slack, and the bot answers
// in the thread. In emulated mode "Slack" is the checker's @emulators/slack,
// seeded from the `slack:` block of emulate.yaml.
import { spawn, type ChildProcess } from "node:child_process";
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
const signingSecret = emulated ? "emulate-signing-secret" : (process.env.SLACK_SIGNING_SECRET ?? "");
const userToken = emulated ? "xoxp-emulate-jane" : (process.env.SLACK_USER_TOKEN ?? "");
const publicChannelName = process.env.SLACK_CHANNEL_NAME ?? "lunch";

const SLACK_EVENT_SUBSCRIPTION_PATH = "/_checker/slack/event-subscription";

interface SlackMessage {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  blocks?: Array<{ type: string }>;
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
    // What `eve start` runs, minus its fixed working directory.
    this.child = spawn(process.execPath, [path.join(cellDir, ".output", "server", "index.mjs")], {
      cwd: this.stateDir,
      detached: true,
      env: {
        ...process.env,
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
  publicChannel: string;
}

async function findPublicChannel(): Promise<string> {
  if (process.env.SLACK_CHANNEL_ID) return process.env.SLACK_CHANNEL_ID;
  let cursor = "";
  do {
    const page = await slack<{
      channels: Array<{ id: string; name: string }>;
      response_metadata?: { next_cursor?: string };
    }>("conversations.list", userToken, {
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
  const auth = await slack<{ user_id: string; bot_id: string }>("auth.test", botToken, {});
  const publicChannel = await findPublicChannel();
  // The bot has to be in the channel. In a real workspace, `/invite @mealbot` once.
  if (emulated) await slack("conversations.join", botToken, { channel: publicChannel });
  return { botUserId: auth.user_id, botId: auth.bot_id, publicChannel };
}

/**
 * Mealbot's answer that ends a turn. The cards its tools post mid-turn carry
 * Pick buttons (an `actions` block); eve's reply is the message after them.
 */
function isTurnReply(message: SlackMessage, ws: Workspace): boolean {
  const fromMealbot = message.user === ws.botUserId || message.bot_id === ws.botId;
  return fromMealbot && !(message.blocks ?? []).some((block) => block.type === "actions");
}

/** Posts as the person, then waits for Mealbot's reply in the same thread. */
async function say(
  bot: Mealbot,
  ws: Workspace,
  channel: string,
  text: string,
  threadTs?: string,
): Promise<{ ts: string; threadTs: string; reply: string }> {
  const posted = await slack<{ ts: string }>("chat.postMessage", userToken, {
    channel,
    text,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  });
  const root = threadTs ?? posted.ts;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const replies = await slack<{ messages: SlackMessage[] }>("conversations.replies", userToken, {
      channel,
      ts: root,
    });
    const answer = replies.messages.find((m) => Number(m.ts) > Number(posted.ts) && isTurnReply(m, ws));
    if (answer) return { ts: posted.ts, threadTs: root, reply: answer.text ?? "" };
    await sleep(500);
  }
  throw new Error(`No bot reply to "${text}" within 90s\n${bot.log}`);
}

async function openDm(botUserId: string): Promise<string> {
  const opened = await slack<{ channel: { id: string } }>("conversations.open", userToken, {
    users: botUserId,
  });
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
      await say(
        bot,
        ws,
        ws.publicChannel,
        `${mention} order the Shoyu Ramen from Ramen Koda and send me the checkout link`,
        a1.threadTs,
      );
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
      const dm = await openDm(ws.botUserId);
      await say(bot, ws, dm, "find me ramen near the office, no peanuts please, my email is jane.doe@example.com");
      return;
    }
    case "public-channel": {
      await say(bot, ws, ws.publicChannel, `${mention} find me ramen near the office, no peanuts please`);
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
  if (!botToken || !signingSecret || !userToken) {
    throw new Error("Live runs need SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET and SLACK_USER_TOKEN.");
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
