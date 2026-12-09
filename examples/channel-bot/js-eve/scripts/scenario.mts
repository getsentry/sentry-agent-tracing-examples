// Plays one scenario through Mealbot's real entry point: a person posts in
// Slack, Slack delivers the signed event to /eve/v1/slack, and the bot answers
// in the thread. In emulated mode "Slack" is the checker's @emulators/slack,
// seeded from the `slack:` block of emulate.yaml.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const cellDir = path.resolve(import.meta.dirname, "..");
const slackBase = process.env.SLACK_API_BASE_URL;
const emulated = slackBase !== undefined;

// These match the `slack:` seed in emulate.yaml. A live run supplies the
// real values from the environment instead.
const botToken = process.env.SLACK_BOT_TOKEN ?? (emulated ? "xoxb-emulate-mealbot" : "");
const signingSecret = process.env.SLACK_SIGNING_SECRET ?? (emulated ? "emulate-signing-secret" : "");
const userToken = process.env.SLACK_USER_TOKEN ?? (emulated ? "xoxp-emulate-jane" : "");
const publicChannelName = process.env.SLACK_CHANNEL_NAME ?? "lunch";

const SLACK_EVENT_SUBSCRIPTION_PATH = "/_checker/slack/event-subscription";

interface SlackMessage {
  ts: string;
  thread_ts?: string;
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

  async start(): Promise<void> {
    const port = process.env.EVE_PORT ? Number(process.env.EVE_PORT) : await findFreePort();
    const eveBin = path.join(cellDir, "node_modules", "eve", "bin", "eve.js");
    this.output = "";
    this.child = spawn(process.execPath, [eveBin, "start", "--port", String(port), "--host", "127.0.0.1"], {
      cwd: cellDir,
      detached: true,
      env: {
        ...process.env,
        SLACK_BOT_TOKEN: botToken,
        SLACK_SIGNING_SECRET: signingSecret,
        // No DoorDash account in a scenario: dd-cli answers from agent/lib/dd-fixtures.ts.
        DD_CLI_FIXTURES: "1",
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
  publicChannel: string;
}

async function workspace(): Promise<Workspace> {
  const auth = await slack<{ user_id: string }>("auth.test", botToken, {});
  const list = await slack<{ channels: Array<{ id: string; name: string }> }>(
    "conversations.list",
    userToken,
    { types: "public_channel" },
  );
  const channel = list.channels.find((c) => c.name === publicChannelName);
  if (!channel) throw new Error(`No #${publicChannelName} channel in the workspace`);
  // The bot has to be in the channel. In a real workspace, `/invite @mealbot` once.
  if (emulated) await slack("conversations.join", botToken, { channel: channel.id });
  return { botUserId: auth.user_id, publicChannel: channel.id };
}

/** Posts as the person, then waits for the bot's reply in the same thread. */
async function say(
  bot: Mealbot,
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
    const answer = replies.messages.find((m) => m.bot_id && Number(m.ts) > Number(posted.ts));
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
      const a1 = await say(bot, ws.publicChannel, `${mention} find me ramen for dinner`);
      // Thread A's second message lands on a freshly started process, as it
      // would after a deploy or on another serverless instance.
      await sleep(3000);
      await bot.stop();
      await bot.start();
      await say(bot, ws.publicChannel, `${mention} show me the menu at Ramen Koda`, a1.threadTs);
      await say(bot, ws.publicChannel, `${mention} find me tacos for lunch`);
      return;
    }
    case "tool-failure": {
      await say(bot, ws.publicChannel, `${mention} what options does the Shoyu Ramen at Ramen Koda come with?`);
      return;
    }
    case "dm": {
      const dm = await openDm(ws.botUserId);
      await say(bot, dm, "find me ramen near the office, my email is jane.doe@example.com");
      return;
    }
    case "public-channel": {
      await say(bot, ws.publicChannel, `${mention} find me ramen near the office`);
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

  // Each scenario starts with an empty durable store, so runs an earlier
  // scenario left behind don't resume inside this one.
  fs.rmSync(path.join(cellDir, ".eve", ".workflow-data"), { recursive: true, force: true });

  const bot = new Mealbot();
  const onSignal = () => void bot.stop().finally(() => process.exit(1));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await bot.start();
    await runScenario(name, bot);
    // Let the SDK's streamed spans leave before the server stops.
    await sleep(3000);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await bot.stop();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
